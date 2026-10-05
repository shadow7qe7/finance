"""Daily KRX stock flows; immutable Parquet files with an atomic catalog pointer."""
from datetime import datetime
import hashlib
from importlib.metadata import version
import os
from pathlib import Path
import re
import sqlite3
from uuid import uuid4

import pandas as pd

from .collector import Collector, compact
from .provider import DataUnavailable
from .storage import ValidationError, utc_now

DEFAULT_START = "2026-01-01"
MARKETS = ("KOSPI", "KOSDAQ")
# Stable KRX codes; aggregate rows must not be summed with their components.
INVESTORS = {
    "1000": "금융투자", "2000": "보험", "3000": "투신", "3100": "사모",
    "4000": "은행", "5000": "기타금융", "6000": "연기금", "7050": "기관합계",
    "7100": "기타법인", "8000": "개인", "9000": "외국인", "9001": "기타외국인",
    "9999": "전체",
}
INSTITUTIONS = ("1000", "2000", "3000", "3100", "4000", "5000", "6000")
LEAVES = (*INSTITUTIONS, "7100", "8000", "9000", "9001")
LABELS = {**INVESTORS, "foreign_total": "외국인합계"}
FIELDS = {
    "매수거래량": "buy_volume", "매도거래량": "sell_volume", "순매수거래량": "net_volume",
    "매수거래대금": "buy_value", "매도거래대금": "sell_value", "순매수거래대금": "net_value",
}
METRICS = list(FIELDS.values())
SCHEMA_VERSION = 2


def date_arg(value):
    """Accept only a calendar date, not timestamps or relative expressions."""
    if not re.fullmatch(r"(?:\d{8}|\d{4}-\d{2}-\d{2})", str(value)):
        raise ValueError("Date must be YYYYMMDD or YYYY-MM-DD")
    return datetime.strptime(str(value).replace("-", ""), "%Y%m%d").date().isoformat()


def canonical_investor_label(value):
    label = re.sub(r"\s+", "", str(value))
    return {"연기금등": "연기금", "사모펀드": "사모", "합계": "전체",
            "전체합계": "전체"}.get(label, label)


def records_from_reconciled_totals(responses, ticker):
    """Missing nonnegative gross buys/sells are zero iff known leaves exhaust totals."""
    if ticker not in responses["9999"].index:
        return None
    records = {code: ({field: int(frame.at[ticker, field]) for field in FIELDS}
                      if ticker in frame.index else {field: 0 for field in FIELDS})
               for code, frame in responses.items()}
    total = records["9999"]
    # Check buys AND sells, in won AND shares, not just potentially cancelling nets.
    if any(sum(records[c][field] for c in LEAVES) != total[field] for field in FIELDS):
        return None
    institution = {field: sum(records[c][field] for c in INSTITUTIONS) for field in FIELDS}
    if ticker in responses["7050"].index and records["7050"] != institution:
        return None
    records["7050"] = institution
    return records


