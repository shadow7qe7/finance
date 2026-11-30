"""Check the most recent completed session before publishing the four datasets."""
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3

import pyarrow.parquet as pq

from .auth import ensure_krx_credentials
from .collector import Collector, latest_candidate
from .etf_holdings_storage import CATALOG, partition_path
from .fundamentals import partition_metadata, saved
from .investor_flows import LABELS, MARKETS, SCHEMA_VERSION
from .provider import PykrxProvider


@contextmanager
def catalog(path):
    if not path.is_file():
        raise ValueError(f'{path.name} 수집 목록 없음')
    with closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        yield db


def target_day(root, config):
    candidate = latest_candidate()
    # A successfully collected observation on the latest possible date proves
    # it was a session. Otherwise distinguish a holiday from stale local data.
    if (root / 'catalog.sqlite').is_file():
        with catalog(root / 'catalog.sqlite') as db:
            if db.execute('SELECT 1 FROM snapshots WHERE as_of=? LIMIT 1', (candidate,)).fetchone():
                return candidate
    if any(saved(root / 'fundamentals' / market / (candidate + '.parquet'),
                 partition_metadata(candidate, market)) for market in MARKETS):
        return candidate
    print('최근 완료 거래일을 KRX 거래일 달력에서 확인합니다.', flush=True)
    ensure_krx_credentials()
    provider = PykrxProvider(config['request_interval_seconds'], config['request_timeout_seconds'],
                             config['retry_attempts'])
    return Collector(provider, None, config).resolve_end(candidate)


def discrepancy(expected, ready):
    missing = sorted(expected - ready)
    message = f'{len(expected) - len(missing):,}/{len(expected):,}개'
    if missing:
        message += ' · 미완료 예시 ' + ', '.join(missing[:5])
    return not missing and bool(expected), message


def prices(root, day, universe):
    with catalog(root / 'catalog.sqlite') as db:
        for market, ticker in db.execute('SELECT market,ticker FROM snapshots WHERE as_of=?', (day,)):
            universe[market].add(ticker)
        expected = {f'{market}/{ticker}/{basis}' for market, tickers in universe.items()
                    for ticker in tickers for basis in (('etf_provider',) if market == 'ETF' else ('raw', 'adjusted'))}
        ready = set()
        rows = db.execute("""
            WITH latest AS (SELECT MAX(id) id FROM attempts WHERE end=? GROUP BY market,ticker,basis),
            state AS (SELECT market,ticker,basis,status FROM attempts JOIN latest USING(id))
            SELECT s.market,s.ticker,s.basis,s.path FROM series s JOIN snapshots u USING(market,ticker)
            LEFT JOIN state a USING(market,ticker,basis)
            WHERE u.as_of=? AND s.request_end=? AND s.last_date=? AND s.rows>0
              AND COALESCE(a.status,'') NOT IN ('failed','running')
        """, (day, day, day, day))
        for market, ticker, basis, path in rows:
            if (root / path).is_file():
                ready.add(f'{market}/{ticker}/{basis}')
        ok, detail = discrepancy(expected, ready)
        absent = [m for m in universe if not universe[m]]
        if absent:
            latest = db.execute('SELECT MAX(as_of) FROM snapshots').fetchone()[0]
            return False, f'{", ".join(absent)} 기준일 종목 목록 없음 · 최근 목록 {latest or "없음"}'
        return ok, detail


def flows(root, day, universe):
    ready = set()
    with catalog(root / 'investor_flows.sqlite') as db:
        for market in MARKETS:
            row = db.execute('SELECT * FROM partitions WHERE date=? AND market=?', (day, market)).fetchone()
            status = db.execute('SELECT status FROM attempts WHERE date=? AND market=? ORDER BY id DESC LIMIT 1',
                                (day, market)).fetchone()
            if not row or row['schema_version'] != SCHEMA_VERSION or (status and status[0] != 'success'):
                continue
            path = root / row['path']
            if not path.is_file() or row['tickers'] <= 0 or row['rows'] != row['tickers'] * len(LABELS):
                continue
            if pq.read_metadata(path).num_rows != row['rows']:
                continue
            if universe[market] and universe[market] != set(pq.read_table(path, columns=['ticker']).column(0).to_pylist()):
                continue
            ready.add(market)
        ok, detail = discrepancy(set(MARKETS), ready)
        if not ok:
            latest = db.execute('SELECT MAX(date) FROM partitions').fetchone()[0]
            detail += f' · 최근 저장 {latest or "없음"}'
        return ok, detail


def holdings(root, day, universe):
    expected = universe['ETF']
    with catalog(root / CATALOG) as db:
        latest = db.execute('SELECT MAX(as_of) FROM snapshots').fetchone()[0]
        if not expected:
            return False, f'기준일 전체 ETF 목록 확인 필요 · 최근 저장 {latest or "없음"}'
        rows = db.execute("""
            SELECT s.ticker,s.path,p.ticker pending FROM snapshots s JOIN attempts a USING(ticker,as_of)
            LEFT JOIN pending p USING(ticker,as_of) WHERE s.as_of=? AND a.status='success'
        """, (day,))
        files, ready = {}, set()
        for ticker, path, pending in rows:
            if path is not None and path not in files:
                files[path] = partition_path(root, path).is_file()
            if files.get(path) or (path is None and pending):
                ready.add(ticker)
        ok, detail = discrepancy(expected, ready)
        return ok, detail + f' · 최근 저장 {latest or "없음"}'


def fundamentals(root, day, universe):
    # The KRX indicator universe differs from the price universe. Each market
    # is collected as one validated response and committed atomically.
    ready = {market for market in MARKETS if saved(root / 'fundamentals' / market / (day + '.parquet'),
                                                   partition_metadata(day, market))}
    return discrepancy(set(MARKETS), ready)


CHECKS = (('prices', 'collect', prices), ('investor-flows', 'collect-investor-flows', flows),
          ('etf-holdings', 'collect-etf-holdings', holdings), ('fundamentals', 'collect-fundamentals', fundamentals))


def check_collections(root, config):
    root = Path(root).resolve()
    day = target_day(root, config)
    print(f'수집 최신성 확인 · 기준 거래일 {day}', flush=True)
    universe = {market: set() for market in (*MARKETS, 'ETF')}
    complete = True
    for dataset, command, check in CHECKS:
        try:
            ok, detail = check(root, day, universe)
        except (ValueError, OSError, sqlite3.Error) as exc:
            ok, detail = False, str(exc)
        print(f'[{"완료" if ok else "미완료"}] {dataset} · {detail}', flush=True)
        if not ok:
            print(f'  수집 명령 · python -m kr_market_data {command}', flush=True)
            complete = False
    return complete
