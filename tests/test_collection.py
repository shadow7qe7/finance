import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime
from zoneinfo import ZoneInfo

import pandas as pd

from kr_market_data.collector import Collector, latest_candidate
from kr_market_data.storage import Store, normalize_bars


def bars(dates=("2024-01-02", "2024-01-03"), close=100):
    return pd.DataFrame({"시가": 100, "고가": 110, "저가": 90, "종가": close, "거래량": 20}, index=pd.to_datetime(list(dates)))


class FakeProvider:
    def __init__(self):
        self.fail_market = None
        self.fail_ticker = None
        self.calls = []

    def calendar(self, start, end):
        return pd.bdate_range(start, end)

    def tickers(self, day, market):
        if market == self.fail_market:
            raise RuntimeError("upstream error")
        return [{"KOSPI": "005930", "KOSDAQ": "035900", "ETF": "069500"}[market]]

    def name(self, ticker, market):
        return "Fixture"

    def bars(self, start, end, ticker, market, basis):
        self.calls.append((start, end, ticker, basis))
        if ticker == self.fail_ticker:
            return pd.DataFrame()
        return bars(pd.bdate_range(start, end))


class DataTests(unittest.TestCase):
    def setUp(self):
        temp_root = Path(__file__).resolve().parent.parent / ".test-tmp"
        temp_root.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=temp_root)
        self.store = Store(self.temp.name)
        self.provider = FakeProvider()
        self.config = {"markets": ["KOSPI", "KOSDAQ", "ETF"], "start_date": "2024-01-02", "refresh_overlap_days": 2}
        self.collector = Collector(self.provider, self.store, self.config)

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def collect(self, end="2024-01-03", **kwargs):
        with contextlib.redirect_stdout(io.StringIO()):
            return self.collector.collect(end, **kwargs)

    def test_duplicate_dates_rejected(self):
        with self.assertRaises(ValueError):
            normalize_bars(bars(["2024-01-02"] * 2), "005930", "KOSPI", "raw", "2024-01-02", "2024-01-03")

    def test_zero_volume_preserved_untradable(self):
        frame = bars()
        frame.iloc[0] = [0, 0, 0, 100, 0]
        out = normalize_bars(frame, "005930", "KOSPI", "raw", "2024-01-02", "2024-01-03")
        self.assertFalse(out.iloc[0].tradable)
        self.assertEqual(out.iloc[0].close, 100)

    def test_missing_ohl_with_volume_preserved_for_review(self):
        for close, volume in [(18800, 1), (12350, 31), (2500, 437)]:
            for basis in ["raw", "adjusted"]:
                frame = bars()
                frame.iloc[0] = [0, 0, 0, close, volume]
                out = normalize_bars(frame, "001067", "KOSPI", basis, "2024-01-02", "2024-01-03")
                self.assertFalse(out.iloc[0].tradable)
                self.assertTrue(out.iloc[0].missing_ohl_with_volume)
                self.assertFalse(out.iloc[0].ohlc_rounding_warning)
                self.assertEqual(out.iloc[0].close, close)
                self.assertEqual(out.iloc[0].volume, volume)
                self.assertTrue(out.iloc[1].tradable)

    def test_missing_ohl_counted_as_review_and_deferred(self):
        def response(*args):
            frame = bars()
            frame.iloc[0] = [0, 0, 0, 18800, 1]
            return frame
        self.provider.bars = response
        result = self.collect()
        self.assertEqual(result["needs_review"], 5)
        self.assertEqual(result["failed"], 0)
        self.assertEqual(result["success"], 0)
        record = self.store.previous("005930", "KOSPI", "raw")
        quality = json.loads(record["quality_json"])
        self.assertEqual(quality["missing_ohl_with_volume_dates"], ["2024-01-02"])
        saved = pd.read_parquet(Path(self.temp.name) / record["path"])
        self.assertEqual(len(saved), 2)
        self.assertFalse(saved.iloc[0].tradable)
        rerun = self.collect()
        self.assertEqual(rerun["skipped"], 5)
        self.assertEqual(rerun["review_deferred"], 5)

    def test_partial_zero_prices_still_fail(self):
        frame = bars()
        frame.iloc[0] = [0, 110, 90, 100, 1]
        with self.assertRaises(ValueError):
            normalize_bars(frame, "001067", "KOSPI", "raw", "2024-01-02", "2024-01-03")

    def test_invalid_ohlc_rejected(self):
        with self.assertRaises(ValueError):
            normalize_bars(bars(close=120), "005930", "KOSPI", "raw", "2024-01-02", "2024-01-03")

    def test_one_won_adjusted_mismatch_preserves_original(self):
        out = normalize_bars(bars(close=111), "005930", "KOSPI", "adjusted", "2024-01-02", "2024-01-03")
        self.assertTrue(out.ohlc_rounding_warning.all())
        self.assertTrue((out.close == 111).all())
        self.assertTrue((out.high == 110).all())

    def test_larger_adjusted_mismatch_has_dates(self):
        with self.assertRaisesRegex(ValueError, "2024-01-02"):
            normalize_bars(bars(close=112), "005930", "KOSPI", "adjusted", "2024-01-02", "2024-01-03")

    def test_one_won_raw_mismatch_still_fails(self):
        with self.assertRaises(ValueError):
            normalize_bars(bars(close=111), "005930", "KOSPI", "raw", "2024-01-02", "2024-01-03")

    def test_truncated_adjusted_history_is_not_success(self):
        original = self.provider.bars
        self.provider.bars = lambda s, e, t, m, b: bars(["2024-01-03"]) if b == "adjusted" else original(s, e, t, m, b)
        result = self.collect()
        self.assertEqual(result["needs_review"], 2)
        self.assertEqual(result["success"], 3)
        quality = json.loads(self.store.previous("005930", "KOSPI", "adjusted")["quality_json"])
        self.assertEqual(quality["missing_sessions"], ["2024-01-02"])
        self.assertEqual(self.collect()["skipped"], 5)

    def test_old_quality_version_is_refetched(self):
        self.collect()
        with self.store.db:
            self.store.db.execute("UPDATE series SET quality_json='{}'")
        result = self.collect()
        self.assertEqual(result["success"], 5)
        self.assertEqual(result["skipped"], 0)

    def test_missing_raw_reference_blocks_adjusted_success(self):
        original = self.provider.bars
        self.provider.bars = lambda s, e, t, m, b: pd.DataFrame() if b == "raw" else original(s, e, t, m, b)
        result = self.collect()
        self.assertEqual(result["failed"], 2)
        self.assertEqual(result["needs_review"], 2)

    def test_failure_message_records_bad_dates(self):
        self.provider.bars = lambda *args: bars(close=200)
        self.collect()
        detail = self.store.db.execute("SELECT detail FROM attempts WHERE status='failed' LIMIT 1").fetchone()[0]
        self.assertIn("2024-01-02", detail)

    def test_rerun_does_not_refetch_successes(self):
        self.assertEqual(self.collect()["success"], 5)
        self.assertEqual(self.collect()["skipped"], 5)
        self.assertEqual(len(self.provider.calls), 5)

    def test_partial_universe_does_not_replace_snapshot(self):
        self.collect()
        self.provider.fail_market = "ETF"
        with self.assertRaises(RuntimeError):
            self.collect()
        self.assertEqual(self.store.db.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0], 3)

    def test_empty_bars_fail_and_can_resume(self):
        self.provider.fail_ticker = "005930"
        self.assertEqual(self.collect()["failed"], 2)
        self.assertIsNone(self.store.previous("005930", "KOSPI", "raw"))
        self.provider.fail_ticker = None
        summary = self.collect()
        self.assertEqual(summary["success"], 2)
        self.assertEqual(summary["skipped"], 3)

    def test_raw_and_stable_adjusted_are_incremental(self):
        self.collect("2024-01-10")
        self.provider.calls.clear()
        self.collect("2024-01-11")
        starts = {basis: start for start, end, ticker, basis in self.provider.calls if ticker == "005930"}
        self.assertEqual(starts["raw"], "20240108")
        self.assertEqual(starts["adjusted"], "20240108")
        record = self.store.previous("005930", "KOSPI", "raw")
        frame = pd.read_parquet(Path(self.temp.name) / record["path"])
        self.assertFalse(frame.date.duplicated().any())
        self.assertEqual(str(frame.date.min().date()), "2024-01-02")

    def test_failed_refresh_retains_previous_data(self):
        self.collect()
        prior = dict(self.store.previous("005930", "KOSPI", "raw"))
        self.provider.fail_ticker = "005930"
        self.collect("2024-01-04")
        self.assertEqual(prior, dict(self.store.previous("005930", "KOSPI", "raw")))

    def test_historical_versions_retained(self):
        self.collect()
        previous = self.store.previous("005930", "KOSPI", "raw")["path"]
        self.collect(force=True)
        current = self.store.previous("005930", "KOSPI", "raw")["path"]
        self.assertNotEqual(previous, current)
        self.assertTrue((Path(self.temp.name) / previous).exists())

    def test_cash_coverage_never_inferred_from_prices(self):
        self.collect()
        self.assertFalse(self.store.status()["distribution_reinvestment_ready"])

    def test_missing_session_flagged_and_deferred(self):
        self.provider.bars = lambda *args: bars(["2024-01-02"])
        self.collect()
        quality = json.loads(self.store.previous("005930", "KOSPI", "raw")["quality_json"])
        self.assertEqual(quality["missing_sessions"], ["2024-01-03"])
        self.assertEqual(self.collect()["review_deferred"], 5)

    def test_incremental_merge_keeps_old_missing_and_incomplete_dates(self):
        original = self.provider.bars
        def initial(s, e, t, m, b):
            f = original(s, e, t, m, b)
            f = f.drop(pd.Timestamp("2024-01-03"))
            f.loc[pd.Timestamp("2024-01-04")] = [0, 0, 0, 100, 20]
            return f
        self.provider.bars = initial
        self.collect("2024-01-10")
        self.provider.bars = original
        self.provider.calls.clear()
        self.collect("2024-01-11")
        q = json.loads(self.store.previous("005930", "KOSPI", "raw")["quality_json"])
        self.assertEqual(q["missing_sessions"], ["2024-01-03"])
        self.assertEqual(q["missing_ohl_with_volume_dates"], ["2024-01-04"])
        self.assertEqual(self.provider.calls[0][0], "20240108")

    def test_full_verified_replacement_clears_only_repaired_warning(self):
        original = self.provider.bars
        def initial(s, e, t, m, b):
            f = original(s, e, t, m, b)
            f.iloc[0] = [0, 0, 0, 100, 20]
            return f
        self.provider.bars = initial
        self.collect()
        self.provider.bars = original
        self.collect(force=True)
        q = json.loads(self.store.previous("005930", "KOSPI", "raw")["quality_json"])
        self.assertEqual(q["missing_ohl_with_volume_dates"], [])

    def test_weekend_and_intraday_candidate(self):
        tz = ZoneInfo("Asia/Seoul")
        self.assertEqual(latest_candidate(datetime(2026, 9, 20, 12, tzinfo=tz)), "2026-09-18")
        self.assertEqual(latest_candidate(datetime(2026, 9, 21, 14, tzinfo=tz)), "2026-09-18")


if __name__ == "__main__":
    unittest.main()