def complete_missing_responses(provider, responses, day, market, expected_tickers):
    """Fill omissions only from independent zero-activity evidence or ticker detail."""
    expected = set(expected_tickers)
    missing = set()
    for code, frame in responses.items():
        # A completely empty/malformed response is not evidence of zero trading.
        if (frame.empty or frame.index.has_duplicates or frame.columns.has_duplicates
                or not set(FIELDS).union({"종목명"}).issubset(frame.columns)
                or not set(frame.index).issubset(expected)):
            raise ValidationError(f"Invalid investor response before completeness check: investor={code}")
        for field in FIELDS:
            column = frame[field]
            if (column.isna().any() or not pd.api.types.is_integer_dtype(column.dtype)
                    or pd.api.types.is_bool_dtype(column.dtype)
                    or (not field.startswith("순") and (column < 0).any())):
                raise ValidationError(f"Invalid ranking numbers: investor={code}, field={field}")
        missing |= expected - set(frame.index)
    if not missing:
        return responses
    counts = ", ".join(f"{INVESTORS[c]}={len(expected - set(f.index))}" for c, f in responses.items())
    print(f"{day} {market}: omitted rows per investor: {counts}", flush=True)
    print(f"{day} {market}: checking {len(missing)} omitted stocks against daily activity", flush=True)
    activity = provider.investor_daily_activity(compact(day), market)
    if (activity.empty or activity.index.has_duplicates or activity.columns.has_duplicates
            or not {"거래량", "거래대금"}.issubset(activity.columns)):
        raise ValidationError("Invalid daily activity reference")
    # A partial activity reference may still be used for the rows it actually contains.
    for field in ("거래량", "거래대금"):
        column = activity[field]
        if (column.isna().any() or not pd.api.types.is_integer_dtype(column.dtype)
                or pd.api.types.is_bool_dtype(column.dtype) or (column < 0).any()):
            raise ValidationError("Invalid daily activity reference numbers")
    output = {code: f.copy() for code, f in responses.items()}
    additions = {code: [] for code in responses}
    for frame in output.values():
        frame["observation"] = "reported"
    zeros = details = reconciled = 0
    for ticker in sorted(missing):
        names = [f.at[ticker, "종목명"] for f in responses.values() if ticker in f.index]
        name = names[0] if names else ticker
        confirmed_zero = (ticker in activity.index and activity.at[ticker, "거래량"] == 0
                          and activity.at[ticker, "거래대금"] == 0)
        balanced = records_from_reconciled_totals(responses, ticker)
        if confirmed_zero:
            # Contradictory ranking data must not be masked by the zero reference.
            for frame in responses.values():
                if ticker in frame.index and (frame.loc[ticker, list(FIELDS)] != 0).any():
                    raise ValidationError(f"Zero activity contradicts investor response: ticker={ticker}")
            records = {code: {field: 0 for field in FIELDS} for code in INVESTORS}
            observation = "confirmed_zero_daily_ohlcv"
            zeros += 1
        elif balanced is not None:
            records = balanced
            observation = "reconciled_from_totals"
            reconciled += 1
        else:
            raw = provider.investor_flows_for_ticker(compact(day), ticker)
            records = {code: {} for code in INVESTORS}
            for unit in ("value", "volume"):
                table = raw[unit].rename(index=canonical_investor_label,
                                         columns=lambda value: re.sub(r"\s+", "", str(value)))
                labels = {INVESTORS[c] for c in (*LEAVES, "9999")}
                if (table.empty or table.index.has_duplicates or table.columns.has_duplicates
                        or not labels.issubset(table.index) or not {"매수", "매도", "순매수"}.issubset(table.columns)):
                    received = [str(v)[:40] for v in raw[unit].index[:30]]
                    columns = [str(v)[:40] for v in raw[unit].columns[:20]]
                    raise ValidationError(f"Incomplete ticker investor detail: ticker={ticker}, unit={unit}, "
                                          f"missing={sorted(labels - set(table.index))}, "
                                          f"received={received}, columns={columns}, "
                                          f"duplicate_labels={table.index.has_duplicates}")
                for field in ("매수", "매도", "순매수"):
                    col = table[field]
                    if (col.isna().any() or not pd.api.types.is_integer_dtype(col.dtype)
                            or pd.api.types.is_bool_dtype(col.dtype)):
                        raise ValidationError(f"Invalid ticker investor detail numbers: ticker={ticker}")
                for code, label in INVESTORS.items():
                    for side in ("매수", "매도", "순매수"):
                        value = (int(table.at[label, side]) if label in table.index else
                                 sum(int(table.at[INVESTORS[c], side]) for c in INSTITUTIONS))
                        records[code][side + ("거래대금" if unit == "value" else "거래량")] = value
            # Compare shared rows as well; mismatched scopes or stale replies fail closed.
            for code, frame in responses.items():
                if ticker in frame.index and any(frame.at[ticker, f] != v for f, v in records[code].items()):
                    raise ValidationError(f"Ticker detail contradicts ranking: ticker={ticker}, investor={code}")
            observation = "ticker_detail"
            details += 1
            if details % 10 == 0:
                print(f"{day} {market}: checked {details} stocks through ticker detail", flush=True)
        for code in INVESTORS:
            if ticker not in responses[code].index:
                additions[code].append({"ticker": ticker, "종목명": name,
                                        **records[code], "observation": observation})
    for code, rows in additions.items():
        if rows:
            output[code] = pd.concat([output[code], pd.DataFrame(rows).set_index("ticker")])
    print(f"{day} {market}: completed missing stocks; confirmed zero={zeros}, reconciled={reconciled}, ticker detail={details}", flush=True)
    return output


