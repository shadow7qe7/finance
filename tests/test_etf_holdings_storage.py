import contextlib
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from kr_market_data.etf_holdings import HoldingsStore, collect_holdings, query_holdings
from kr_market_data.etf_holdings_storage import CATALOG, LEGACY, file_digest, migrate_holdings
from kr_market_data.etf_search import search_etfs
from kr_market_data.storage import ValidationError
from test_etf_holdings import Provider, frame
from kr_market_data.etf_holdings import normalize_holdings


class StorageTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.items = normalize_holdings(frame())

    def store(self):
        store = HoldingsStore(self.root)
        self.addCleanup(store.db.close)
        return store

    def legacy(self):
        db = sqlite3.connect(self.root / LEGACY)
        db.executescript("""
            CREATE TABLE snapshots (ticker TEXT,as_of TEXT,fetched_at TEXT,items_json TEXT,PRIMARY KEY(ticker,as_of));
            CREATE TABLE attempts (ticker TEXT,as_of TEXT,attempted_at TEXT,status TEXT,PRIMARY KEY(ticker,as_of));
        """)
        records = [("069500", "2026-01-02", "old", self.items),
                   ("069500", "2026-01-05", "new", [dict(self.items[0], weight="40.25"), *self.items[1:]]),
                   ("0000D0", "2026-01-05", "new", [])]
        db.executemany("INSERT INTO snapshots VALUES(?,?,?,?)", [(ticker, day, stamp, json.dumps(items)) for ticker, day, stamp, items in records])
        db.executemany("INSERT INTO attempts VALUES(?,?,?,?)", [("069500","2026-01-02","old","success"),
            ("069500","2026-01-05","retry","failed"),("0000D0","2026-01-05","new","success"),
            ("999999","2026-01-06","failed","failed")])
        db.commit();db.close()
        return file_digest(self.root / LEGACY)

    def test_checkpoints_survive_reopen_then_publish_losslessly(self):
        store = self.store()
        store.save("069500", "2026-01-02", self.items)
        self.assertTrue(store.has("069500", "2026-01-02"))
        self.assertEqual(query_holdings(self.root, "069500")["items"], self.items)
        self.assertEqual(list(self.root.glob("etf_holdings/**/*.parquet")), [])
        store.db.close()
        reopened = self.store()
        self.assertTrue(reopened.has("069500", "2026-01-02"))
        reopened.flush()
        self.assertEqual(len(list(self.root.glob("etf_holdings/2026-01-02/*.parquet"))), 1)
        self.assertEqual(reopened.db.execute("SELECT COUNT(*) FROM pending").fetchone()[0], 0)
        self.assertEqual(query_holdings(self.root, "069500")["items"], self.items)
        self.assertNotIn("items_json", [row[1] for row in reopened.db.execute("PRAGMA table_info(snapshots)")])

    def test_batches_by_day_and_latest_cache_does_not_grow_with_history(self):
        store = self.store()
        for i in range(51):
            store.save(f"{i:06d}", "2026-01-02", self.items)
        self.assertEqual(len(list(self.root.glob("etf_holdings/2026-01-02/*.parquet"))), 1)
        self.assertEqual(store.db.execute("SELECT COUNT(*) FROM pending").fetchone()[0], 1)
        store.save("000000", "2026-01-05", [dict(self.items[0], weight="55")])
        store.save("000000", "2025-12-31", self.items)
        store.flush()
        self.assertEqual(store.db.execute("SELECT COUNT(*) FROM latest_snapshots").fetchone()[0], 51)
        result = search_etfs(self.root, "005930", sort="weight_desc")
        self.assertEqual(result["items"][0]["ticker"], "000000")
        self.assertEqual(result["items"][0]["sort_weight"], "55")
        self.assertEqual(query_holdings(self.root, "000000", date="20260102")["items"], self.items)

    def test_failed_publish_keeps_pending_and_retryable_checkpoint(self):
        store = self.store()
        store.save("069500", "2026-01-02", self.items)
        with patch("kr_market_data.etf_holdings_storage.os.replace", side_effect=OSError("disk")):
            with self.assertRaises(OSError): store.flush()
        self.assertTrue(store.has("069500", "2026-01-02"))
        self.assertEqual(query_holdings(self.root, "069500")["items"], self.items)
        self.assertEqual(list(self.root.glob("etf_holdings/**/*.tmp")), [])
        store.flush()
        path = next(self.root.glob("etf_holdings/**/*.parquet"))
        path.unlink()
        self.assertFalse(store.has("069500", "2026-01-02"))

    def test_failed_force_keeps_previous_success_and_old_file_is_immutable(self):
        store = self.store()
        store.save("069500", "2026-01-02", self.items);store.flush()
        old_path = next(self.root.glob("etf_holdings/**/*.parquet"))
        old_hash = file_digest(old_path)
        store.failed("069500", "2026-01-02")
        self.assertFalse(store.has("069500", "2026-01-02"))
        self.assertEqual(query_holdings(self.root, "069500")["items"], self.items)
        replacement = [dict(self.items[0], weight="0.00")]
        store.save("069500", "2026-01-02", replacement);store.flush()
        self.assertEqual(file_digest(old_path), old_hash)
        self.assertEqual(query_holdings(self.root, "069500")["items"], replacement)

    def test_migration_preserves_source_queries_attempts_and_resume(self):
        original_hash = self.legacy()
        before = query_holdings(self.root, "069500", start="20260102", end="20260105")
        search_before = search_etfs(self.root, "005930", sort="weight_desc")
        with self.assertRaises(ValidationError): HoldingsStore(self.root)
        report = migrate_holdings(self.root, progress=lambda _: None)
        self.assertTrue(report["verified"])
        self.assertEqual(report["snapshots"], 3)
        self.assertEqual(report["rows"], 6)
        self.assertEqual(report["parquet_files"], 2)
        self.assertEqual(file_digest(self.root / LEGACY), original_hash)
        self.assertEqual(query_holdings(self.root, "069500", start="20260102", end="20260105"), before)
        self.assertEqual(search_etfs(self.root, "005930", sort="weight_desc"), search_before)
        store = self.store()
        self.assertTrue(store.has("069500", "2026-01-02"))
        self.assertFalse(store.has("069500", "2026-01-05"))
        provider = Provider()
        with contextlib.redirect_stdout(io.StringIO()):
            result = collect_holdings(provider, store, {}, end="20260105", tickers=["069500"])
        self.assertEqual(result["skipped"], 1)
        self.assertEqual(provider.calls, [("20260105", "069500")])
        self.assertEqual(file_digest(self.root / LEGACY), original_hash)
        self.assertEqual(migrate_holdings(self.root)["status"], "already_migrated")

    def test_interrupted_migration_is_not_published_and_resumes(self):
        original_hash = self.legacy()
        def stop(message):
            if message.startswith("2026-01-02"):
                raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt): migrate_holdings(self.root, progress=stop)
        self.assertFalse((self.root / CATALOG).exists())
        self.assertEqual(query_holdings(self.root, "069500", date="20260102")["items"], self.items)
        first = next(self.root.glob("etf_holdings/**/*.parquet"))
        report = migrate_holdings(self.root, progress=lambda _: None)
        self.assertEqual(report["parquet_files"], 2)
        self.assertEqual(len(list(self.root.glob("etf_holdings/**/*.parquet"))), 2)
        self.assertTrue(first.exists())
        self.assertEqual(file_digest(self.root / LEGACY), original_hash)

    def test_migration_verification_failure_never_switches_reader(self):
        self.legacy()
        with patch("kr_market_data.etf_holdings_storage.verify_migration", side_effect=ValidationError("mismatch")):
            with self.assertRaises(ValidationError): migrate_holdings(self.root, progress=lambda _: None)
        self.assertFalse((self.root / CATALOG).exists())
        self.assertEqual(query_holdings(self.root, "069500", date="20260102")["items"], self.items)
        # Tamper with the staged output: the real verifier must reject it too.
        next(self.root.glob("etf_holdings/**/*.parquet")).write_bytes(b"damaged")
        with self.assertRaises(Exception): migrate_holdings(self.root, progress=lambda _: None)
        self.assertFalse((self.root / CATALOG).exists())

    def test_migration_cli_never_requests_krx_login(self):
        self.legacy()
        config = self.root / "config.json"
        config.write_text(json.dumps({"data_dir":"."}), encoding="utf-8")
        from kr_market_data.cli import main
        with patch("sys.argv", ["kr-data", "--config", str(config), "migrate-etf-holdings"]), patch("kr_market_data.cli.ensure_krx_credentials") as credentials, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(main(), 0)
            credentials.assert_not_called()
        report = json.loads((self.root / "reports/etf-holdings-migration.json").read_text(encoding="utf-8"))
        self.assertTrue(report["verified"])


if __name__ == "__main__":
    unittest.main()
