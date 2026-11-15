"""Immutable Parquet history, transactional checkpoints and a bounded latest cache."""
import hashlib
from itertools import groupby
import json
import os
from pathlib import Path
import sqlite3
from uuid import uuid4

import pyarrow as pa
import pyarrow.parquet as pq

from .storage import ValidationError, utc_now

CATALOG = "etf_holdings_catalog.sqlite"
LEGACY = "etf_holdings.sqlite"
ITEM_FIELDS = ("code", "name", "quantity", "amount", "market_value", "weight")
SCHEMA = pa.schema([("ticker", pa.string()), ("as_of", pa.string()), ("ordinal", pa.int64()),
                    *[(field, pa.string()) for field in ITEM_FIELDS]])


def encoded(items):
    return json.dumps(items, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":"))


def digest(items):
    return hashlib.sha256(encoded(items).encode("utf-8")).hexdigest()


def file_digest(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def open_catalog(root):
    root = Path(root).resolve()
    path = root / CATALOG
    if not path.exists():
        path = root / LEGACY
    if not path.exists():
        return None
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("BEGIN")
    return db


def partition_path(root, relative):
    base = Path(root).resolve() / "etf_holdings"
    path = (Path(root).resolve() / relative).resolve()
    if not path.is_relative_to(base) or path.suffix != ".parquet":
        raise ValidationError("ETF 구성종목 파일 경로가 올바르지 않습니다.")
    return path


def read_partition(path, *, ticker=None, day=None):
    # Filter in Arrow before materializing Python rows for a single ETF query.
    filters = [("ticker", "=", ticker), ("as_of", "=", day)] if ticker is not None else None
    table = pq.read_table(path, filters=filters, partitioning=None)
    if table.schema != SCHEMA:
        raise ValidationError("ETF 구성종목 Parquet 형식이 올바르지 않습니다.")
    groups = {}
    for item in table.to_pylist():
        key = (item.pop("ticker"), item.pop("as_of"))
        items = groups.setdefault(key, [])
        if item.pop("ordinal") != len(items):
            raise ValidationError("ETF 구성종목 행 순서가 올바르지 않습니다.")
        items.append(item)
    return groups


def snapshot_items(root, db, row):
    if "items_json" in row.keys():
        return json.loads(row["items_json"])
    if row["path"] is None:
        pending = db.execute("SELECT items_json FROM pending WHERE ticker=? AND as_of=?",
                             (row["ticker"], row["as_of"])).fetchone()
        if pending is None:
            raise ValidationError("ETF 구성종목 임시 저장 자료가 없습니다.")
        items = json.loads(pending[0])
    else:
        items = read_partition(partition_path(root, row["path"]), ticker=row["ticker"], day=row["as_of"]).get((row["ticker"], row["as_of"]), [])
    if len(items) != row["item_count"] or digest(items) != row["sha256"]:
        raise ValidationError("ETF 구성종목 파일 검증에 실패했습니다.")
    return items


def latest_snapshots(db):
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='latest_snapshots'").fetchone():
        return db.execute("SELECT * FROM latest_snapshots ORDER BY ticker").fetchall()
    return db.execute("""SELECT s.* FROM snapshots s JOIN
        (SELECT ticker,MAX(as_of) as_of FROM snapshots GROUP BY ticker) latest
        USING(ticker,as_of) ORDER BY ticker""").fetchall()


class HoldingsStore:
    def __init__(self, root, *, catalog_name=CATALOG):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        if catalog_name == CATALOG and (self.root / LEGACY).exists() and not (self.root / CATALOG).exists():
            raise ValidationError("기존 ETF 자료를 먼저 이전하세요: python -m kr_market_data migrate-etf-holdings")
        self.db = sqlite3.connect(self.root / catalog_name, timeout=30)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS snapshots (
                ticker TEXT NOT NULL, as_of TEXT NOT NULL, fetched_at TEXT NOT NULL,
                path TEXT, item_count INTEGER NOT NULL, sha256 TEXT NOT NULL,
                PRIMARY KEY(ticker,as_of));
            CREATE INDEX IF NOT EXISTS snapshots_date ON snapshots(as_of,ticker);
            CREATE TABLE IF NOT EXISTS attempts (
                ticker TEXT NOT NULL, as_of TEXT NOT NULL, attempted_at TEXT NOT NULL,
                status TEXT NOT NULL, PRIMARY KEY(ticker,as_of));
            CREATE TABLE IF NOT EXISTS pending (
                ticker TEXT NOT NULL, as_of TEXT NOT NULL, items_json TEXT NOT NULL,
                PRIMARY KEY(ticker,as_of));
            CREATE TABLE IF NOT EXISTS latest_snapshots (
                ticker TEXT PRIMARY KEY, as_of TEXT NOT NULL, fetched_at TEXT NOT NULL,
                items_json TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)

    def has(self, ticker, day):
        row = self.db.execute("""SELECT s.path FROM snapshots s JOIN attempts a USING(ticker,as_of)
            WHERE s.ticker=? AND s.as_of=? AND a.status='success'""", (ticker, day)).fetchone()
        if row is None:
            return False
        if row["path"] is not None:
            return partition_path(self.root, row["path"]).is_file()
        return self.db.execute("SELECT 1 FROM pending WHERE ticker=? AND as_of=?", (ticker, day)).fetchone() is not None

    def _latest(self, ticker, day, fetched_at, text):
        self.db.execute("""INSERT INTO latest_snapshots VALUES(?,?,?,?)
            ON CONFLICT(ticker) DO UPDATE SET as_of=excluded.as_of, fetched_at=excluded.fetched_at,
            items_json=excluded.items_json WHERE excluded.as_of >= latest_snapshots.as_of""",
            (ticker, day, fetched_at, text))

    def save(self, ticker, day, items):
        # Keep decimal strings, original codes, nulls and row order losslessly.
        self._validate_items(items)
        now, text = utc_now(), encoded(items)
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO snapshots VALUES(?,?,?,NULL,?,?)",
                            (ticker, day, now, len(items), digest(items)))
            self.db.execute("INSERT OR REPLACE INTO pending VALUES(?,?,?)", (ticker, day, text))
            self.db.execute("INSERT OR REPLACE INTO attempts VALUES(?,?,?,?)", (ticker, day, now, "success"))
            self._latest(ticker, day, now, text)
        if self.db.execute("SELECT COUNT(*) FROM pending").fetchone()[0] >= 50:
            self.flush()

    @staticmethod
    def _validate_items(items):
        for item in items:
            if set(item) != set(ITEM_FIELDS) or any(value is not None and not isinstance(value, str) for value in item.values()):
                raise ValidationError("ETF 구성종목 저장 형식이 올바르지 않습니다.")

    def _write_partition(self, snapshots):
        day = snapshots[0]["as_of"]
        if any(row["as_of"] != day for row in snapshots):
            raise ValidationError("날짜별 구성종목 파일에는 같은 날짜만 저장할 수 있습니다.")
        records, expected = [], {}
        for row in snapshots:
            items = json.loads(row["items_json"])
            self._validate_items(items)
            expected[(row["ticker"], day)] = items
            records.extend({"ticker": row["ticker"], "as_of": day, "ordinal": i, **item} for i, item in enumerate(items))
        relative = Path("etf_holdings") / day / (uuid4().hex + ".parquet")
        target = partition_path(self.root, relative)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".tmp")
        try:
            pq.write_table(pa.Table.from_pylist(records, schema=SCHEMA), temporary, compression="zstd")
            actual = read_partition(temporary)
            if any(actual.get(key, []) != items for key, items in expected.items()):
                raise ValidationError("ETF Parquet 저장 전후 데이터가 다릅니다.")
            with temporary.open("rb+") as stream:
                os.fsync(stream.fileno())
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
        return relative.as_posix()

    def flush(self):
        """Publish immutable batches; checkpoints remain readable even after a crash."""
        while True:
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                day = self.db.execute("SELECT MIN(as_of) FROM pending").fetchone()[0]
                if day is None:
                    return
                rows = self.db.execute("""SELECT s.*,p.items_json FROM snapshots s JOIN pending p USING(ticker,as_of)
                    WHERE s.as_of=? ORDER BY ticker LIMIT 50""", (day,)).fetchall()
                if not rows:
                    raise ValidationError("ETF 임시 저장 목록이 일치하지 않습니다.")
                relative = self._write_partition(rows)
                for row in rows:
                    self.db.execute("UPDATE snapshots SET path=? WHERE ticker=? AND as_of=?", (relative, row["ticker"], day))
                    self.db.execute("DELETE FROM pending WHERE ticker=? AND as_of=?", (row["ticker"], day))

    def import_day(self, rows):
        """Migration writes an entire day in one file, preserving collection times."""
        relative = self._write_partition(rows)
        with self.db:
            for row in rows:
                items = json.loads(row["items_json"])
                self.db.execute("INSERT OR REPLACE INTO snapshots VALUES(?,?,?,?,?,?)",
                                (row["ticker"], row["as_of"], row["fetched_at"], relative, len(items), digest(items)))
                self._latest(row["ticker"], row["as_of"], row["fetched_at"], encoded(items))

    def failed(self, ticker, day):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO attempts VALUES(?,?,?,?)", (ticker, day, utc_now(), "failed"))


