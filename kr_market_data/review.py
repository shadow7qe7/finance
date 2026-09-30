"""Persistent quality review. Evidence never silently changes source prices."""
import json
from pathlib import Path

import pandas as pd

from .storage import normalize_bars, utc_now, ValidationError, with_quality_flags
from .provider import DataUnavailable
from .lifecycle import LISTINGS, annotate, expected_sessions

REASONS = ("missing_ohl_with_volume_dates", "missing_sessions", "reference_unavailable")


def setup(store):
    with store.db:
        store.db.execute("""CREATE TABLE IF NOT EXISTS review_checks (
            id INTEGER PRIMARY KEY, ticker TEXT, market TEXT, basis TEXT,
            source_sha256 TEXT, start TEXT, end TEXT, checked_at TEXT,
            outcome TEXT, detail_json TEXT)""")
        store.db.execute("""CREATE TABLE IF NOT EXISTS review_repairs (
            id INTEGER PRIMARY KEY, ticker TEXT, market TEXT, basis TEXT,
            old_sha256 TEXT, new_sha256 TEXT, repaired_at TEXT, outcome TEXT)""")


def windows(dates, days=31):
    """Bounded query windows, including neighbours to distinguish an empty response."""
    dates = sorted(set(dates))
    while dates:
        start = pd.Timestamp(dates[0]) - pd.Timedelta(days=3)
        end = start + pd.Timedelta(days=days-1)
        selected = [d for d in dates if pd.Timestamp(d) <= end]
        yield start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d"), selected
        dates = dates[len(selected):]


def build_report(store):
    setup(store)
    items = []
    checks = [dict(r) for r in store.db.execute("SELECT * FROM review_checks ORDER BY id")]
    for row in store.db.execute("SELECT * FROM series ORDER BY market,ticker,basis"):
        row = dict(row)
        q = json.loads(row["quality_json"])
        q["missing_sessions"] = expected_sessions(pd.DatetimeIndex(pd.to_datetime(q.get("missing_sessions", []))), row["ticker"]).strftime("%Y-%m-%d").tolist()
        if not any(q.get(k) for k in REASONS):
            continue
        name = store.db.execute("SELECT name FROM snapshots WHERE ticker=? AND name IS NOT NULL ORDER BY as_of DESC LIMIT 1", (row["ticker"],)).fetchone()
        frame = with_quality_flags(pd.read_parquet(store.root / row["path"]))
        problem = frame.loc[frame.missing_ohl_with_volume, ["date", "open", "high", "low", "close", "volume", "tradable"]].copy()
        problem["date"] = problem.date.dt.strftime("%Y-%m-%d")
        current_checks = [c for c in checks if c["ticker"] == row["ticker"] and c["market"] == row["market"] and c["basis"] == row["basis"] and c["source_sha256"] == row["sha256"]]
        listing = LISTINGS.get(row["ticker"])
        current_missing = [d for d in q.get("missing_sessions", []) if not listing or d >= listing["current_start"]]
        policy = "exclude_security" if current_missing or q.get("reference_unavailable") else "exclude_affected_dates"
        if listing and not current_missing and q.get("missing_sessions"):
            policy = "current_listing_only"
        states = []
        if store.db.execute("SELECT 1 FROM sqlite_master WHERE name='quality_issues'").fetchone():
            states = [dict(r) for r in store.db.execute("SELECT state,count(*) count FROM quality_issues WHERE ticker=? AND market=? AND basis=? AND state!='resolved' GROUP BY state",
                (row["ticker"], row["market"], row["basis"]))]
        items.append({"ticker": row["ticker"], "market": row["market"], "name": name[0] if name else None,
                      "basis": row["basis"], "as_of": row["request_end"], "source_sha256": row["sha256"],
                      "missing_sessions": q.get("missing_sessions", []),
                      "reference_unavailable": q.get("reference_unavailable", False),
                      "incomplete_prices": problem.to_dict("records"),
                      "policy": policy, "issue_states": states,
                      "review_status": "unresolved", "checks_for_current_version": current_checks,
                      "check_count_all_versions": sum(c["ticker"] == row["ticker"] and c["market"] == row["market"] and c["basis"] == row["basis"] for c in checks)})
    excluded = sorted({x["ticker"] for x in items if x["policy"] == "exclude_security"})
    return {"generated_at": utc_now(), "review_series": len(items), "review_securities": len({x["ticker"] for x in items}),
            "repair_history": [dict(r) for r in store.db.execute("SELECT * FROM review_repairs ORDER BY id")],
            "excluded_securities": excluded, "listing_segments": LISTINGS, "items": items}


