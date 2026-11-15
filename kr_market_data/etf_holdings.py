"""KRX ETF Portfolio Deposit File snapshots for the local viewer."""
from decimal import Decimal, InvalidOperation
from datetime import date as calendar_date
import json
from pathlib import Path
import re
import sqlite3

import pandas as pd

from .collector import Collector, compact
from .investor_flows import date_arg
from .storage import ValidationError
from .etf_holdings_storage import HoldingsStore, open_catalog, snapshot_items

SOURCE = "KRX Portfolio Deposit File (PDF)"
FIELDS = {"COMPST_ISU_CU1_SHRS": "quantity", "VALU_AMT": "amount",
          "COMPST_AMT": "market_value", "COMPST_RTO": "weight"}


def ticker_arg(ticker):
    if not re.fullmatch(r"[0-9A-Z]{6}", str(ticker)):
        raise ValueError("ETF 종목 코드는 영문 대문자·숫자 6자리여야 합니다.")
    return str(ticker)


def numeric(value):
    if value is None or pd.isna(value):
        return None
    text = str(value).strip().replace(",", "")
    if text in ("", "-", "--"):
        return None
    try:
        number = Decimal(text)
    except InvalidOperation:
        raise ValidationError("ETF 구성종목 숫자 형식이 올바르지 않습니다.") from None
    if not number.is_finite():
        raise ValidationError("ETF 구성종목에 유한하지 않은 숫자가 있습니다.")
    return format(number, "f")


def normalize_holdings(frame):
    required = {"COMPST_ISU_CD", "COMPST_ISU_NM", *FIELDS}
    if frame.empty or not required.issubset(frame.columns):
        raise ValidationError("ETF 구성종목 응답이 비어 있거나 필수 열이 없습니다.")
    items = []
    for row in frame.to_dict("records"):
        code = "" if pd.isna(row["COMPST_ISU_CD"]) else str(row["COMPST_ISU_CD"]).strip()
        name = "" if pd.isna(row["COMPST_ISU_NM"]) else str(row["COMPST_ISU_NM"]).strip()
        if not name or len(name) > 500 or len(code) > 100:
            raise ValidationError("ETF 구성종목 식별 정보가 올바르지 않습니다.")
        items.append({"code": code, "name": name, **{field: numeric(row[column]) for column, field in FIELDS.items()}})
    return items


def collect_holdings(provider, store, config, start="2026-01-01", end=None, tickers=None, limit=None, force=False, limit_days=None):
    store.flush()
    start = date_arg(start)
    end = Collector(provider, None, config).resolve_end(date_arg(end) if end else None)
    if start > end:
        raise ValueError("시작일이 마지막 거래일보다 늦습니다.")
    days = provider.calendar(compact(start), compact(end))
    days = sorted(set(day.strftime("%Y-%m-%d") for day in days if start <= day.strftime("%Y-%m-%d") <= end))
    if not days:
        raise ValidationError("수집할 거래일을 확인하지 못했습니다.")
    if limit_days is not None:
        days = days[:limit_days]
    requested = set(tickers) if tickers else None
    result = {"start": start, "end": end, "selected_days": len(days), "success": 0, "skipped": 0, "failed": 0, "rows": 0}
    for day in days:
        universe = provider.tickers(compact(day), "ETF")
        if not universe or len(universe) != len(set(universe)):
            raise ValidationError("ETF 목록을 확인하지 못했습니다.")
        selected = sorted(ticker_arg(ticker) for ticker in universe if requested is None or ticker in requested)
        if limit is not None:
            selected = selected[:limit]
        for ticker in selected:
            if not force and store.has(ticker, day):
                result["skipped"] += 1
                continue
            try:
                items = normalize_holdings(provider.etf_holdings(compact(day), ticker))
                store.save(ticker, day, items)
                result["success"] += 1
                result["rows"] += len(items)
                print(f"{day} {ticker}: 구성 {len(items)}개 저장", flush=True)
            except Exception as error:
                # Upstream error messages may contain login or session information.
                store.failed(ticker, day)
                result["failed"] += 1
                print(f"{day} {ticker}: 수집 실패 ({type(error).__name__})", flush=True)
        store.flush()
    if not (result["success"] + result["skipped"] + result["failed"]):
        raise ValueError("요청한 기간의 ETF 목록에 해당 종목이 없습니다.")
    return result