def verify_migration(source, store):
    """Read every published row back and compare against the preserved source."""
    snapshots = store.db.execute("SELECT * FROM snapshots ORDER BY path,ticker,as_of").fetchall()
    if len(snapshots) != source.execute("SELECT COUNT(*) FROM snapshots").fetchone()[0]:
        raise ValidationError("이전 전후 ETF 구성 기록 수가 다릅니다.")
    total_rows, total_bytes, files = 0, 0, 0
    for relative, group in groupby(snapshots, key=lambda row: row["path"]):
        path = partition_path(store.root, relative)
        actual = read_partition(path)
        group = list(group)
        if set(actual) - {(row["ticker"], row["as_of"]) for row in group}:
            raise ValidationError("Parquet에 예상하지 않은 ETF 기록이 있습니다.")
        for row in group:
            old = source.execute("SELECT * FROM snapshots WHERE ticker=? AND as_of=?", (row["ticker"], row["as_of"])).fetchone()
            items = actual.get((row["ticker"], row["as_of"]), [])
            if (old is None or old["fetched_at"] != row["fetched_at"] or json.loads(old["items_json"]) != items
                    or len(items) != row["item_count"] or digest(items) != row["sha256"]):
                raise ValidationError("이전 전후 ETF 구성종목 값이 다릅니다.")
            total_rows += len(items)
        total_bytes += path.stat().st_size
        files += 1
    old_attempts = [tuple(row) for row in source.execute("SELECT * FROM attempts ORDER BY ticker,as_of")]
    new_attempts = [tuple(row) for row in store.db.execute("SELECT * FROM attempts ORDER BY ticker,as_of")]
    if old_attempts != new_attempts:
        raise ValidationError("이전 전후 ETF 수집 이력이 다릅니다.")
    latest = latest_snapshots(store.db)
    if len(latest) != source.execute("SELECT COUNT(DISTINCT ticker) FROM snapshots").fetchone()[0]:
        raise ValidationError("최신 ETF 검색 목록 수가 다릅니다.")
    for row in latest:
        old = source.execute("SELECT * FROM snapshots WHERE ticker=? ORDER BY as_of DESC LIMIT 1", (row["ticker"],)).fetchone()
        if row["as_of"] != old["as_of"] or row["fetched_at"] != old["fetched_at"] or json.loads(row["items_json"]) != json.loads(old["items_json"]):
            raise ValidationError("최신 ETF 검색 자료가 원본과 다릅니다.")
    return {"snapshots": len(snapshots), "rows": total_rows, "etfs": len(latest),
            "attempts": len(old_attempts), "parquet_files": files, "parquet_bytes": total_bytes}