def write_report(store, directory):
    report = build_report(store)
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "review.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = ["# 데이터 품질 검토", "", f"검토 대상: {report['review_securities']}종목 / {report['review_series']}건", "",
             "원본은 보존합니다. 재조회 결과가 달라도 확인 없이 수정주가를 혼합하지 않습니다.",
             "아래 사용 제한은 review.load_for_analysis()에서 적용하며, 원본 파일 직접 읽기에는 적용되지 않습니다.", "",
             "|종목|이름|가격 구분|기준일|불완전 가격 날짜 수|누락 거래일 수|사용 제한|재확인 횟수|",
             "|---|---|---|---|---:|---:|---|---:|"]
    for x in report["items"]:
        lines.append(f"|{x['ticker']}|{x['name'] or ''}|{x['basis']}|{x['as_of']}|{len(x['incomplete_prices'])}|{len(x['missing_sessions'])}|{x['policy']}|{x['check_count_all_versions']}|")
    lines += ["", "상세 날짜·가격·재조회 결과는 review.json에 있습니다.",
              "누락 구간은 거래정지·상장 이력을 공식 자료로 확인하기 전까지 원인 미확정입니다."]
    (directory / "review.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {k: v for k, v in report.items() if k != "items"}


def load_for_analysis(store, ticker, market, basis, segment="current"):
    """Conservative opt-in consumer: no invented prices or compressed time axis."""
    row = store.previous(ticker, market, basis)
    if not row:
        raise ValidationError("No collected series")
    q = json.loads(row["quality_json"])
    if segment not in ("current", "prior"):
        raise ValueError("Choose a single listing segment: current or prior")
    listing = LISTINGS.get(ticker)
    missing = expected_sessions(pd.DatetimeIndex(pd.to_datetime(q.get("missing_sessions", []))), ticker)
    if listing:
        if segment == "prior" and not listing["boundary_verified"]:
            raise ValidationError("Prior listing boundary requires official verification")
        missing = missing[missing >= pd.Timestamp(listing["current_start"])] if segment == "current" else missing[missing < pd.Timestamp(listing["current_start"])]
    elif segment == "prior":
        raise ValueError("No separately verified prior listing")
    if q.get("quality_version") != 2 or len(missing) or q.get("reference_unavailable"):
        raise ValidationError("Security excluded until history/reference review is resolved")
    frame = annotate(with_quality_flags(pd.read_parquet(store.root / row["path"])), ticker, market)
    if listing:
        label = "current_listing" if segment == "current" else "prior_listing"
        frame = frame.loc[frame.listing_segment == label].copy()
    bad_dates = q.get("missing_ohl_with_volume_dates", [])
    bad = frame.missing_ohl_with_volume | frame.date.dt.strftime("%Y-%m-%d").isin(bad_dates)
    frame["quality_usable"] = ~bad
    frame.loc[bad, "tradable"] = False
    for col in ["open", "high", "low", "close", "volume", "value", "change_pct", "nav", "underlying_index"]:
        if col in frame:
            frame[col] = frame[col].astype(float)
            frame.loc[bad, col] = float("nan")
    return frame


def recheck(store, provider, ticker=None, max_requests=20, repeat=False, include_long_gaps=False, targets_by_series=None):
    """Save bounded, resumable evidence; never patch different adjusted references."""
    setup(store)
    result = {"requests": 0, "failed": 0, "skipped_checks": 0, "remaining_windows": 0,
              "deferred_failed_windows": 0, "deferred_long_gap_series": 0,
              "deferred_long_gap_securities": []}
    for row in store.db.execute("SELECT * FROM series ORDER BY market,ticker,basis").fetchall():
        if ticker and row["ticker"] != ticker:
            continue
        key = (row["ticker"], row["market"], row["basis"])
        if targets_by_series is not None and key not in targets_by_series:
            continue
        q = json.loads(row["quality_json"])
        missing = expected_sessions(pd.DatetimeIndex(pd.to_datetime(q.get("missing_sessions", []))), row["ticker"]).strftime("%Y-%m-%d").tolist()
        # Large coverage gaps need listing/suspension evidence first. Hundreds
        # of empty monthly queries cannot establish why prices are absent.
        if len(missing) > 60 and not include_long_gaps:
            result["deferred_long_gap_series"] += 1
            if row["ticker"] not in result["deferred_long_gap_securities"]:
                result["deferred_long_gap_securities"].append(row["ticker"])
            print(f"review {row['ticker']} {row['basis']}: long history gap deferred ({len(missing)} sessions); official history verification required", flush=True)
            missing = []
        dates = sorted(set(missing + q.get("missing_ohl_with_volume_dates", [])))
        if targets_by_series is not None:
            dates = sorted(set(dates) & set(targets_by_series[key]))
        old = None
        for start, end, targets in windows(dates):
            start = max(start, row["request_start"])
            end = min(end, row["request_end"])
            previous = store.db.execute("""SELECT outcome FROM review_checks WHERE ticker=? AND market=? AND basis=?
                AND source_sha256=? AND start=? AND end=? ORDER BY id DESC LIMIT 1""",
                (row["ticker"], row["market"], row["basis"], row["sha256"], start, end)).fetchone()
            if not repeat and previous:
                if previous["outcome"] == "request_failed":
                    result["deferred_failed_windows"] += 1
                else:
                    result["skipped_checks"] += 1
                continue
            if result["requests"] >= max_requests:
                result["remaining_windows"] += 1
                continue
            result["requests"] += 1
            if old is None:
                old = pd.read_parquet(store.root / row["path"]).set_index("date")
            try:
                raw = provider.bars(start.replace("-", ""), end.replace("-", ""), row["ticker"], row["market"], row["basis"])
                frame = normalize_bars(raw, row["ticker"], row["market"], row["basis"], start, end)
                calendar = provider.calendar(start.replace("-", ""), end.replace("-", ""))
                if not frame.date.isin(calendar).all():
                    raise ValidationError("Recheck returned dates outside calendar")
                new = frame.set_index("date")
                observations = []
                for day in targets:
                    ts = pd.Timestamp(day)
                    if ts not in new.index:
                        state = "still_missing"
                        values = None
                    else:
                        item = new.loc[ts]
                        values = {k: float(item[k]) for k in ["open", "high", "low", "close", "volume"]}
                        if item.missing_ohl_with_volume:
                            state = "still_incomplete"
                        else:
                            state = "correction_candidate"
                    observations.append({"date": day, "state": state, "prices": values})
                outcome = "correction_candidate" if any(x["state"] == "correction_candidate" for x in observations) else "anomaly_reconfirmed"
                common = old.index.intersection(new.index)
                compatible = bool(len(common)) and old.loc[common, ["close"]].equals(new.loc[common, ["close"]])
                detail = {"observations": observations, "overlap_close_matches": compatible,
                          "applied": False, "note": "Recheck evidence only. Adjusted reference and official history require verification before repair."}
            except Exception as exc:
                outcome = "request_failed"
                result["failed"] += 1
                detail = {"error": str(exc) if isinstance(exc, (ValidationError, DataUnavailable)) else type(exc).__name__}
            with store.db:
                store.db.execute("INSERT INTO review_checks VALUES(NULL,?,?,?,?,?,?,?,?,?)",
                                 (row["ticker"], row["market"], row["basis"], row["sha256"], start, end, utc_now(), outcome, json.dumps(detail)))
            print(f"review {row['ticker']} {row['basis']} {start}..{end}: {outcome}", flush=True)
            if outcome == "request_failed":
                print(f"  reason: {detail['error']}", flush=True)
    return result


def repair_candidates(store, provider, config, ticker=None):
    """Refetch only candidate histories, atomically, never splice adjusted windows.

    A complete, revalidated series is more expensive than a patch but avoids mixing
    provider reference dates. Routine collection invokes this with a small budget.
    """
    from .collector import Collector
    setup(store)
    by_end = {}
    for row in store.db.execute("SELECT * FROM series").fetchall():
        if ticker and row["ticker"] != ticker:
            continue
        latest = {}
        for check in store.db.execute("SELECT * FROM review_checks WHERE ticker=? AND market=? AND basis=? AND source_sha256=? ORDER BY id",
                                      (row["ticker"], row["market"], row["basis"], row["sha256"])):
            latest[(check["start"], check["end"])] = check["outcome"]
        ledger_candidate = False
        if store.db.execute("SELECT 1 FROM sqlite_master WHERE name='quality_issues'").fetchone():
            ledger_candidate = bool(store.db.execute(
                "SELECT 1 FROM quality_issues WHERE ticker=? AND market=? AND basis=? AND state='candidate' AND source_sha256=? LIMIT 1",
                (row["ticker"], row["market"], row["basis"], row["sha256"])).fetchone())
        if "correction_candidate" not in latest.values() and not ledger_candidate:
            continue
        keys = by_end.setdefault(row["request_end"], set())
        keys.add((row["ticker"], row["market"], row["basis"]))
        if row["basis"] == "adjusted":
            raw = store.previous(row["ticker"], row["market"], "raw")
            if raw and raw["request_end"] > row["request_end"]:
                raise ValidationError("Raw reference is newer; update/review both bases before repair")
            keys.add((row["ticker"], row["market"], "raw"))
    result = {"selected_series": sum(len(keys) for keys in by_end.values()), "repaired_clean": 0, "still_needs_review": 0, "failed": 0}
    for end, keys in sorted(by_end.items()):
        before = {k: dict(store.previous(*k)) if store.previous(*k) else None for k in keys}
        Collector(provider, store, config).collect(end=end, force=True, series_keys=keys)
        for key in keys:
            after = store.previous(*key)
            old_sha = before[key]["sha256"] if before[key] else None
            new_sha = after["sha256"] if after else None
            # A content hash includes fetched_at, but check path as well: an unchanged
            # reference after failure must never be called a successful repair.
            if not after or (before[key] and after["path"] == before[key]["path"]):
                outcome = "failed"
            else:
                q = json.loads(after["quality_json"])
                outcome = "still_needs_review" if any(q.get(k) for k in REASONS) else "repaired_clean"
            result[outcome] += 1
            with store.db:
                store.db.execute("INSERT INTO review_repairs VALUES(NULL,?,?,?,?,?,?,?)", (*key, old_sha, new_sha, utc_now(), outcome))
    return result
