import contextlib
import io
import json
from pathlib import Path
import tempfile
import unittest

import pandas as pd

from kr_market_data.collector import Collector
from kr_market_data.storage import Store, ValidationError
from kr_market_data.review import build_report, recheck, load_for_analysis, windows, repair_candidates
from test_collection import FakeProvider


class ReviewTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parent.parent / ".test-tmp"
        root.mkdir(exist_ok=True)
        self.tmp = tempfile.TemporaryDirectory(dir=root)
        self.store = Store(self.tmp.name)
        self.provider = FakeProvider()
        self.original = self.provider.bars
        self.config = {"markets": ["KOSPI", "KOSDAQ", "ETF"], "start_date": "2024-01-02", "refresh_overlap_days": 2}
        self.collector = Collector(self.provider, self.store, self.config)

    def tearDown(self):
        self.store.db.close()
        self.tmp.cleanup()

    def seed(self, missing=False):
        def response(s, e, t, m, b):
            f = self.original(s, e, t, m, b)
            if missing:
                return f.drop(pd.Timestamp("2024-01-03"))
            f.iloc[0] = [0, 0, 0, 100, 20]
            return f
        self.provider.bars = response
        with contextlib.redirect_stdout(io.StringIO()):
            self.collector.collect("2024-01-10")

    def check(self, **kwargs):
        with contextlib.redirect_stdout(io.StringIO()):
            return recheck(self.store, self.provider, **kwargs)

    def test_report_and_conservative_consumer_preserve_original(self):
        self.seed()
        report = build_report(self.store)
        self.assertEqual(report["review_series"], 5)
        self.assertEqual(report["review_securities"], 3)
        f = load_for_analysis(self.store, "005930", "KOSPI", "raw")
        self.assertTrue(pd.isna(f.iloc[0].close))
        self.assertFalse(f.iloc[0].quality_usable)
        p = self.store.previous("005930", "KOSPI", "raw")["path"]
        self.assertEqual(pd.read_parquet(self.store.root / p).iloc[0].close, 100)

    def test_missing_history_excludes_security(self):
        self.seed(missing=True)
        self.assertEqual(len(build_report(self.store)["excluded_securities"]), 3)
        with self.assertRaises(ValidationError):
            load_for_analysis(self.store, "005930", "KOSPI", "raw")

    def test_recheck_resumes_and_does_not_replace_adjusted_history(self):
        self.seed()
        before = dict(self.store.previous("005930", "KOSPI", "adjusted"))
        self.provider.bars = self.original
        first = self.check(max_requests=1)
        self.assertEqual(first["requests"], 1)
        self.assertEqual(first["remaining_windows"], 4)
        second = self.check(max_requests=10)
        self.assertEqual(second["requests"], 4)
        self.assertEqual(second["skipped_checks"], 1)
        self.assertEqual(self.check()["requests"], 0)
        self.assertEqual(before, dict(self.store.previous("005930", "KOSPI", "adjusted")))
        self.assertEqual(self.store.db.execute("SELECT count(*) FROM review_checks WHERE outcome='correction_candidate'").fetchone()[0], 5)
        self.assertEqual(self.check(max_requests=1, repeat=True)["requests"], 1)

    def test_failed_recheck_is_retryable_and_does_not_expose_unknown_error(self):
        self.seed()
        self.provider.bars = lambda *a: (_ for _ in ()).throw(RuntimeError("secret"))
        self.assertEqual(self.check(max_requests=1)["failed"], 1)
        detail = self.store.db.execute('SELECT detail_json FROM review_checks').fetchone()[0]
        self.assertNotIn("secret", detail)
        self.provider.bars = self.original
        next_run = self.check(max_requests=1)
        self.assertEqual(next_run["deferred_failed_windows"], 1)
        self.assertEqual(next_run["requests"], 1)
        with contextlib.redirect_stdout(io.StringIO()):
            repeated = self.check(max_requests=1, repeat=True)
        self.assertEqual(repeated["requests"], 1)

    def test_large_history_gaps_do_not_starve_other_reviews(self):
        self.seed()
        row = self.store.previous("035900", "KOSDAQ", "adjusted")
        quality = json.loads(row["quality_json"])
        quality["missing_sessions"] = pd.bdate_range("2015-01-01", "2020-01-01").strftime("%Y-%m-%d").tolist()
        with self.store.db:
            self.store.db.execute("UPDATE series SET quality_json=? WHERE ticker='035900' AND basis='adjusted'", (json.dumps(quality),))
        self.provider.calls.clear()
        result = self.check(max_requests=20)
        self.assertEqual(result["deferred_long_gap_series"], 1)
        self.assertEqual(result["deferred_long_gap_securities"], ["035900"])
        self.assertEqual(result["requests"], 5)
        self.assertEqual(result["remaining_windows"], 0)
        self.assertTrue(all(c[1] == "20240110" for c in self.provider.calls))

    def test_unchanged_anomaly_recorded_once(self):
        self.seed()
        self.check(max_requests=10)
        self.assertEqual(self.store.db.execute("SELECT count(*) FROM review_checks WHERE outcome='anomaly_reconfirmed'").fetchone()[0], 5)
        self.assertEqual(self.check()["requests"], 0)

    def test_large_gap_windows_cover_all_targets_once_and_are_bounded(self):
        dates = pd.bdate_range("2010-01-01", "2020-01-01").strftime("%Y-%m-%d").tolist()
        chunks = list(windows(dates))
        self.assertEqual([d for s, e, ds in chunks for d in ds], dates)
        self.assertTrue(all((pd.Timestamp(e)-pd.Timestamp(s)).days <= 30 for s, e, ds in chunks))

    def test_candidate_repair_only_selected_ticker_preserves_versions(self):
        self.seed()
        old = dict(self.store.previous("005930", "KOSPI", "adjusted"))
        other = dict(self.store.previous("035900", "KOSDAQ", "raw"))
        self.provider.bars = self.original
        self.check(ticker="005930")
        self.provider.calls.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            result = repair_candidates(self.store, self.provider, self.config, "005930")
        self.assertEqual(result["repaired_clean"], 2)
        self.assertTrue(all(x[2] == "005930" for x in self.provider.calls))
        self.assertTrue(all(x[0] == "20240102" for x in self.provider.calls))
        self.assertTrue((self.store.root / old["path"]).exists())
        self.assertNotEqual(old["path"], self.store.previous("005930", "KOSPI", "adjusted")["path"])
        self.assertEqual(other, dict(self.store.previous("035900", "KOSDAQ", "raw")))
        self.assertEqual(len(build_report(self.store)["repair_history"]), 2)
        self.assertEqual(repair_candidates(self.store, self.provider, self.config)["selected_series"], 0)

    def test_failed_candidate_repair_retains_original(self):
        self.seed()
        self.provider.bars = self.original
        self.check(ticker="005930")
        before = dict(self.store.previous("005930", "KOSPI", "raw"))
        self.provider.fail_ticker = "005930"
        with contextlib.redirect_stdout(io.StringIO()):
            result = repair_candidates(self.store, self.provider, self.config)
        self.assertEqual(result["failed"], 2)
        self.assertEqual(before, dict(self.store.previous("005930", "KOSPI", "raw")))