def holding_key(item):
    code = item["code"]
    identity = code[3:9] if re.fullmatch(r"KR7[0-9A-Z]{8}[0-9]", code) else code
    return ("code", identity) if identity else ("name", item["name"])


def group_holdings(items):
    grouped = {}
    for item in items:
        key = holding_key(item)
        if key not in grouped:
            grouped[key] = dict(item)
        else:
            for field in FIELDS.values():
                a, b = grouped[key][field], item[field]
                grouped[key][field] = None if a is None or b is None else str(Decimal(a) + Decimal(b))
    return grouped


def compare_holdings(before, after):
    left, right = group_holdings(before), group_holdings(after)
    items = []
    for key in dict.fromkeys([*left, *right]):
        a, b = left.get(key), right.get(key)
        row = {"code": (b or a)["code"], "name": (b or a)["name"], "key": list(key),
               "change": "added" if a is None else "removed" if b is None else "held"}
        for field in ("weight", "quantity"):
            x, y = a[field] if a else "0", b[field] if b else "0"
            row.update({"before_" + field: x, "after_" + field: y,
                        "delta_" + field: None if x is None or y is None else str(Decimal(y) - Decimal(x))})
        items.append(row)
    return items


def change_kind(row):
    if row["change"] != "held":
        return row["change"]
    weight = row["delta_weight"]
    if weight is not None and Decimal(weight) != 0:
        return "increased" if Decimal(weight) > 0 else "decreased"
    if weight is None or row["delta_quantity"] is None:
        return "unknown"
    return "quantity" if Decimal(row["delta_quantity"]) != 0 else "unchanged"


def history_dates(root, db, start, end):
    """Observed trading dates only; weekends/holidays are never invented as missing."""
    days = {row[0] for row in db.execute("SELECT DISTINCT as_of FROM attempts WHERE as_of BETWEEN ? AND ?", (start, end))}
    days.update(row[0] for row in db.execute("SELECT DISTINCT as_of FROM snapshots WHERE as_of BETWEEN ? AND ?", (start, end)))
    flow_path = Path(root).resolve() / "investor_flows.sqlite"
    if flow_path.exists():
        flows = sqlite3.connect(flow_path.as_uri() + "?mode=ro", uri=True, timeout=30)
        try:
            days.update(row[0] for row in flows.execute("SELECT DISTINCT date FROM partitions WHERE date BETWEEN ? AND ?", (start, end)))
        finally:
            flows.close()
    return sorted(days | {start, end})


