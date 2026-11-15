import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock

from kr_market_data.etf_holdings import HoldingsStore
from kr_market_data.etf_search import evaluate, matches_term, parse_expression, search_etfs


def holding(code, name, weight="10"):
    return {"code": code, "name": name, "weight": weight, "quantity": "1", "amount": "100", "market_value": "100"}


class ExpressionTests(unittest.TestCase):
    def test_precedence_nested_not_and_case(self):
        values = {"A": True, "B": False, "C": True}
        self.assertTrue(evaluate(parse_expression("A or B and NOT C"), values))
        self.assertFalse(evaluate(parse_expression("(A OR B) AND NOT C"), values))
        self.assertTrue(evaluate(parse_expression("NOT (B OR NOT A)"), values))
        self.assertTrue(evaluate(parse_expression("NOT NOT A"), values))
        self.assertTrue(evaluate(parse_expression(""), {}))

    def test_quotes_names_and_exact_security_codes(self):
        self.assertEqual(parse_expression('"SK 하이닉스" AND "OR"')[1], ("TERM", "SK 하이닉스"))
        self.assertTrue(matches_term("SK하이닉스", holding("000660", "SK 하이닉스")))
        self.assertTrue(matches_term("nvidia", holding("NVDA", "NVIDIA CORP")))
        self.assertTrue(matches_term("005930", holding("KR7005930003", "삼성전자")))
        self.assertTrue(matches_term("KR7005930003", holding("005930", "삼성전자")))
        self.assertFalse(matches_term("005930", holding("005935", "삼성전자우 005930 관련")))
        self.assertTrue(matches_term("삼성전자", holding("005935", "삼성전자우")))

    def test_rejects_invalid_or_excessive_expressions(self):
        for query in ['AND A', 'A OR', 'NOT', '(A OR B', 'A B', 'A)', '()', '""', '"unfinished', 'A'*501, '('*18+'A'+')'*18, ' OR '.join(['A']*51)]:
            with self.subTest(query=query), self.assertRaises(ValueError): parse_expression(query)


class SearchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = HoldingsStore(self.root);self.addCleanup(self.store.db.close)
        self.samsung = holding("005930", "삼성전자", "20")
        self.hynix = holding("000660", "SK하이닉스", "10")
        self.hyundai = holding("005380", "현대차", "5")
        self.store.save("069500", "2026-01-02", [self.samsung])
        self.store.save("069500", "2026-01-05", [self.hynix])
        self.store.save("102110", "2026-01-05", [self.samsung, self.hynix])
        self.store.save("0000D0", "2026-01-02", [self.samsung, self.hyundai])
        self.store.failed("0000D0", "2026-01-05")
        self.store.failed("999999", "2026-01-05")
        db = sqlite3.connect(self.root / "catalog.sqlite")
        db.execute("CREATE TABLE snapshots (ticker TEXT, name TEXT, market TEXT, as_of TEXT)")
        db.executemany("INSERT INTO snapshots VALUES (?,?,?,?)", [(code, name, "ETF", "2026-01-05") for code,name in [("069500","ETF 하나"),("102110","ETF 둘"),("0000D0","ETF 셋"),("999999","미수집 ETF")]])
        db.commit();db.close()

    def codes(self, expression):
        return [item["ticker"] for item in search_etfs(self.root, expression)["items"]]

    def test_boolean_conditions_apply_across_constituents(self):
        self.assertEqual(self.codes("삼성전자 AND SK하이닉스"), ["102110"])
        self.assertEqual(self.codes("(삼성전자 OR SK하이닉스) AND NOT 현대차"), ["069500","102110"])
        self.assertEqual(self.codes("NOT 삼성전자"), ["069500"])
        self.assertEqual(self.codes("NOT (삼성전자 AND SK하이닉스)"), ["0000D0","069500"])
        self.assertEqual(self.codes("005930 AND NOT 005380"), ["102110"])

    def test_only_latest_per_etf_missing_and_failed_are_explicit(self):
        result = search_etfs(self.root, "")
        self.assertEqual(result["searched_etfs"], 3)
        self.assertEqual(result["missing_etfs"], 1)
        self.assertEqual(result["older_etfs"], 1)
        self.assertEqual(result["failed_etfs"], 1)
        self.assertEqual(result["latest_date"], "2026-01-05")
        self.assertEqual(result["items"][0]["name"], "ETF 셋")
        self.assertTrue(result["items"][0]["latest_attempt_failed"])
        self.assertNotIn("069500", self.codes("삼성전자"))
        self.store.save("999999", "2026-01-05", [])
        self.assertNotIn("999999", self.codes("NOT 현대차"))

    def test_evidence_pagination_and_no_evaluation(self):
        result = search_etfs(self.root, "삼성전자 AND NOT 현대차")
        self.assertEqual(result["items"][0]["matched_holdings"][0]["code"], "005930")
        self.assertEqual(result["items"][0]["matched_count"], 1)
        self.assertEqual(search_etfs(self.root, "", offset=1, limit=1)["items"][0]["ticker"], "069500")
        self.assertEqual(search_etfs(self.root, '"\' OR 1=1; DROP TABLE snapshots; --"')["total"], 0)
        self.assertEqual(search_etfs(self.root, "")["total"], 3)
        for kwargs in ({"offset":-1},{"limit":101},{"limit":0}):
            with self.assertRaises(ValueError): search_etfs(self.root, "", **kwargs)

    def test_new_snapshots_are_seen_on_next_search(self):
        self.assertEqual(self.codes("NOT 삼성전자"), ["069500"])
        self.store.save("069500", "2026-01-06", [self.samsung])
        self.assertEqual(self.codes("NOT 삼성전자"), [])

    def test_weight_sort_before_pagination_and_selected_term(self):
        query = "삼성전자 OR SK하이닉스"
        result = search_etfs(self.root, query, sort="weight_desc", limit=1)
        self.assertEqual(result["total"], 3)
        self.assertEqual(result["items"][0]["ticker"], "102110")
        self.assertEqual(result["items"][0]["sort_weight"], "30")
        self.assertEqual(result["positive_terms"], ["삼성전자", "SK하이닉스"])
        second = search_etfs(self.root, query, sort="weight_desc", offset=1, limit=1)
        self.assertEqual(second["items"][0]["ticker"], "0000D0")
        selected = search_etfs(self.root, query, sort="weight_asc", weight_term="삼성전자")
        self.assertEqual([item["ticker"] for item in selected["items"]], ["069500", "0000D0", "102110"])
        self.assertEqual(selected["items"][0]["sort_weight"], "0")
        self.assertEqual(selected["items"][1]["sort_weight"], "20")

    def test_weight_deduplicates_terms_and_includes_hidden_evidence(self):
        result = search_etfs(self.root, "삼성전자 OR 005930", sort="weight_desc")
        self.assertEqual([item["sort_weight"] for item in result["items"]], ["20", "20"])
        self.store.save("102110", "2026-01-06", [holding(str(i), "구성종목", "0.1") for i in range(15)])
        item = search_etfs(self.root, "구성종목", sort="weight_desc")["items"][0]
        self.assertEqual(item["sort_weight"], "1.5")
        self.assertEqual(item["matched_count"], 15)
        self.assertEqual(len(item["matched_holdings"]), 12)

    def test_missing_weights_last_in_both_directions_and_no_positive_terms(self):
        self.store.save("0000D0", "2026-01-06", [holding("005930", "삼성전자", None), self.hynix])
        self.store.save("069500", "2026-01-06", [holding("005930", "삼성전자", "0")])
        for direction, expected in (("weight_desc", ["102110", "069500", "0000D0"]), ("weight_asc", ["069500", "102110", "0000D0"])):
            items = search_etfs(self.root, "삼성전자 OR SK하이닉스", sort=direction)["items"]
            self.assertEqual([item["ticker"] for item in items], expected)
            self.assertIsNone(items[-1]["sort_weight"])
        for query in ("", "NOT 현대차"):
            result = search_etfs(self.root, query, sort="weight_desc")
            self.assertEqual([item["ticker"] for item in result["items"]], ["0000D0", "069500", "102110"])
            self.assertTrue(all(item["sort_weight"] is None for item in result["items"]))

    def test_http_route_and_syntax_error(self):
        script = Path(__file__).resolve().parents[1] / "scripts" / "serve_price_viewer.py"
        spec = importlib.util.spec_from_file_location("search_viewer_test", script)
        viewer = importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer);viewer.DATA = self.root
        handler = viewer.Handler.__new__(viewer.Handler);handler.send_json = Mock()
        handler.path = "/api/etf-search?q=005930+AND+NOT+005380";handler.do_GET()
        status, data = handler.send_json.call_args.args
        self.assertEqual(status, 200);self.assertEqual(data["total"], 1)
        handler.path = "/api/etf-search?q=005930+OR+000660&sort=weight_desc&weight_term=000660";handler.do_GET()
        status, data = handler.send_json.call_args.args
        self.assertEqual(status, 200)
        self.assertEqual([item["ticker"] for item in data["items"]], ["069500", "102110", "0000D0"])
        self.assertEqual(data["items"][0]["sort_weight"], "10")
        for path in ("/api/etf-search?q=AND", "/api/etf-search?limit=abc", "/api/etf-search?sort=bad", "/api/etf-search?q=NOT+005930&weight_term=005930"):
            handler.path = path;handler.do_GET();self.assertEqual(handler.send_json.call_args.args[0], 400)

    def test_no_database_returns_empty_coverage_without_creating_files(self):
        missing = self.root / "missing"
        self.assertEqual(search_etfs(missing, "NOT 삼성전자")["searched_etfs"], 0)
        self.assertFalse(missing.exists())


if __name__ == "__main__":
    unittest.main()
