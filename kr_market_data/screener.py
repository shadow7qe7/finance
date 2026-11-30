"""Build one public stock screening snapshot from local fundamentals and adjusted prices."""
from contextlib import closing
from datetime import date, timedelta
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import threading

import duckdb
import pyarrow.parquet as pq

from .fundamentals import FIELDS
from .investor_flows import MARKETS
from .lifecycle import LISTINGS
from .publish_prices import Asset, encode

PREFIX = 'screener/v1/'
METRICS = tuple(FIELDS.values())
_lock = threading.Lock()
_cached = None


def sources(root):
    # Compare each year on the same calendar date (or its preceding session).
    dates = {}
    for market in MARKETS:
        files = sorted((root / 'fundamentals' / market).glob('????-??-??.parquet'))
        if not files:
            continue
        available = {date.fromisoformat(p.stem): p for p in files}
        latest = max(available)
        selected = []
        for year in range(latest.year, min(available).year - 1, -1):
            try:
                target = latest.replace(year=year)
            except ValueError:  # Feb 29 in a non-leap year
                target = date(year, 2, 28)
            day = max((d for d in available if target - timedelta(days=7) <= d <= target), default=None)
            selected.append(available.get(day))
        dates[market] = selected
    if not dates:
        raise ValueError('투자지표가 없습니다. collect-fundamentals를 먼저 실행하세요.')
    prices = []
    if (root / 'catalog.sqlite').is_file():
        with closing(sqlite3.connect((root / 'catalog.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
            prices = db.execute("SELECT market,ticker,path,quality_json FROM series WHERE basis='adjusted' ORDER BY market,ticker").fetchall()
    return dates, prices


def weekly_prices(root, dates, prices):
    results = {}
    with duckdb.connect() as db:
        for market, files in dates.items():
            as_of = date.fromisoformat(files[0].stem)
            friday = as_of - timedelta(days=(as_of.weekday()-4) % 7)
            # Use more than 120 weeks to allow for holiday weeks without observations.
            since = friday - timedelta(weeks=150)
            info = {}
            for m,ticker,relative,quality in prices:
                if m != market:
                    continue
                path = (root / relative).resolve()
                if not path.is_relative_to(root):
                    raise ValueError('가격 파일 경로를 확인하세요.')
                if path.is_file():
                    info[ticker] = (str(path), json.loads(quality))
            tickers = list(info)
            for i in range(0, len(tickers), 100):
                paths = [info[t][0] for t in tickers[i:i+100]]
                rows = db.execute("""
                    SELECT ticker, min(date)::DATE, max(date)::DATE, first(close ORDER BY date DESC),
                           bool_and(close IS NOT NULL AND close>0)
                    FROM read_parquet(?, hive_partitioning=false)
                    WHERE date BETWEEN ? AND ?
                    GROUP BY ticker,date_trunc('week',date) ORDER BY ticker,max(date)
                """, [paths, since, as_of]).fetchall()
                by_ticker = {}
                for ticker,first,last,close,valid in rows:
                    by_ticker.setdefault(ticker, []).append((first,last,close,valid))
                for ticker,weeks in by_ticker.items():
                    current = weeks[-1]
                    if current[1] != as_of or not current[2] or current[2] <= 0:
                        continue
                    results[market,ticker] = (current[2], None)
                    completed = [w for w in weeks if w[1] <= friday][-120:]
                    q = info[ticker][1]
                    bad = (q.get('missing_sessions') or []) + (q.get('missing_ohl_with_volume_dates') or [])
                    if (len(completed) != 120 or not all(w[3] for w in completed)
                            or q.get('reference_unavailable') or q.get('quality_version') != 2
                            or completed[0][0].isoformat() < LISTINGS.get(ticker, {}).get('current_start','')
                            or any(completed[0][0].isoformat() <= d <= as_of.isoformat() for d in bad)):
                        continue
                    results[market,ticker] = (current[2], sum(w[2] for w in completed)/120)
    return results


def snapshot(root):
    global _cached
    root = Path(root).resolve()
    with _lock:
        dates,prices = sources(root)
        stamp = tuple((p, p.stat().st_mtime_ns, p.stat().st_size) for paths in dates.values() for p in paths if p)
        key = (root, stamp, prices)
        if _cached and _cached[0] == key:
            return _cached[1]
        weekly = weekly_prices(root, dates, prices)
        markets, items = {}, []
        for market, paths in dates.items():
            markets[market] = [p.stem if p else None for p in paths]
            history = []
            for p in paths[1:]:
                rows = pq.read_table(p, columns=['ticker', *METRICS]).to_pylist() if p else []
                history.append({r['ticker']: [r[k] for k in METRICS] for r in rows})
            columns = ['ticker', 'name', *METRICS]
            if 'market_cap' in pq.read_schema(paths[0]).names:
                columns.append('market_cap')
            for r in pq.read_table(paths[0], columns=columns).to_pylist():
                cap = r.get('market_cap')
                r['market_cap'] = str(cap) if cap is not None else None
                close, sma = weekly.get((market,r['ticker']), (None,None))
                listing = LISTINGS.get(r['ticker'], {}).get('current_start', '')
                comparisons = [h.get(r['ticker']) if day and day >= listing else None
                               for h, day in zip(history, markets[market][1:])]
                items.append(dict(**r, market=market, close=close, sma120=sma, history=comparisons))
        body = encode(dict(markets=markets, metrics=METRICS, items=items))
        version = sha256(body).hexdigest()
        result = (body, dict(version=version, as_of=max(v[0] for v in markets.values()),
                             dates={k:v[0] for k,v in markets.items()}, count=len(items)))
        _cached = (key, result)
        return result


def build_publication(root):
    body, summary = snapshot(root)
    asset = Asset(PREFIX + summary['version'] + '.json', body, summary['version'], len(body))
    return [asset], encode({**summary, 'key': asset.key}), summary