def query_holdings_history(root, ticker, start, end, *, component=None, filter="all", offset=0, limit=50):
    ticker = ticker_arg(ticker)
    if not start or not end:
        raise ValueError("조회할 시작일과 종료일을 입력하세요.")
    start, end = date_arg(start), date_arg(end)
    if start > end or (calendar_date.fromisoformat(end) - calendar_date.fromisoformat(start)).days > 366:
        raise ValueError("변동 이력·종목 추이는 시작일부터 최대 366일 범위로 조회하세요.")
    if filter not in ("all", "added", "removed", "increased", "decreased"):
        raise ValueError("올바른 변동 필터를 선택하세요.")
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("변동 이력 페이지 범위가 올바르지 않습니다.")
    key = None
    if component is not None:
        try:
            value = json.loads(component)
        except (ValueError, TypeError):
            raise ValueError("구성종목 식별자가 올바르지 않습니다.") from None
        if (not isinstance(value, list) or len(value) != 2 or value[0] not in ("code", "name")
                or not isinstance(value[1], str) or not 1 <= len(value[1]) <= 500):
            raise ValueError("구성종목 식별자가 올바르지 않습니다.")
        key = tuple(value)
    result = {"ticker": ticker, "start": start, "end": end, "available_dates": [], "missing_dates": [],
              "failed_dates": [], "basis": "저장된 거래일·수집 기록 기준", "series": [],
              "history": {"items": [], "total": 0, "offset": offset, "limit": limit, "filter": filter,
                          "summary": {kind: 0 for kind in ("added", "removed", "increased", "decreased", "quantity", "unknown")},
                          "compared_intervals": 0}}
    db = open_catalog(root)
    if db is None:
        result["missing_dates"] = sorted({start, end})
        return result
    try:
        rows = {row["as_of"]: row for row in db.execute("SELECT * FROM snapshots WHERE ticker=? AND as_of BETWEEN ? AND ? ORDER BY as_of", (ticker, start, end))}
        result["available_dates"] = list(rows)
        result["failed_dates"] = [row[0] for row in db.execute("SELECT as_of FROM attempts WHERE ticker=? AND as_of BETWEEN ? AND ? AND status='failed' ORDER BY as_of", (ticker, start, end))]
        days = history_dates(root, db, start, end)
        previous, previous_day = None, None
        events, total_events = [], 0
        for day in days:
            items = snapshot_items(root, db, rows[day]) if day in rows else None
            if not items:
                result["missing_dates"].append(day)
                if key is not None:
                    result["series"].append({"date": day, "available": False, "present": None, "weight": None, "quantity": None})
                previous = previous_day = None
                continue
            if key is not None:
                item = group_holdings(items).get(key)
                result["series"].append({"date": day, "available": True, "present": item is not None,
                                         "weight": item["weight"] if item else None, "quantity": item["quantity"] if item else None})
            elif previous is not None:
                result["history"]["compared_intervals"] += 1
                daily_events = []
                for row in compare_holdings(previous, items):
                    kind = change_kind(row)
                    if kind == "unchanged":
                        continue
                    result["history"]["summary"][kind] += 1
                    if filter == "all" or kind == filter:
                        daily_events.append({**row, "kind": kind, "date": day, "previous_date": previous_day})
                total_events += len(daily_events)
                daily_events.sort(key=lambda row: abs(Decimal(row["delta_weight"] or "0")), reverse=True)
                # Dates arrive in ascending order: retain only the requested leading pages.
                events = (daily_events + events)[:offset + limit]
            previous, previous_day = items, day
        result["history"].update(total=total_events, items=events[offset:offset + limit])
        return result
    finally:
        db.close()


def query_holdings(root, ticker, date=None, start=None, end=None):
    ticker = ticker_arg(ticker)
    date = date_arg(date) if date else None
    start, end = date_arg(start) if start else None, date_arg(end) if end else None
    if bool(start) != bool(end) or (start and start > end) or (date and start):
        raise ValueError("날짜 보기 또는 올바른 시작일·종료일을 지정하세요.")
    result = {"ticker": ticker, "source": SOURCE, "as_of": None, "fetched_at": None,
              "items": [], "latest_attempt": None, "available_dates": [], "failed_dates": [], "requested_date": date,
              "comparison": {"start": start, "end": end, "available": False, "items": []} if start else None}
    db = open_catalog(root)
    if db is None:
        return result
    try:
        result["available_dates"] = [r[0] for r in db.execute("SELECT as_of FROM snapshots WHERE ticker=? ORDER BY as_of", (ticker,))]
        result["failed_dates"] = [r[0] for r in db.execute("SELECT as_of FROM attempts WHERE ticker=? AND status='failed' ORDER BY as_of", (ticker,))]
        if start:
            before = db.execute("SELECT * FROM snapshots WHERE ticker=? AND as_of=?", (ticker, start)).fetchone()
            after = db.execute("SELECT * FROM snapshots WHERE ticker=? AND as_of=?", (ticker, end)).fetchone()
            if before and after:
                result["comparison"].update(available=True, items=compare_holdings(snapshot_items(root, db, before), snapshot_items(root, db, after)))
            row = after
        elif date:
            row = db.execute("SELECT * FROM snapshots WHERE ticker=? AND as_of=?", (ticker, date)).fetchone()
        else:
            row = db.execute("SELECT * FROM snapshots WHERE ticker=? ORDER BY as_of DESC LIMIT 1", (ticker,)).fetchone()
        attempt = db.execute("SELECT as_of, attempted_at, status FROM attempts WHERE ticker=? ORDER BY as_of DESC LIMIT 1", (ticker,)).fetchone()
        if row:
            result.update(as_of=row["as_of"], fetched_at=row["fetched_at"], items=snapshot_items(root, db, row))
        if attempt:
            result["latest_attempt"] = dict(attempt)
        return result
    finally:
        db.close()