def normalize_partition(responses, day, market, expected_tickers):
    """Reject partial/invalid data rather than interpreting missing rows as zero."""
    day = date_arg(day)
    expected = set(expected_tickers)
    if (not expected or len(expected) != len(expected_tickers)
            or any(not isinstance(t, str) or not re.fullmatch(r"[0-9A-Z]{6}", t) for t in expected)):
        raise ValidationError("Invalid daily stock universe")
    if set(responses) != set(INVESTORS):
        raise ValidationError("Missing investor responses")
    frames = {}
    for code, source in responses.items():
        if source.empty or source.columns.has_duplicates or source.index.has_duplicates:
            raise ValidationError(f"Empty or duplicate rows/columns: investor={code}")
        if not set(FIELDS).union({"종목명"}).issubset(source.columns):
            raise ValidationError(f"Missing flow columns: investor={code}")
        if set(source.index) != expected:
            raise ValidationError(f"Daily universe mismatch: investor={code}, missing={len(expected - set(source.index))}, extra={len(set(source.index) - expected)}")
        source = source.copy()
        if "observation" not in source:
            source["observation"] = "reported"
        frame = source.rename(columns={**FIELDS, "종목명": "name"})[["name", *METRICS, "observation"]].sort_index().copy()
        if frame.name.isna().any() or not frame.name.map(lambda x: isinstance(x, str) and bool(x.strip())).all():
            raise ValidationError("Invalid stock names")
        for field in METRICS:
            # Do not pass through float64: won values must retain exact integers.
            values = frame[field]
            if (values.isna().any() or not pd.api.types.is_integer_dtype(values.dtype)
                    or pd.api.types.is_bool_dtype(values.dtype)):
                raise ValidationError(f"Flow must be a non-null integer: {field}")
            if any(int(v) < -(2**63) or int(v) >= 2**63 for v in values):
                raise ValidationError(f"Flow exceeds int64: {field}")
            frame[field] = values.astype("int64")
        for unit in ("volume", "value"):
            buy, sell, net = (frame[f"{side}_{unit}"].astype(object) for side in ("buy", "sell", "net"))
            if (buy < 0).any() or (sell < 0).any() or not (buy - sell).equals(net):
                raise ValidationError(f"Invalid buy/sell/net identity: investor={code}, unit={unit}")
        frames[code] = frame
    reference = frames["9999"]
    if any(not f.name.equals(reference.name) for f in frames.values()):
        raise ValidationError("Stock names differ between investor responses")

    def summed(codes):
        result = frames[codes[0]][METRICS].astype(object).copy()
        for code in codes[1:]:
            result += frames[code][METRICS].astype(object)
        return result

    for codes, aggregate in ((INSTITUTIONS, "7050"), (LEAVES, "9999")):
        if not summed(codes).equals(frames[aggregate][METRICS].astype(object)):
            raise ValidationError(f"Investor totals do not reconcile: aggregate={aggregate}")
    if (reference[["net_volume", "net_value"]] != 0).any().any():
        raise ValidationError("Total market net buying must equal zero")
    foreign = frames["9000"].copy()
    foreign[METRICS] = summed(("9000", "9001")).astype("int64")
    foreign["observation"] = "derived_from_foreign_components"
    frames["foreign_total"] = foreign
    stamp = utc_now()
    output = []
    for code, frame in frames.items():
        frame.index.name = "ticker"
        frame = frame.reset_index()
        frame["date"], frame["market"] = day, market
        frame["investor"], frame["investor_name"] = code, LABELS[code]
        frame["is_aggregate"] = code in ("7050", "9999", "foreign_total")
        frame["is_derived"] = (code == "foreign_total") | frame.observation.isin(
            ["confirmed_zero_daily_ohlcv", "reconciled_from_totals"])
        frame["source"] = "pykrx/krx"
        frame["pykrx_version"] = version("pykrx")
        frame["schema_version"] = SCHEMA_VERSION
        frame["fetched_at"] = stamp
        output.append(frame)
    return pd.concat(output, ignore_index=True).sort_values(["ticker", "investor"])


