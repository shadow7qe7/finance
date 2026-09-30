"""Quality issues survive immutable file versions; prices remain in Parquet."""
import hashlib
import json
from datetime import datetime, timedelta, timezone

import pandas as pd

from .lifecycle import expected_sessions
from .storage import utc_now


def setup(store):
    from .review import setup as review_setup
    review_setup(store)
    with store.db:
        store.db.execute("""CREATE TABLE IF NOT EXISTS quality_issues (
            ticker TEXT, market TEXT, basis TEXT, reason TEXT, day TEXT, fingerprint TEXT,
            state TEXT, first_seen TEXT, last_seen TEXT, checks INTEGER DEFAULT 0,
            last_check_id INTEGER DEFAULT 0, retry_after TEXT, source_sha256 TEXT,
            PRIMARY KEY(ticker,market,basis,reason,day,fingerprint))""")


def sync_issues(store, row, frame=None):
    setup(store)
    key = (row["ticker"], row["market"], row["basis"])
    q = json.loads(row["quality_json"])
    missing = expected_sessions(pd.DatetimeIndex(pd.to_datetime(q.get("missing_sessions", []))), row["ticker"]).strftime("%Y-%m-%d").tolist()
    incomplete = q.get("missing_ohl_with_volume_dates", [])
    if incomplete and frame is None:
        frame = pd.read_parquet(store.root / row["path"])
    values = frame.set_index("date") if incomplete else None
    entries = []
    for reason, dates in [("missing_sessions", missing), ("missing_ohl_with_volume_dates", incomplete)]:
        for day in dates:
            price = None
            if reason == "missing_ohl_with_volume_dates":
                bar = values.loc[pd.Timestamp(day)]
                price = {k: float(bar[k]) for k in ["open", "high", "low", "close", "volume"]}
            fingerprint = hashlib.sha256(json.dumps(price, sort_keys=True).encode()).hexdigest()
            state = "pending"
            if reason == "missing_sessions" and len(missing) > 60:
                state = "deferred"
            entries.append((reason, day, fingerprint, price, state))
    if q.get("reference_unavailable"):
        entries.append(("reference_unavailable", row["request_end"], "reference", None, "deferred"))
    checks = [dict(x) for x in store.db.execute("SELECT * FROM review_checks WHERE ticker=? AND market=? AND basis=? ORDER BY id", key)]
    prior = {(x["reason"], x["day"], x["fingerprint"]): dict(x) for x in store.db.execute(
        "SELECT * FROM quality_issues WHERE ticker=? AND market=? AND basis=?", key)}
    active = set()
    result = {"new": 0, "known": 0}
    now = utc_now()
    with store.db:
        for reason, day, fingerprint, price, initial in entries:
            identity = (reason, day, fingerprint)
            active.add(identity)
            previous = prior.get(identity)
            state = previous["state"] if previous and previous["state"] != "resolved" else initial
            last_id = previous["last_check_id"] if previous else 0
            attempts = previous["checks"] if previous else 0
            retry_after = previous["retry_after"] if previous else None
            for check in checks:
                if check["id"] <= last_id or not check["start"] <= day <= check["end"]:
                    continue
                detail = json.loads(check["detail_json"])
                observation = next((x for x in detail.get("observations", []) if x["date"] == day), None)
                matches = observation and ((reason == "missing_sessions" and observation["state"] == "still_missing") or
                    (reason == "missing_ohl_with_volume_dates" and observation["state"] == "still_incomplete" and observation["prices"] == price))
                # Import older rechecks only when the actual anomaly values match.
                if check["source_sha256"] != row["sha256"] and not matches:
                    continue
                if not observation and check["outcome"] != "request_failed":
                    continue
                last_id = check["id"]
                attempts += 1
                if initial == "deferred":
                    state = "deferred"
                elif matches:
                    state = "known"
                elif observation and observation["state"] == "correction_candidate":
                    state = "candidate"
                elif observation and observation["state"] == "still_incomplete":
                    # The provider changed an anomalous value: validate a full
                    # replacement rather than repeatedly checking this window.
                    state = "candidate"
                elif observation:
                    state = "deferred"
                elif check["outcome"] == "request_failed":
                    state = "retry_wait" if attempts < 2 else "deferred"
                    retry_after = (datetime.fromisoformat(check["checked_at"]) + timedelta(days=1)).isoformat()
            if not previous or previous["state"] == "resolved":
                result["new" if state == "pending" else "known"] += 1
            else:
                result["known"] += 1
            store.db.execute("INSERT OR REPLACE INTO quality_issues VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (*key, reason, day, fingerprint, state, previous["first_seen"] if previous else now,
                 now, attempts, last_id, retry_after, row["sha256"]))
        for identity in prior.keys() - active:
            store.db.execute("UPDATE quality_issues SET state='resolved',last_seen=? WHERE ticker=? AND market=? AND basis=? AND reason=? AND day=? AND fingerprint=?",
                             (now, *key, *identity))
    return result


def sync_all(store):
    setup(store)
    for row in store.db.execute("SELECT * FROM series").fetchall():
        q = json.loads(row["quality_json"])
        if any(q.get(k) for k in ("missing_sessions", "missing_ohl_with_volume_dates", "reference_unavailable")) or store.db.execute(
                "SELECT 1 FROM quality_issues WHERE ticker=? AND market=? AND basis=? AND state!='resolved' LIMIT 1",
                (row["ticker"], row["market"], row["basis"])).fetchone():
            sync_issues(store, row)
    return {r["state"]: r["n"] for r in store.db.execute("SELECT state,COUNT(*) n FROM quality_issues GROUP BY state")}


def auto_review(store, provider, config):
    from .review import recheck, repair_candidates
    before = sync_all(store)
    now = utc_now()
    targets = {}
    for row in store.db.execute("SELECT * FROM quality_issues WHERE state='pending' OR (state='retry_wait' AND retry_after<=?)", (now,)):
        if row["reason"] == "reference_unavailable":
            continue
        targets.setdefault((row["ticker"], row["market"], row["basis"]), []).append(row["day"])
    budget = config.get("auto_review_max_requests", 20)
    result = {"before": before, "requests": 0, "failed": 0}
    if targets and budget > 0:
        result.update(recheck(store, provider, max_requests=budget, repeat=True, targets_by_series=targets))
    sync_all(store)
    # Rechecked corrections use full validation of just the affected histories;
    # this never patches adjusted rows from a different reference date.
    candidate_tickers = [r[0] for r in store.db.execute("SELECT DISTINCT ticker FROM quality_issues WHERE state='candidate' ORDER BY ticker")]
    result["repairs"] = []
    for ticker in candidate_tickers:
        if len(result["repairs"]) >= config.get("auto_repair_max_securities", 2):
            break
        # Bound repeated full-download failures too. Manual --repair-candidates
        # remains available; the daily update must not loop forever.
        retry = store.db.execute("SELECT repaired_at FROM review_repairs WHERE ticker=? ORDER BY id DESC LIMIT 1", (ticker,)).fetchone()
        if retry and datetime.fromisoformat(retry[0]) + timedelta(days=7) > datetime.now(timezone.utc):
            continue
        result["repairs"].append(repair_candidates(store, provider, config, ticker))
    result["issues"] = sync_all(store)
    return result
