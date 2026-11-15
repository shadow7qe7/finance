import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import pandas as pd

from kr_market_data.etf_holdings import HoldingsStore, collect_holdings, compare_holdings, normalize_holdings, query_holdings
from kr_market_data.storage import ValidationError


def frame():
    return pd.DataFrame([
        {"COMPST_ISU_CD": "005930", "COMPST_ISU_NM": "삼성전자", "COMPST_ISU_CU1_SHRS": "10.25", "VALU_AMT": "9,007,199,254,740,993", "COMPST_AMT": "1000", "COMPST_RTO": "35.50"},
        {"COMPST_ISU_CD": "US0378331005", "COMPST_ISU_NM": "APPLE", "COMPST_ISU_CU1_SHRS": "2", "VALU_AMT": "-", "COMPST_AMT": "-", "COMPST_RTO": "0"},
        {"COMPST_ISU_CD": "", "COMPST_ISU_NM": "현금", "COMPST_ISU_CU1_SHRS": "-", "VALU_AMT": "0", "COMPST_AMT": "", "COMPST_RTO": "-"},
    ])


class Provider:
    def __init__(self):
        self.calls = []
        self.fail = False

    def calendar(self, start, end):
        return pd.bdate_range(start, end).difference(pd.to_datetime(["2026-01-01"]))

    def tickers(self, day, market):
        return ["069500"] if day <= "20260102" else ["069500", "0000D0"]

    def etf_holdings(self, day, ticker):
        self.calls.append((day, ticker))
        if self.fail:
            raise RuntimeError("비밀을 포함할 수도 있는 공급자 오류")
        return frame()


class HoldingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.store = HoldingsStore(self.root)
        self.addCleanup(self.store.db.close)
        self.provider = Provider()

    def collect(self, **kwargs):
        with contextlib.redirect_stdout(io.StringIO()):
            return collect_holdings(self.provider, self.store, {}, end="20260105", **kwargs)

    def test_original_codes_null_zero_and_large_amounts_are_preserved(self):
        items = normalize_holdings(frame())
        self.assertEqual(items[0]["amount"], "9007199254740993")
        self.assertEqual(items[1]["code"], "US0378331005")
        self.assertEqual(items[1]["weight"], "0")
        self.assertIsNone(items[1]["amount"])
        self.assertIsNone(items[2]["quantity"])
        for bad in (pd.DataFrame(), frame().drop(columns=["COMPST_RTO"])):
            with self.assertRaises(ValidationError): normalize_holdings(bad)
        bad = frame();bad.loc[0, "VALU_AMT"] = "Infinity"
        with self.assertRaises(ValidationError): normalize_holdings(bad)

    def test_daily_collection_from_january_skips_holidays_and_prelisting_dates(self):
        result = self.collect()
        self.assertEqual(result["start"], "2026-01-01")
        self.assertEqual(result["selected_days"], 2)
        self.assertEqual(result["success"], 3)
        self.assertNotIn(("20260102", "0000D0"), self.provider.calls)
        self.assertEqual(query_holdings(self.root, "069500")["available_dates"], ["2026-01-02", "2026-01-05"])
        self.assertEqual(self.collect()["skipped"], 3)

    def test_failure_keeps_previous_snapshot_and_is_retried(self):
        self.collect(tickers=["069500"])
        self.provider.fail = True
        with contextlib.redirect_stdout(io.StringIO()) as output:
            result = collect_holdings(self.provider, self.store, {}, start="20260105", end="20260105", tickers=["069500"], force=True)
        self.assertEqual(result["failed"], 1)
        self.assertNotIn("비밀", output.getvalue())
        data = query_holdings(self.root, "069500", date="20260105")
        self.assertEqual(len(data["items"]), 3)
        self.assertEqual(data["failed_dates"], ["2026-01-05"])
        self.provider.fail = False
        self.assertEqual(self.collect(tickers=["069500"])["success"], 1)

    def test_exact_date_query_and_missing_comparison_do_not_invent_exits(self):
        self.collect(tickers=["069500"])
        self.assertEqual(query_holdings(self.root, "069500", date="20260103")["items"], [])
        comparison = query_holdings(self.root, "069500", start="20260103", end="20260105")["comparison"]
        self.assertFalse(comparison["available"])
        self.assertEqual(comparison["items"], [])
        self.assertTrue(query_holdings(self.root, "069500", start="20260102", end="20260105")["comparison"]["available"])
        for kwargs in ({"start":"20260105"}, {"start":"20260105","end":"20260102"}, {"date":"20260230"}):
            with self.assertRaises(ValueError): query_holdings(self.root, "069500", **kwargs)

    def test_comparison_preserves_missing_values_and_matches_domestic_isin(self):
        before = normalize_holdings(frame())
        after = [dict(before[0], code="KR7005930003", name="삼성전자 변경명", quantity="12.25", weight="36.00"),
                 dict(before[2]), dict(before[1], code="NEW", name="신규", quantity="3", weight="1")]
        rows = compare_holdings(before, after)
        held = next(row for row in rows if row["code"] == "KR7005930003")
        self.assertEqual(held["change"], "held")
        self.assertEqual(held["delta_quantity"], "2.00")
        self.assertEqual(held["delta_weight"], "0.50")
        self.assertEqual(sum(row["change"] == "added" for row in rows), 1)
        self.assertEqual(sum(row["change"] == "removed" for row in rows), 1)
        self.assertIsNone(next(row for row in rows if row["name"] == "현금")["delta_quantity"])

    def test_limit_days_tickers_and_http_route(self):
        self.assertEqual(self.collect(tickers=["069500"], limit_days=1)["success"], 1)
        script = Path(__file__).resolve().parents[1] / "scripts" / "serve_price_viewer.py"
        spec = importlib.util.spec_from_file_location("etf_viewer_test", script)
        viewer = importlib.util.module_from_spec(spec);spec.loader.exec_module(viewer)
        viewer.DATA = self.root
        handler = viewer.Handler.__new__(viewer.Handler);handler.send_json = Mock()
        handler.path = "/api/etf-holdings?ticker=069500&date=20260102";handler.do_GET()
        status, data = handler.send_json.call_args.args
        self.assertEqual(status, 200);self.assertEqual(data["as_of"], "2026-01-02")
        handler.path = "/api/etf-holdings?ticker=../../bad";handler.do_GET()
        self.assertEqual(handler.send_json.call_args.args[0], 400)

    def test_cli_defaults_and_selected_collection(self):
        from kr_market_data.cli import main
        config = self.root / "config.json"
        config.write_text(json.dumps({"data_dir":"data","request_interval_seconds":1,"request_timeout_seconds":20,"retry_attempts":1}), encoding="utf-8")
        with patch("sys.argv", ["kr-data","--config",str(config),"collect-etf-holdings","--end","20260105","--tickers","069500"]), patch("kr_market_data.cli.ensure_krx_credentials"), patch("kr_market_data.cli.PykrxProvider", return_value=self.provider), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(main(), 0)
        self.assertEqual(query_holdings(self.root / "data", "069500")["available_dates"], ["2026-01-02", "2026-01-05"])


if __name__ == "__main__":
    unittest.main()
