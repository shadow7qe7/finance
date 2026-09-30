import hashlib
from importlib.metadata import version
import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import numpy as np
import pandas as pd


FIELDS = {"시가": "open", "고가": "high", "저가": "low", "종가": "close",
          "거래량": "volume", "거래대금": "value", "등락률": "change_pct",
          "NAV": "nav", "기초지수": "underlying_index"}
REQUIRED = ["open", "high", "low", "close", "volume"]


class ValidationError(ValueError):
    """Safe diagnostic containing only validation rules and market data."""


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def with_quality_flags(frame):
    """Reconstruct derived flags for older Parquet schemas without altering prices."""
    out = frame.copy()
    traded = out.volume > 0
    missing = traded & (out[["open", "high", "low"]] == 0).all(axis=1) & (out.close > 0)
    prices = out[["open", "high", "low", "close"]].astype("float64")
    upper = prices[["open", "close", "low"]].max(axis=1) > prices.high
    lower = prices.low > prices[["open", "close", "high"]].min(axis=1)
    out["missing_ohl_with_volume"] = missing
    out["tradable"] = traded & (out.close > 0) & ~missing
    out["ohlc_rounding_warning"] = traded & ~missing & (upper | lower)
    return out


def normalize_bars(frame, ticker, market, basis, start, end):
    if frame.empty:
        raise ValidationError("Empty data cannot be marked successful")
    out = frame.rename(columns=FIELDS).copy()
    if not set(REQUIRED).issubset(out.columns):
        raise ValidationError("Missing required OHLCV columns")
    out.index = pd.to_datetime(out.index)
    if out.index.has_duplicates or out.index.isna().any():
        raise ValidationError("Duplicate or invalid dates")
    if (out.index < pd.Timestamp(start)).any() or (out.index > pd.Timestamp(end)).any():
        raise ValidationError("Dates outside requested interval")
    for col in REQUIRED + ["value", "nav", "underlying_index", "change_pct"]:
        if col in out:
            out[col] = pd.to_numeric(out[col], errors="raise")
    if not np.isfinite(out[REQUIRED].to_numpy(dtype=float)).all():
        raise ValidationError("Null or infinite OHLCV")
    if (out[REQUIRED] < 0).any().any():
        raise ValidationError("Negative OHLCV")
    traded = out.volume > 0
    missing_ohl = traded & (out[["open", "high", "low"]] == 0).all(axis=1) & (out.close > 0)
    # KRX ETF prices are uint32. Subtracting them directly wraps negative
    # differences into huge positive values. Cast only the validation view;
    # preserve original prices and volumes in the stored data.
    prices = out[["open", "high", "low", "close"]].astype("float64")
    upper_gap = (prices[["open", "close", "low"]].max(axis=1) - prices.high).clip(lower=0)
    lower_gap = (prices.low - prices[["open", "close", "high"]].min(axis=1)).clip(lower=0)
    tolerance = 1 if basis == "adjusted" else 0
    bad = traded & ~missing_ohl & ((out[["open", "high", "low", "close"]] <= 0).any(axis=1)
                    | (upper_gap > tolerance) | (lower_gap > tolerance))
    if bad.any():
        examples = out.loc[bad, REQUIRED].head(5).to_json(orient="index", date_format="iso")
        raise ValidationError(f"Inconsistent traded OHLC: {int(bad.sum())} rows; examples={examples}")
    out["ohlc_rounding_warning"] = traded & ~missing_ohl & ((upper_gap > 0) | (lower_gap > 0))
    out["missing_ohl_with_volume"] = missing_ohl
    # Keep zero-volume rows, but never forward-fill tradable prices.
    out["tradable"] = traded & (out.close > 0) & ~missing_ohl
    out["ticker"] = ticker
    out["market"] = market
    out["price_basis"] = basis
    out["requested_end"] = str(end)
    out["source"] = "pykrx/krx"
    out["pykrx_version"] = version("pykrx")
    # Keep adjustment reference conservative until real authenticated verification.
    out["adjustment_reference"] = "provider_at_fetch_time" if basis == "adjusted" else "not_applicable"
    out["fetched_at"] = utc_now()
    out.index.name = "date"
    return out.sort_index().reset_index()


