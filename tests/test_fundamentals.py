import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

import pandas as pd
import pyarrow.parquet as pq

from kr_market_data import cli
from kr_market_data.fundamentals import normalize
from kr_market_data.storage import ValidationError


def krx_response():
    return pd.DataFrame({
        "ISU_SRT_CD": ["005930", "0087F0"], "ISU_ABBRV": ["보통주", "예시"],
        "EPS": ["3,166", "-300"], "PER": ["26.22", "-"], "PBR": ["1.71", ""],
        "BPS": ["37,528", "0"], "DPS": ["1,416", "0"], "DVD_YLD": ["1.42", "0.00"],
        "MKTCAP": ["9,007,199,254,740,993", "-"],
    })


class FundamentalsTests(unittest.TestCase):
    def test_krx_format_missing_zero_and_precision(self):
        table = normalize(krx_response(), "2026-01-02", "KOSPI")
        first, second = table.to_pylist()
        self.assertEqual((first["market_cap"], second["market_cap"]), (9007199254740993, None))
        self.assertEqual((first["date"], first["ticker"], first["eps"], first["per"]),
                         (date(2026, 1, 2), "005930", 3166, 26.22))
        self.assertEqual((second["ticker"], second["eps"], second["per"], second["pbr"],
                          second["dps"], second["dividend_yield_pct"]),
                         ("0087F0", -300, None, None, 0, 0))

    def test_unusable_responses_fail(self):
        for changes in ({"ISU_SRT_CD": ["005930","005930"]}, {"PBR":"?"}, {"EPS":"1.5"},
                        {"PER":"1,1"}, {"ISU_SRT_CD":"0001"}, {"MKTCAP":"-"}, {"MKTCAP":"1.5"}):
            with self.subTest(changes=changes), self.assertRaises(ValidationError):
                normalize(krx_response().assign(**changes), "2026-01-02", "KOSPI")
        with self.assertRaises(ValidationError):
            normalize(krx_response().drop(columns="PER"), "2026-01-02", "KOSPI")

    def test_cli_backfill_resume_and_atomic_refresh(self):
        tmp = Path(".test-tmp")
        tmp.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=tmp) as directory:
            root = Path(directory)
            config = root / "config.json"
            config.write_text(json.dumps(dict(data_dir="data", request_interval_seconds=0,
                                              request_timeout_seconds=1, retry_attempts=1)))
            provider = Mock()
            days = pd.to_datetime(["2026-01-02", "2026-01-05"])
            provider.calendar.side_effect = lambda start,end: days[(days >= pd.Timestamp(start)) & (days <= pd.Timestamp(end))]
            def run(*extra):
                args = ["kr_market_data", "--config", str(config), "collect-fundamentals",
                        "--end", "20260105", *extra]
                with patch("sys.argv", args), patch.object(cli, "ensure_krx_credentials"), \
                        patch.object(cli, "PykrxProvider", return_value=provider), redirect_stdout(io.StringIO()):
                    return cli.main()
            provider.fundamentals.side_effect = [krx_response(), RuntimeError("private upstream detail")]
            self.assertEqual(run("--limit-days", "1"), 2)
            report = json.loads((root / "reports/fundamentals.json").read_text(encoding="utf8"))
            self.assertEqual(report["failures"], [dict(date="2026-01-02", market="KOSDAQ", reason="RuntimeError")])
            path = root / "data/fundamentals/KOSPI/2026-01-02.parquet"
            previous = path.read_bytes()
            provider.fundamentals.side_effect = None
            provider.fundamentals.return_value = krx_response()
            provider.fundamentals.reset_mock()
            self.assertEqual(run(), 0)
            self.assertEqual([call.args for call in provider.fundamentals.call_args_list],
                             [("20260102","KOSDAQ"),("20260105","KOSPI"),("20260105","KOSDAQ")])
            self.assertEqual(path.read_bytes(), previous)
            self.assertEqual(len(list((root / "data").rglob("*.parquet"))), 4)
            provider.fundamentals.return_value = krx_response().assign(PER="invalid")
            self.assertEqual(run("--limit-days", "1", "--markets", "KOSPI", "--force"), 2)
            self.assertEqual(path.read_bytes(), previous)
            provider.fundamentals.return_value = krx_response().assign(PER="12.34")
            self.assertEqual(run("--limit-days", "1", "--markets", "KOSPI", "--force"), 0)
            table = pq.read_table(path)
            self.assertEqual(table["per"].to_pylist(), [12.34, 12.34])
            self.assertIn(b"fetched_at", table.schema.metadata)
            # Legacy partitions remain valid for historical comparisons. Upgrade
            # the last selected day even if the user did not request --force.
            latest = path.with_name("2026-01-05.parquet")
            for old in (path, latest):
                legacy = pq.read_table(old).drop_columns(["market_cap"])
                tags = dict(legacy.schema.metadata)
                tags.pop(b"market_cap_source")
                tags[b"schema_version"] = b"1"
                pq.write_table(legacy.replace_schema_metadata(tags), old)
            provider.fundamentals.reset_mock()
            self.assertEqual(run("--markets", "KOSPI"), 0)
            provider.fundamentals.assert_called_once_with("20260105", "KOSPI")
            self.assertNotIn("market_cap", pq.read_schema(path).names)
            self.assertEqual(pq.read_table(latest)["market_cap"].to_pylist(), [9007199254740993, None])
            provider.bars.assert_not_called()
            self.assertFalse((root / "data/catalog.sqlite").exists())