def migrate_holdings(root, progress=print):
    root = Path(root).resolve()
    final = root / CATALOG
    legacy = root / LEGACY
    if final.exists():
        return {"status": "already_migrated", "catalog": str(final), "legacy_preserved": legacy.exists()}
    if not legacy.exists():
        raise ValidationError("이전할 기존 ETF 구성종목 SQLite 파일이 없습니다.")
    source = sqlite3.connect(legacy.as_uri() + "?mode=ro", uri=True, timeout=30)
    source.row_factory = sqlite3.Row
    store = None
    staging_name = "etf_holdings.migrating.sqlite"
    try:
        source.execute("BEGIN")
        source.execute("SELECT COUNT(*) FROM snapshots").fetchone()  # Pin a consistent read transaction.
        fingerprint = file_digest(legacy)
        store = HoldingsStore(root, catalog_name=staging_name)
        prior = store.db.execute("SELECT value FROM metadata WHERE key='legacy_sha256'").fetchone()
        if prior and prior[0] != fingerprint:
            raise ValidationError("이전 작업 이후 원본이 변경되었습니다. 수집을 중지하고 이전 상태를 확인하세요.")
        with store.db:
            store.db.execute("INSERT OR REPLACE INTO metadata VALUES('legacy_sha256',?)", (fingerprint,))
        cursor = source.execute("SELECT * FROM snapshots ORDER BY as_of,ticker")
        for day, group in groupby(cursor, key=lambda row: row["as_of"]):
            rows = list(group)
            saved = {row["ticker"]: row for row in store.db.execute("SELECT * FROM snapshots WHERE as_of=?", (day,))}
            complete = len(saved) == len(rows) and all(row["ticker"] in saved
                and saved[row["ticker"]]["sha256"] == digest(json.loads(row["items_json"]))
                and partition_path(root, saved[row["ticker"]]["path"]).is_file() for row in rows)
            if not complete:
                store.import_day(rows)
            progress(f"{day}: ETF {len(rows)}개 {'이전 완료분 확인' if complete else 'Parquet 이전'}")
        with store.db:
            store.db.execute("DELETE FROM attempts")
            store.db.executemany("INSERT INTO attempts VALUES(?,?,?,?)", [tuple(row) for row in source.execute("SELECT * FROM attempts")])
        progress("모든 구성종목 값·수집 이력·최신 검색 자료를 원본과 대조하는 중…")
        report = verify_migration(source, store)
        if file_digest(legacy) != fingerprint:
            raise ValidationError("이전 중 원본 파일이 변경되어 전환하지 않았습니다.")
        with store.db:
            store.db.execute("INSERT OR REPLACE INTO metadata VALUES('migration_verified_at',?)", (utc_now(),))
        store.db.close()
        store = None
        # Readers continue to use the legacy DB until this single atomic publication.
        os.rename(root / staging_name, final)
        return {"status": "migrated", **report, "catalog": str(final), "catalog_bytes": final.stat().st_size,
                "legacy": str(legacy), "legacy_bytes": legacy.stat().st_size, "legacy_sha256": fingerprint,
                "legacy_preserved": True, "verified": True}
    finally:
        source.close()
        if store is not None:
            store.db.close()
