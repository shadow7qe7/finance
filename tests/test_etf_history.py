import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock

from kr_market_data.etf_holdings import HoldingsStore, query_holdings, query_holdings_history


def item(code, weight="10.00", quantity="1", name=None):
    return {"code": code, "name": name or code, "weight": weight, "quantity": quantity, "amount": "9007199254740993", "market_value": None}


class HistoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.store = HoldingsStore(self.root);self.addCleanup(self.store.db.close)
        self.a = item("005930", name="삼성전자")
        self.b = item("000660", "2.05", name="SK하이닉스")
        self.store.save("069500", "2026-01-02", [self.a])
        self.store.save("069500", "2026-01-05", [dict(self.a, weight="10.10"), self.b])
        self.store.save("069500", "2026-01-06", [self.a])
        self.store.flush()

    def query(self, **kwargs):
        return query_holdings_history(self.root, "069500", "20260102", "20260106", **kwargs)

    def test_entry_and_exit_inside_period_not_visible_in_endpoint_comparison(self):
        comparison = query_holdings(self.root, "069500", start="20260102", end="20260106")["comparison"]
        self.assertEqual(len(comparison["items"]), 1)
        result = self.query()
        self.assertEqual(result["history"]["summary"]["added"], 1)
        self.assertEqual(result["history"]["summary"]["removed"], 1)
        self.assertEqual(result["history"]["summary"]["increased"], 1)
        self.assertEqual(result["history"]["summary"]["decreased"], 1)
        self.assertEqual(result["history"]["compared_intervals"], 2)
        added = next(row for row in result["history"]["items"] if row["kind"] == "added")
        self.assertEqual(added["date"], "2026-01-05")
        self.assertEqual(added["previous_date"], "2026-01-02")
        self.assertEqual(added["delta_weight"], "2.05")
        self.assertEqual(result["missing_dates"], [])

    def test_filter_sort_and_pagination_keep_period_totals(self):
        page = self.query(offset=1, limit=1)["history"]
        self.assertEqual(page["total"], 4)
        self.assertEqual(page["items"][0]["date"], "2026-01-06")
        filtered = self.query(filter="added")["history"]
        self.assertEqual(filtered["total"], 1)
        self.assertEqual(filtered["items"][0]["code"], "000660")
        self.assertEqual(filtered["summary"]["removed"], 1)

    def test_missing_observed_sessions_break_comparisons_and_series(self):
        self.store.failed("069500", "2026-01-07")
        self.store.save("069500", "2026-01-08", [self.b])
        self.store.save("069500", "2026-01-09", [self.a, self.b])
        result = query_holdings_history(self.root, "069500", "20260106", "20260109")
        self.assertEqual(result["missing_dates"], ["2026-01-07"])
        self.assertEqual(result["history"]["compared_intervals"], 1)
        self.assertEqual([(row["code"], row["kind"]) for row in result["history"]["items"]], [("005930", "added")])
        series = query_holdings_history(self.root, "069500", "20260106", "20260109", component=json.dumps(["code", "005930"]))["series"]
        self.assertFalse(series[1]["available"])
        self.assertTrue(series[2]["available"]);self.assertFalse(series[2]["present"])
        self.assertIsNone(series[1]["weight"]);self.assertIsNone(series[2]["weight"])

    def test_market_dates_detect_whole_etf_collection_gap(self):
        db = sqlite3.connect(self.root / "investor_flows.sqlite")
        db.execute("CREATE TABLE partitions (date TEXT)");db.execute("INSERT INTO partitions VALUES ('2026-01-07')");db.commit();db.close()
        self.store.save("069500", "2026-01-08", [self.b])
        result = query_holdings_history(self.root, "069500", "20260106", "20260108")
        self.assertEqual(result["missing_dates"], ["2026-01-07"])
        self.assertEqual(result["history"]["total"], 0)

    def test_isin_alias_null_zero_duplicates_and_failed_refresh(self):
        self.store.save("069500", "2026-01-07", [dict(self.a, code="KR7005930003", weight="0", quantity=None), dict(self.a, weight=None)])
        self.store.failed("069500", "2026-01-07")
        result = query_holdings_history(self.root, "069500", "20260106", "20260107")
        self.assertEqual(result["history"]["items"][0]["kind"], "unknown")
        self.assertEqual(result["history"]["summary"]["added"], 0)
        self.assertEqual(result["failed_dates"], ["2026-01-07"])
        series = query_holdings_history(self.root, "069500", "20260106", "20260107", component=json.dumps(["code", "005930"]))["series"]
        self.assertTrue(series[-1]["present"]);self.assertIsNone(series[-1]["weight"])

    def test_bad_ranges_components_and_missing_database(self):
        for kwargs in ({"filter":"bad"},{"offset":-1},{"limit":101},{"component":"[]"},{"component":'"bad"'}):
            with self.assertRaises(ValueError): self.query(**kwargs)
        for start, end in ((None,"20260106"),("20260107","20260106"),("20250101","20261001")):
            with self.assertRaises(ValueError): query_holdings_history(self.root,"069500",start,end)
        absent = self.root / "absent"
        result = query_holdings_history(absent,"069500","20260102","20260105")
        self.assertEqual(result["history"]["total"], 0);self.assertFalse(absent.exists())

    def test_http_history_and_component_routes(self):
        script = Path(__file__).resolve().parents[1] / "scripts/serve_price_viewer.py"
        spec = importlib.util.spec_from_file_location("history_viewer_test",script)
        viewer = importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer);viewer.DATA=self.root
        handler = viewer.Handler.__new__(viewer.Handler);handler.send_json=Mock()
        handler.path="/api/etf-holdings?ticker=069500&mode=history&start=20260102&end=20260106&filter=removed";handler.do_GET()
        status, data = handler.send_json.call_args.args
        self.assertEqual(status,200);self.assertEqual(data["history"]["total"],1)
        handler.path='/api/etf-holdings?ticker=069500&start=20260102&end=20260106&component=%5B%22code%22,%22000660%22%5D';handler.do_GET()
        status, data = handler.send_json.call_args.args
        self.assertEqual(status,200);self.assertEqual([p["present"] for p in data["series"]],[False,True,False])
        handler.path="/api/etf-holdings?ticker=069500&mode=history";handler.do_GET()
        self.assertEqual(handler.send_json.call_args.args[0],400)


if __name__ == "__main__":
    unittest.main()
