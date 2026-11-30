"""Daily, market-wide KRX fundamental snapshots independent of the price series."""
from datetime import date
import os
from pathlib import Path
from uuid import uuid4

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from .collector import Collector, compact, trading_days
from .investor_flows import date_arg, MARKETS
from .provider import DataUnavailable
from .storage import ValidationError, utc_now


FIELDS = {"EPS": "eps", "PER": "per", "PBR": "pbr", "BPS": "bps", "DPS": "dps", "DVD_YLD": "dividend_yield_pct"}
WON_FIELDS = {"eps", "bps", "dps"}
LEGACY_SCHEMA = pa.schema([
    ("date", pa.date32()), ("market", pa.string()), ("ticker", pa.string()), ("name", pa.string()),
    *((name, pa.int64() if name in WON_FIELDS else pa.float64()) for name in FIELDS.values()),
])
SCHEMA = LEGACY_SCHEMA.append(pa.field("market_cap", pa.int64()))
NUMBER = r"[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?"


def normalize(frame, day, market):
    required = {"ISU_SRT_CD", "ISU_ABBRV", "MKTCAP", *FIELDS}
    if frame.empty or not required.issubset(frame.columns):
        raise ValidationError("KRX 투자지표 응답이 비었거나 필수 열이 누락되었습니다.")
    tickers = frame["ISU_SRT_CD"].astype("string").str.strip()
    if not tickers.str.fullmatch("[0-9A-Z]{6}", na=False).all() or tickers.duplicated().any():
        raise ValidationError("KRX 투자지표에 잘못되거나 중복된 종목 코드가 있습니다.")
    out = pd.DataFrame({"date": date.fromisoformat(day), "market": market, "ticker": tickers,
                        "name": frame["ISU_ABBRV"].astype("string")})
    for key, name in FIELDS.items():
        raw = frame[key].astype("string").str.strip()
        raw = raw.mask(raw.isin(["", "-"]))
        if not raw.dropna().str.fullmatch(NUMBER).all():
            raise ValidationError(f"{key} 값의 형식을 확인하세요.")
        values = pd.to_numeric(raw.str.replace(",", "", regex=False), errors="raise")
        if not np.isfinite(values.dropna()).all():
            raise ValidationError(f"{key} 값이 유한한 수가 아닙니다.")
        if name in WON_FIELDS and (values.dropna() % 1 != 0).any():
            raise ValidationError(f"{key}에 원 단위 정수가 아닌 값이 있습니다.")
        out[name] = values.astype("Int64" if name in WON_FIELDS else "Float64")
    if not out[list(FIELDS.values())].fillna(0).ne(0).any().any():
        raise ValidationError("시장 전체 투자지표가 누락되었거나 0입니다.")
    caps = frame["MKTCAP"].astype("string").str.strip()
    caps = caps.mask(caps.isin(["", "-"]))
    if not caps.dropna().str.fullmatch(r"(?:\d+|\d{1,3}(?:,\d{3})+)").all():
        raise ValidationError("시가총액은 원 단위 정수여야 합니다.")
    out["market_cap"] = caps.str.replace(",", "", regex=False).astype("Int64")
    if not out["market_cap"].gt(0).any():
        raise ValidationError("시장 전체 시가총액이 비어 있거나 0입니다.")
    return pa.Table.from_pandas(out.sort_values("ticker"), schema=SCHEMA, preserve_index=False)


def partition_metadata(day, market):
    return {b"source": b"KRX/MDCSTAT03501", b"market_cap_source": b"KRX/MDCSTAT01501", b"schema_version": b"2",
            b"date": day.encode(), b"market": market.encode()}


def saved(path, metadata, *, allow_legacy=False):
    if not path.is_file():
        return False
    try:
        footer = pq.read_metadata(path)
        fields = footer.schema.to_arrow_schema()
        tags = fields.metadata or {}
        if allow_legacy and fields.equals(LEGACY_SCHEMA) and tags.get(b"schema_version") == b"1":
            return footer.num_rows > 0 and all(tags.get(k) == metadata[k] for k in (b"source", b"date", b"market"))
        return (footer.num_rows > 0 and fields.equals(SCHEMA)
                and all(tags.get(k) == v for k, v in metadata.items()))
    except (OSError, pa.ArrowInvalid):
        return False


def collect_fundamentals(provider, root, config, start="2026-01-01", end=None, markets=MARKETS,
                         limit_days=None, force=False):
    start = date_arg(start)
    if not markets or len(markets) != len(set(markets)) or not set(markets) <= set(MARKETS):
        raise ValueError("KOSPI 또는 KOSDAQ을 선택하세요.")
    if limit_days is not None and limit_days < 1:
        raise ValueError("--limit-days는 1 이상이어야 합니다.")
    end = Collector(provider, None, config).resolve_end(date_arg(end) if end else None)
    if start > end:
        raise ValueError("시작일부터 종료일까지 수집할 거래일이 없습니다.")
    days = trading_days(provider, start, end, limit_days)
    result = dict(start=start, end=end, selected_days=len(days), markets=list(markets),
                  success=0, skipped=0, failed=0, rows=0, failures=[])
    print(f"투자지표 {start} ~ {end} · {len(days)}거래일 · {', '.join(markets)}", flush=True)
    for day in days:
        for market in markets:
            path = Path(root) / "fundamentals" / market / f"{day}.parquet"
            metadata = partition_metadata(day, market)
            if not force and saved(path, metadata, allow_legacy=day != days[-1]):
                result["skipped"] += 1
                continue
            try:
                frame = provider.fundamentals(compact(day), market)
                table = normalize(frame, day, market).replace_schema_metadata(
                    {**metadata, b"fetched_at": utc_now().encode()})
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(f".{uuid4().hex}.tmp")
                try:
                    pq.write_table(table, tmp, compression="zstd")
                    os.replace(tmp, path)
                finally:
                    tmp.unlink(missing_ok=True)
            except Exception as exc:
                detail = str(exc) if isinstance(exc, (ValidationError, DataUnavailable)) else type(exc).__name__
                result["failed"] += 1
                result["failures"].append(dict(date=day, market=market, reason=detail))
                print(f"{day} {market} 수집 실패 · {detail}", flush=True)
                continue
            result["success"] += 1
            result["rows"] += table.num_rows
            print(f"{day} {market} 투자지표 {table.num_rows:,}종목 저장", flush=True)
    return result
