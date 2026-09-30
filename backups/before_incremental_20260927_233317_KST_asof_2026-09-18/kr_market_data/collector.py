from datetime import datetime, timedelta
import json
import re
from zoneinfo import ZoneInfo

import pandas as pd

from .storage import normalize_bars, ValidationError
from .provider import DataUnavailable

QUALITY_VERSION = 2


def latest_candidate(now=None):
    now = now or datetime.now(ZoneInfo("Asia/Seoul"))
    # Allow time for provider publication, independently of close execution assumptions.
    day = now.date() if now.hour >= 18 else now.date() - timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day.isoformat()


def compact(day):
    return pd.Timestamp(day).strftime("%Y%m%d")


class Collector:
    def __init__(self, provider, store, config):
        self.provider, self.store, self.config = provider, store, config

    def resolve_end(self, requested=None):
        limit = latest_candidate()
        requested = requested or limit
        if pd.Timestamp(requested) > pd.Timestamp(limit):
            raise ValueError("End date is not yet a completed/published session")
        begin = (pd.Timestamp(requested) - pd.Timedelta(days=21)).strftime("%Y-%m-%d")
        days = self.provider.calendar(compact(begin), compact(requested))
        days = days[(days >= pd.Timestamp(begin)) & (days <= pd.Timestamp(requested))]
        if days.empty:
            raise ValueError("Cannot verify trading calendar")
        end = days.max().strftime("%Y-%m-%d")
        if (pd.Timestamp(requested) - pd.Timestamp(end)).days > 10:
            raise ValueError("Calendar response is stale; refusing outdated current universe")
        return end

    def universe(self, end):
        records = []
        for market in self.config["markets"]:
            tickers = self.provider.tickers(compact(end), market)
            if not tickers or len(tickers) != len(set(tickers)):
                raise ValueError(f"Invalid {market} ticker list")
            for ticker in tickers:
                if not re.fullmatch(r"[0-9A-Z]{6}", ticker):
                    raise ValueError("Invalid ticker identifier")
                records.append({"ticker": ticker, "market": market})
        # Publish only after every list has succeeded; never delete historical snapshots.
        self.store.snapshot(end, records)
        return records

    def collect(self, end=None, limit=None, force=False, series_keys=None):
        end = self.resolve_end(end)
        start = self.config["start_date"]
        if pd.Timestamp(start) > pd.Timestamp(end):
            raise ValueError("Start must be before end")
        records = self.universe(end)
        calendar = self.provider.calendar(compact(start), compact(end))
        summary = {"as_of": end, "universe_count": len(records), "success": 0, "needs_review": 0, "skipped": 0, "failed": 0, "review_deferred": 0}
        for record in records[:limit]:
            ticker, market = record["ticker"], record["market"]
            if series_keys is not None and not any(k[0] == ticker and k[1] == market for k in series_keys):
                continue
            try:
                name = self.provider.name(ticker, market)
                with self.store.db:
                    self.store.db.execute("UPDATE snapshots SET name=? WHERE as_of=? AND ticker=?", (name, end, ticker))
            except Exception:
                pass  # Missing names do not invalidate price history; ticker is authoritative.
            for basis in (["raw", "adjusted"] if market != "ETF" else ["etf_provider"]):
                if series_keys is not None and (ticker, market, basis) not in series_keys:
                    continue
                prior = self.store.previous(ticker, market, basis)
                prior_quality = json.loads(prior["quality_json"]) if prior else {}
                # A saved history with dated anomalies is collected, but not clean.
                # Rechecking its quality is an explicit review operation, not a full download.
                verified = prior_quality.get("quality_version") == QUALITY_VERSION and not prior_quality.get("reference_unavailable")
                if not force and verified and prior and prior["request_start"] <= start and prior["request_end"] == end and (self.store.root / prior["path"]).exists():
                    summary["skipped"] += 1
                    if prior_quality.get("missing_sessions") or prior_quality.get("missing_ohl_with_volume_dates"):
                        summary["review_deferred"] += 1
                        print(f"{market} {ticker} {basis}: saved; review deferred to review --recheck", flush=True)
                    continue
                fetch_start = start
                merge = False
                # Never splice adjusted histories from different reference dates.
                if not force and verified and prior and basis != "adjusted" and prior["request_start"] <= start and prior["request_end"] < end and (self.store.root / prior["path"]).exists():
                    fetch_start = max(start, (pd.Timestamp(prior["last_date"]) - pd.Timedelta(days=self.config["refresh_overlap_days"])).strftime("%Y-%m-%d"))
                    merge = True
                self.store.attempt(ticker, market, basis, fetch_start, end, "running")
                try:
                    raw = self.provider.bars(compact(fetch_start), compact(end), ticker, market, basis)
                    frame = normalize_bars(raw, ticker, market, basis, fetch_start, end)
                    if merge:
                        # Validate the entire merged history so older warnings cannot vanish
                        # just because this request covers only the recent overlap.
                        old = pd.read_parquet(self.store.root / prior["path"])
                        frame = pd.concat([old, frame]).drop_duplicates("date", keep="last").sort_values("date")
                    reference_unavailable = False
                    first_expected = frame.date.min()
                    if basis == "adjusted":
                        reference = self.store.previous(ticker, market, "raw")
                        if reference and reference["request_start"] <= start and reference["request_end"] == end:
                            first_expected = min(first_expected, pd.Timestamp(reference["first_date"]))
                        else:
                            reference_unavailable = True
                    expected = calendar[(calendar >= first_expected) & (calendar <= pd.Timestamp(end))]
                    if not frame.date.isin(calendar).all():
                        invalid = frame.loc[~frame.date.isin(calendar), "date"].dt.strftime("%Y-%m-%d").tolist()
                        raise ValidationError(f"Dates outside trading calendar: {invalid[:10]}")
                    missing = expected.difference(pd.DatetimeIndex(frame.date))
                    quality = {"quality_version": QUALITY_VERSION,
                               "missing_ohl_with_volume_dates": frame.loc[frame.missing_ohl_with_volume, "date"].dt.strftime("%Y-%m-%d").tolist(),
                               "reference_unavailable": reference_unavailable,
                               "rounding_warning_dates": frame.loc[frame.ohlc_rounding_warning, "date"].dt.strftime("%Y-%m-%d").tolist(),
                               "missing_sessions": [d.strftime("%Y-%m-%d") for d in missing],
                               "pre_first_observation": "unknown_or_pre_listing",
                               "distribution_coverage": "unverified",
                               "etf_adjustment_semantics": "unverified" if market == "ETF" else "not_applicable"}
                    self.store.save(frame, ticker, market, basis, fetch_start, end, quality, merge=merge)
                    status = "needs_review" if len(missing) or reference_unavailable or quality["missing_ohl_with_volume_dates"] else "success"
                    detail = json.dumps({"missing_sessions": quality["missing_sessions"], "reference_unavailable": reference_unavailable,
                                         "missing_ohl_with_volume_dates": quality["missing_ohl_with_volume_dates"],
                                         "rounding_warning_dates": quality["rounding_warning_dates"]})
                    self.store.attempt(ticker, market, basis, fetch_start, end, status, detail)
                    summary[status] += 1
                    if status == "needs_review":
                        print(f"  needs_review: {detail}", flush=True)
                except Exception as exc:
                    detail = str(exc) if isinstance(exc, (ValidationError, DataUnavailable)) else type(exc).__name__
                    self.store.attempt(ticker, market, basis, fetch_start, end, "failed", detail)
                    summary["failed"] += 1
                    print(f"  failure {market} {ticker} {basis}: {detail}", flush=True)
                print(f"{market} {ticker} {basis}: {summary}", flush=True)
        return summary