class FlowStore:
    """Separate from the price catalog so existing price histories stay independent."""
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.root / "investor_flows.sqlite")
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS partitions (
                date TEXT NOT NULL, market TEXT NOT NULL, path TEXT NOT NULL,
                sha256 TEXT NOT NULL, rows INTEGER NOT NULL, tickers INTEGER NOT NULL,
                schema_version INTEGER NOT NULL, updated_at TEXT NOT NULL,
                PRIMARY KEY(date,market));
            CREATE TABLE IF NOT EXISTS attempts (
                id INTEGER PRIMARY KEY, date TEXT, market TEXT, status TEXT,
                detail TEXT, created_at TEXT);
        """)

    def previous(self, day, market):
        return self.db.execute("SELECT * FROM partitions WHERE date=? AND market=?", (day, market)).fetchone()

    def attempt(self, day, market, status, detail=""):
        with self.db:
            self.db.execute("INSERT INTO attempts VALUES(NULL,?,?,?,?,?)", (day, market, status, detail, utc_now()))

    def save(self, frame, day, market):
        relative = Path("investor_flows") / market / day / f"{uuid4().hex}.parquet"
        target = self.root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".tmp")
        frame.to_parquet(temporary, index=False)
        os.replace(temporary, target)
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO partitions VALUES(?,?,?,?,?,?,?,?)",
                            (day, market, relative.as_posix(), digest, len(frame), frame.ticker.nunique(), SCHEMA_VERSION, utc_now()))


class FlowCollector:
    def __init__(self, provider, store, config):
        self.provider, self.store, self.config = provider, store, config

    def collect(self, start=DEFAULT_START, end=None, markets=MARKETS, force=False, limit_days=None):
        start = date_arg(start)
        end = Collector(self.provider, None, self.config).resolve_end(date_arg(end) if end else None)
        if start > end:
            raise ValueError("Start must not be after the latest requested trading date")
        if not markets or len(set(markets)) != len(markets) or not set(markets).issubset(MARKETS):
            raise ValueError("Select KOSPI and/or KOSDAQ once each")
        if limit_days is not None and limit_days < 1:
            raise ValueError("limit_days must be positive")
        overlap = self.config.get("investor_refresh_overlap_days", 10)
        if type(overlap) is not int or overlap < 1:
            raise ValueError("investor_refresh_overlap_days must be a positive integer")
        calendar = pd.DatetimeIndex(self.provider.calendar(compact(start), compact(end)))
        if (calendar.empty or calendar.has_duplicates or calendar.isna().any()
                or calendar.tz is not None or not calendar.equals(calendar.normalize())
                or (calendar < pd.Timestamp(start)).any() or (calendar > pd.Timestamp(end)).any()
                or calendar.max() != pd.Timestamp(end)):
            raise ValidationError("Invalid or incomplete trading calendar")
        days = calendar.sort_values().strftime("%Y-%m-%d").tolist()[:limit_days]
        refresh_from = (pd.Timestamp(end) - pd.Timedelta(days=overlap - 1)).strftime("%Y-%m-%d")
        summary = {"start": start, "end": end, "selected_days": len(days), "markets": list(markets),
                   "success": 0, "skipped": 0, "failed": 0, "rows": 0}
        print(f"Investor flows: {start} .. {end}; {len(days)} days x {len(markets)} markets", flush=True)
        for day in days:
            for market in markets:
                prior = self.store.previous(day, market)
                if (not force and day < refresh_from and prior and prior["schema_version"] == SCHEMA_VERSION
                        and (self.store.root / prior["path"]).is_file()):
                    summary["skipped"] += 1
                    continue
                self.store.attempt(day, market, "running")
                try:
                    expected = self.provider.tickers(compact(day), market)
                    responses = {code: self.provider.investor_flows(compact(day), market, label)
                                 for code, label in INVESTORS.items()}
                    responses = complete_missing_responses(self.provider, responses, day, market, expected)
                    frame = normalize_partition(responses, day, market, expected)
                    self.store.save(frame, day, market)
                    self.store.attempt(day, market, "success")
                    summary["success"] += 1
                    summary["rows"] += len(frame)
                    print(f"{day} {market}: saved {frame.ticker.nunique()} stocks, {len(frame)} rows", flush=True)
                except Exception as exc:
                    detail = str(exc) if isinstance(exc, (ValidationError, DataUnavailable)) else type(exc).__name__
                    self.store.attempt(day, market, "failed", detail)
                    summary["failed"] += 1
                    print(f"{day} {market}: failed; {detail}", flush=True)
        return summary


def read_connection(root):
    path = Path(root).resolve() / "investor_flows.sqlite"
    if not path.is_file():
        raise LookupError("투자자별 매매 데이터가 아직 수집되지 않았습니다.")
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def flow_status(root):
    with_db = read_connection(root)
    try:
        return {"markets": [dict(r) for r in with_db.execute(
            "SELECT market,MIN(date) first_date,MAX(date) last_date,COUNT(*) days,SUM(rows) rows FROM partitions GROUP BY market")],
            "latest_attempts": [dict(r) for r in with_db.execute(
                "SELECT a.date,a.market,a.status,a.detail,a.created_at FROM attempts a JOIN "
                "(SELECT MAX(id) id FROM attempts GROUP BY date,market) b ON a.id=b.id ORDER BY a.date,a.market")]}
    finally:
        with_db.close()


def query_flows(root, ticker, market="KOSPI", start=DEFAULT_START, end=None, investor=None, sessions=None):
    """Website-ready read-only result. Money/volume are strings for exact JS integers."""
    if not re.fullmatch(r"[0-9A-Z]{6}", ticker) or market not in MARKETS:
        raise ValueError("Valid ticker and KOSPI/KOSDAQ market required")
    start, end = date_arg(start), date_arg(end) if end else "9999-12-31"
    if start > end or (investor is not None and investor not in LABELS):
        raise ValueError("Invalid date range or investor code")
    if sessions is not None and (type(sessions) is not int or sessions not in (5, 10, 15, 20)):
        raise ValueError("sessions must be 5, 10, 15 or 20")
    db = read_connection(root)
    try:
        if sessions is None:
            partitions = db.execute("SELECT * FROM partitions WHERE market=? AND date BETWEEN ? AND ? ORDER BY date",
                                    (market, start, end)).fetchall()
        else:
            partitions = list(reversed(db.execute(
                "SELECT * FROM partitions WHERE market=? AND date BETWEEN ? AND ? ORDER BY date DESC LIMIT ?",
                (market, start, end, sessions)).fetchall()))
        attempts = [dict(r) for r in db.execute(
            "SELECT a.date,a.status,a.detail FROM attempts a JOIN (SELECT MAX(id) id FROM attempts "
            "WHERE market=? AND date BETWEEN ? AND ? GROUP BY date) b ON a.id=b.id WHERE a.status!='success' ORDER BY a.date",
            (market, start, end))]
    finally:
        db.close()
    paths = []
    root = Path(root).resolve()
    for row in partitions:
        path = (root / row["path"]).resolve()
        if not path.is_relative_to(root):
            raise ValueError("Invalid data path")
        paths.append(str(path))
    items = []
    if paths:
        import duckdb
        with duckdb.connect() as query:
            result = query.execute("SELECT * "
                                   "FROM read_parquet(?, hive_partitioning=false, union_by_name=true) WHERE ticker=? "
                                   "AND (? IS NULL OR investor=?) ORDER BY date,investor",
                                   [paths, ticker, investor, investor])
            fields = [column[0] for column in result.description]
            items = [dict(zip(fields, row)) for row in result.fetchall()]
        for item in items:
            item["observation"] = item.get("observation") or "reported"
            for field in METRICS:
                item[field] = str(item[field])
    return {"schema_version": SCHEMA_VERSION, "ticker": ticker, "market": market,
            "start": start, "end": None if end == "9999-12-31" else end,
            "as_of": partitions[-1]["date"] if partitions else None,
            "stored_dates": [r["date"] for r in partitions], "unresolved_attempts": attempts,
            "units": {"value": "KRW", "volume": "shares", "encoding": "integer_string"},
            "source": "pykrx/krx", "investors": LABELS,
            "coverage_note": "Only stored dates; missing rows are unknown, not zero. Aggregates overlap component rows.",
            "items": items}
