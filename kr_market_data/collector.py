from datetime import datetime, timedelta
import json
import re
from time import monotonic
from zoneinfo import ZoneInfo

import pandas as pd

from .storage import normalize_bars, ValidationError, with_quality_flags
from .provider import DataUnavailable
from .lifecycle import LISTINGS, annotate, expected_sessions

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


def trading_days(provider, start, end, limit=None):
    """Read an inclusive calendar ending on a previously resolved trading day."""
    days = pd.DatetimeIndex(provider.calendar(compact(start), compact(end)))
    if (days.empty or days.has_duplicates or days.hasnans or days.tz is not None
            or not days.equals(days.normalize()) or days.min() < pd.Timestamp(start)
            or days.max() != pd.Timestamp(end)):
        raise ValidationError("거래일 목록이 올바르지 않거나 마지막 거래일이 빠졌습니다.")
    return days.sort_values()[:limit].strftime("%Y-%m-%d").tolist()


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
        cached_names = {r["ticker"]: r["name"] for r in self.store.db.execute(
            "SELECT ticker,name FROM snapshots WHERE name IS NOT NULL ORDER BY as_of")}
        for market in self.config["markets"]:
            tickers = self.provider.tickers(compact(end), market)
            if not tickers or len(tickers) != len(set(tickers)):
                raise ValueError(f"Invalid {market} ticker list")
            for ticker in tickers:
                if not re.fullmatch(r"[0-9A-Z]{6}", ticker):
                    raise ValueError("Invalid ticker identifier")
                records.append({"ticker": ticker, "market": market,
                                "name": cached_names.get(ticker) or LISTINGS.get(ticker, {}).get("name")})
        # Publish only after every list has succeeded; never delete historical snapshots.
        self.store.snapshot(end, records)
        return records

    def quality(self, frame, ticker, market, basis, start, end, calendar, known_start=None):
        reference_unavailable = False
        first = frame.date.min()
        if known_start:
            first = min(first, pd.Timestamp(known_start))
        if basis == "adjusted":
            reference = self.store.previous(ticker, market, "raw")
            if (reference and reference["request_start"] <= start and reference["request_end"] == end
                    and (self.store.root / reference["path"]).exists()):
                first = min(first, pd.Timestamp(reference["first_date"]))
            else:
                reference_unavailable = True
        if not frame.date.isin(calendar).all():
            raise ValidationError("Dates outside trading calendar")
        expected = expected_sessions(calendar[(calendar >= first) & (calendar <= pd.Timestamp(end))], ticker)
        missing = expected.difference(pd.DatetimeIndex(frame.date))
        return {"quality_version": QUALITY_VERSION,
                "missing_ohl_with_volume_dates": frame.loc[frame.missing_ohl_with_volume, "date"].dt.strftime("%Y-%m-%d").tolist(),
                "reference_unavailable": reference_unavailable,
                "rounding_warning_dates": frame.loc[frame.ohlc_rounding_warning, "date"].dt.strftime("%Y-%m-%d").tolist(),
                "missing_sessions": missing.strftime("%Y-%m-%d").tolist(),
                "listing_policy_version": 1, "listing_history": LISTINGS.get(ticker),
                "pre_first_observation": "unknown_or_pre_listing", "distribution_coverage": "unverified",
                "etf_adjustment_semantics": "unverified" if market == "ETF" else "not_applicable"}

    def adjusted_fetch_start(self, old, ticker, fetch_start, prior_end, calendar):
        """Include enough saved tradable sessions without requesting years of history."""
        lower = max(pd.Timestamp(self.config['start_date']), pd.Timestamp(prior_end) - pd.Timedelta(days=60))
        expected = expected_sessions(calendar[(calendar >= lower) & (calendar <= pd.Timestamp(prior_end))], ticker)
        usable = old.loc[old.date.isin(expected) & old.tradable & ~old.missing_ohl_with_volume, 'date'].sort_values()
        minimum = self.config.get('adjusted_min_overlap_sessions', 3)
        if len(usable) >= minimum:
            return min(fetch_start, usable.iloc[-minimum].strftime('%Y-%m-%d'))
        return fetch_start

    def adjusted_overlap_check(self, old, new, ticker, fetch_start, prior_end, calendar):
        old = old.set_index("date")
        new = new.set_index("date")
        expected = expected_sessions(calendar[(calendar >= pd.Timestamp(fetch_start)) &
                                               (calendar <= pd.Timestamp(prior_end))], ticker)
        result = {'compatible': False, 'reason': 'missing_dates', 'start': fetch_start,
                  'end': prior_end, 'expected_sessions': len(expected), 'usable_sessions': 0,
                  'missing_old': expected.difference(old.index).strftime('%Y-%m-%d').tolist(),
                  'missing_new': expected.difference(new.index).strftime('%Y-%m-%d').tolist(),
                  'price_changed_dates': [], 'price_changed_fields': [], 'volume_changed_dates': []}
        if not len(expected) or result['missing_old'] or result['missing_new']:
            return result
        a, b = old.loc[expected], new.loc[expected]
        usable = a.tradable & b.tradable & ~a.missing_ohl_with_volume & ~b.missing_ohl_with_volume
        result['usable_sessions'] = int(usable.sum())
        fields = ['open', 'high', 'low', 'close']
        changed = a[fields] != b[fields]
        result['price_changed_dates'] = expected[changed.any(axis=1)].strftime('%Y-%m-%d').tolist()
        result['price_changed_fields'] = [field for field in fields if changed[field].any()]
        result['volume_changed_dates'] = expected[a.volume != b.volume].strftime('%Y-%m-%d').tolist()
        # Keep exact OHLC checks. Volume revisions are replaced in the overlap,
        # just like value/change_pct; they alone do not imply a price adjustment.
        if result['price_changed_dates']:
            result['reason'] = 'price_changed'
        elif result['usable_sessions'] < self.config.get('adjusted_min_overlap_sessions', 3):
            result['reason'] = 'insufficient_sessions'
        else:
            result.update(compatible=True, reason='volume_updated' if result['volume_changed_dates'] else 'unchanged')
        return result

    def adjusted_compatible(self, old, new, ticker, fetch_start, prior_end, calendar):
        return self.adjusted_overlap_check(old, new, ticker, fetch_start, prior_end, calendar)['compatible']

    def initial_listing_starts(self, records, start, end, calendar, force, series_keys):
        """Only shorten never-stored securities with usable official listing metadata."""
        if force or not callable(getattr(self.provider, 'listing_dates', None)):
            return {}
        existing = {r[0] for r in self.store.db.execute('SELECT DISTINCT ticker FROM series')}
        seen = {r[0]:r[1] for r in self.store.db.execute('SELECT ticker,MIN(as_of) FROM snapshots GROUP BY ticker')}
        candidates = [r for r in records if r['ticker'] not in existing and r['ticker'] not in LISTINGS
                      and (series_keys is None or any(k[:2] == (r['ticker'],r['market']) for k in series_keys))]
        output = {}
        for market in sorted({r['market'] for r in candidates}):
            print(f'신규 {market} 종목 상장일 확인 중…', flush=True)
            try:
                dates = self.provider.listing_dates(market)
                if not isinstance(dates, dict):
                    raise ValueError('Invalid listing metadata')
            except Exception as exc:
                print(f'{market} 상장일 확인 불가 ({type(exc).__name__}); 기존 전체 조회 유지', flush=True)
                continue
            for record in candidates:
                if record['market'] != market:
                    continue
                ticker = record['ticker']
                date = dates.get(ticker)
                if not isinstance(date, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', date):
                    continue
                try:
                    valid = start < date <= end and date <= seen.get(ticker,end) and pd.Timestamp(date) in calendar
                except ValueError:
                    valid = False
                if valid:
                    output[(ticker,market)] = date
        return output

    def collect(self, end=None, limit=None, force=False, series_keys=None):
        from .issues import sync_issues
        print('거래일·종목 목록 확인 중…', flush=True)
        end = self.resolve_end(end)
        start = self.config["start_date"]
        if pd.Timestamp(start) > pd.Timestamp(end):
            raise ValueError("Start must be before end")
        records = self.universe(end)
        print(f'거래일 달력 조회 중: {start} ~ {end}', flush=True)
        calendar = self.provider.calendar(compact(start), compact(end))
        summary = {"as_of": end, "universe_count": len(records), "success": 0, "needs_review": 0,
                   "skipped": 0, "failed": 0, "review_deferred": 0, "new_issue_dates": 0,
                   "incremental": 0, "full_refresh": 0, "adjustment_fallbacks": 0,
                   "periodic_refresh": 0, "periodic_deferred": 0}
        def priority(record):
            bases = ["etf_provider"] if record["market"] == "ETF" else ["raw", "adjusted"]
            rows = [self.store.previous(record["ticker"], record["market"], b) for b in bases]
            if any(r is None for r in rows):
                return (0, "")
            # Oldest audit first so a small maintenance budget makes progress
            # across the universe instead of repeatedly refreshing its head.
            oldest = min(json.loads(r["quality_json"]).get("last_full_refresh_end", r["request_end"]) for r in rows)
            return (1, oldest)
        # Keep --limit's first-N smoke-run semantics; prioritize missing histories inside selection.
        records = sorted(records[:limit], key=priority)
        listing_starts = self.initial_listing_starts(records, start, end, calendar, force, series_keys)
        print(f'수집 시작: {len(records)}종목 · 신규 상장일 범위 적용 {len(listing_starts)}종목', flush=True)
        periodic_used = 0
        for index, record in enumerate(records, 1):
            ticker, market = record["ticker"], record["market"]
            if series_keys is not None and not any(k[:2] == (ticker, market) for k in series_keys):
                continue
            for basis in (["raw", "adjusted"] if market != "ETF" else ["etf_provider"]):
                if series_keys is not None and (ticker, market, basis) not in series_keys:
                    continue
                prior = self.store.previous(ticker, market, basis)
                q = json.loads(prior["quality_json"]) if prior else {}
                exists = prior and (self.store.root / prior["path"]).exists()
                reusable = bool(exists and q.get("quality_version") == QUALITY_VERSION and
                                not q.get("reference_unavailable") and prior["request_start"] <= start)
                if prior and prior["request_end"] > end:
                    # A historical run must not move the live catalog backwards.
                    summary["skipped"] += 1
                    continue
                last_full = q.get("last_full_refresh_end", prior["request_end"] if prior else end)
                interval = self.config.get("full_refresh_interval_days", 30)
                due = bool(reusable and interval > 0 and (pd.Timestamp(end) - pd.Timestamp(last_full)).days >= interval)
                maintenance = due and periodic_used < self.config.get("max_periodic_refresh_per_run", 10)
                if due and not maintenance:
                    summary["periodic_deferred"] += 1
                if maintenance:
                    periodic_used += 1
                if not force and reusable and prior["request_end"] == end and not maintenance:
                    summary["skipped"] += 1
                    if q.get("missing_sessions") or q.get("missing_ohl_with_volume_dates"):
                        summary["review_deferred"] += 1
                    continue
                fetch_start = start
                listing_start = listing_starts.get((ticker,market))
                if listing_start:
                    fetch_start = listing_start
                mode = "full"
                old = with_quality_flags(pd.read_parquet(self.store.root / prior["path"])) if exists else None
                if not force and reusable and prior["request_end"] < end and not maintenance:
                    fetch_start = max(start, (pd.Timestamp(prior["last_date"]) - pd.Timedelta(
                        days=self.config["refresh_overlap_days"])).strftime("%Y-%m-%d"))
                    if basis == 'adjusted':
                        fetch_start = self.adjusted_fetch_start(old, ticker, fetch_start, prior['request_end'], calendar)
                    mode = "incremental"
                self.store.attempt(ticker, market, basis, fetch_start, end, "running", mode)
                reason = f' · 상장일 {listing_start}' if listing_start else ' · 정기 전체 검증' if maintenance else ''
                print(f'[{index}/{len(records)}] {market} {ticker} {basis}: {mode} 요청 {fetch_start} ~ {end}{reason}', flush=True)
                started = monotonic()
                try:
                    frame = normalize_bars(self.provider.bars(compact(fetch_start), compact(end), ticker, market, basis),
                                           ticker, market, basis, fetch_start, end)
                    overlap = None
                    if mode == 'incremental' and basis == 'adjusted':
                        overlap = self.adjusted_overlap_check(old, frame, ticker, fetch_start, prior['request_end'], calendar)
                    if overlap and not overlap['compatible']:
                        summary["adjustment_fallbacks"] += 1
                        if overlap['reason'] == 'price_changed':
                            reason = f"가격 변경 {len(overlap['price_changed_dates'])}일 ({','.join(overlap['price_changed_fields'])}, 최초 {overlap['price_changed_dates'][0]})"
                        elif overlap['reason'] == 'insufficient_sessions':
                            reason = f"정상 비교 거래일 부족 {overlap['usable_sessions']}/{self.config.get('adjusted_min_overlap_sessions', 3)}일"
                        else:
                            reason = f"비교 날짜 누락 (기존 {len(overlap['missing_old'])}일, 응답 {len(overlap['missing_new'])}일, 기대 {overlap['expected_sessions']}일)"
                        print(f"{ticker} adjusted: {reason}; 전체 이력 재조회", flush=True)
                        mode, fetch_start = "full", start
                        self.store.attempt(ticker, market, basis, start, end, "running", "adjustment_fallback")
                        frame = normalize_bars(self.provider.bars(compact(start), compact(end), ticker, market, basis),
                                               ticker, market, basis, start, end)
                    if mode == "incremental":
                        prior_dates = old.loc[old.date >= pd.Timestamp(fetch_start), "date"]
                        if not prior_dates.isin(frame.date).all():
                            raise ValidationError("Incremental response dropped previously stored overlap dates")
                        frame = pd.concat([old, frame]).drop_duplicates("date", keep="last").sort_values("date")
                    elif old is not None:
                        required = old.loc[(old.date >= pd.Timestamp(start)) & (old.date <= pd.Timestamp(end)), "date"]
                        if not required.isin(frame.date).all():
                            raise ValidationError("Full refresh truncated existing history; previous version retained")
                    frame = annotate(frame, ticker, market)
                    quality_start = listing_start or q.get('initial_listing_bound', {}).get('date')
                    quality = self.quality(frame, ticker, market, basis, start, end, calendar, known_start=quality_start)
                    if listing_start:
                        quality['initial_listing_bound'] = {'date':listing_start, 'source':'KRX basic listing metadata',
                            'policy':'new security only; exclude known prior listings; force/periodic audit uses full configured range'}
                    elif q.get('initial_listing_bound'):
                        quality['initial_listing_bound'] = q['initial_listing_bound']
                    quality.update({"last_full_refresh_end": end if mode == "full" else last_full,
                                    "update_mode": mode,
                                    "adjusted_validation": ("overlap_only" if mode == "incremental" else "full_history") if basis == "adjusted" else "not_applicable"})
                    if overlap is not None:
                        quality['adjusted_overlap_check'] = overlap
                    self.store.save(frame, ticker, market, basis, start, end, quality)
                    if overlap and overlap['compatible'] and overlap['volume_changed_dates']:
                        print(f"{ticker} adjusted: 가격 일치, 거래량 갱신 {len(overlap['volume_changed_dates'])}일; 증분 반영", flush=True)
                    status = "needs_review" if (quality["missing_sessions"] or quality["reference_unavailable"] or
                                                quality["missing_ohl_with_volume_dates"]) else "success"
                    self.store.attempt(ticker, market, basis, fetch_start, end, status, json.dumps(quality))
                    summary[status] += 1
                    summary["incremental" if mode == "incremental" else "full_refresh"] += 1
                    if maintenance:
                        summary["periodic_refresh"] += 1
                    issues = sync_issues(self.store, self.store.previous(ticker, market, basis), frame=frame)
                    summary["new_issue_dates"] += issues["new"]
                    print(f"[{index}/{len(records)}] {market} {ticker} {basis}: {mode}, {status}; new issues={issues['new']}, known={issues['known']}; {monotonic()-started:.1f}초", flush=True)
                except Exception as exc:
                    detail = str(exc) if isinstance(exc, (ValidationError, DataUnavailable)) else type(exc).__name__
                    self.store.attempt(ticker, market, basis, fetch_start, end, "failed", detail)
                    summary["failed"] += 1
                    print(f"failure {market} {ticker} {basis}: {detail}", flush=True)
            if index % 100 == 0:
                print(f"progress {index}/{len(records)} securities: {summary}", flush=True)
        print(json.dumps(summary), flush=True)
        return summary