class Store:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.root / "catalog.sqlite")
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS snapshots (
                as_of TEXT NOT NULL, ticker TEXT NOT NULL, market TEXT NOT NULL,
                name TEXT, PRIMARY KEY(as_of,ticker));
            CREATE TABLE IF NOT EXISTS series (
                ticker TEXT, market TEXT, basis TEXT, path TEXT, sha256 TEXT,
                request_start TEXT, request_end TEXT, first_date TEXT, last_date TEXT,
                rows INTEGER, updated_at TEXT, quality_json TEXT,
                PRIMARY KEY(ticker,market,basis));
            CREATE TABLE IF NOT EXISTS attempts (
                id INTEGER PRIMARY KEY, ticker TEXT, market TEXT, basis TEXT,
                start TEXT, end TEXT, status TEXT, detail TEXT, created_at TEXT);
            CREATE TABLE IF NOT EXISTS cash_events (
                event_id TEXT PRIMARY KEY, ticker TEXT NOT NULL, ex_date TEXT NOT NULL,
                record_date TEXT, pay_date TEXT NOT NULL, amount_per_share TEXT NOT NULL,
                currency TEXT NOT NULL, source TEXT NOT NULL, fetched_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS cash_coverage (
                ticker TEXT, start TEXT, end TEXT, source TEXT, verified_at TEXT,
                PRIMARY KEY(ticker,start,end,source));
        """)

    def snapshot(self, day, records):
        if {r["market"] for r in records} != {"KOSPI", "KOSDAQ", "ETF"}:
            raise ValueError("All three market lists must succeed before snapshot publication")
        if len({r["ticker"] for r in records}) != len(records):
            raise ValueError("Duplicate ticker across markets")
        with self.db:
            self.db.execute("DELETE FROM snapshots WHERE as_of=?", (day,))
            self.db.executemany("INSERT INTO snapshots VALUES(?,?,?,?)",
                [(day, r["ticker"], r["market"], r.get("name")) for r in records])

    def previous(self, ticker, market, basis):
        return self.db.execute("SELECT * FROM series WHERE ticker=? AND market=? AND basis=?", (ticker, market, basis)).fetchone()

    def attempt(self, ticker, market, basis, start, end, status, detail=""):
        with self.db:
            self.db.execute("INSERT INTO attempts VALUES(NULL,?,?,?,?,?,?,?,?)",
                (ticker, market, basis, start, end, status, detail, utc_now()))

    def save(self, frame, ticker, market, basis, start, end, quality, merge=False):
        previous = self.previous(ticker, market, basis)
        if merge and previous:
            old = pd.read_parquet(self.root / previous["path"])
            frame = pd.concat([old, frame]).drop_duplicates("date", keep="last").sort_values("date")
            start = min(start, previous["request_start"])
        # Immutable versions make crashes safe: catalog always points to a complete file.
        relative = Path("bars") / market / ticker / basis / f"{uuid4().hex}.parquet"
        target = self.root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".tmp")
        frame.to_parquet(temporary, index=False)
        os.replace(temporary, target)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO series VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (
                ticker, market, basis, relative.as_posix(), digest, start, end,
                str(frame.date.min().date()), str(frame.date.max().date()), len(frame), utc_now(), json.dumps(quality)))

    def status(self):
        return {"series": [dict(r) for r in self.db.execute("SELECT * FROM series ORDER BY market,ticker,basis")],
                "attempts": [dict(r) for r in self.db.execute("SELECT status,COUNT(*) AS count FROM attempts GROUP BY status")],
                "snapshots": [dict(r) for r in self.db.execute("SELECT as_of,market,COUNT(*) AS count FROM snapshots GROUP BY as_of,market")],
                "cash_event_count": self.db.execute("SELECT COUNT(*) FROM cash_events").fetchone()[0],
                "distribution_reinvestment_ready": False}
