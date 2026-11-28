"""R2 catalogs for daily observations. A live ETF batch may serve multiple snapshots."""
from contextlib import closing
from hashlib import sha256
import gzip
from itertools import groupby
import json
from pathlib import Path
import re
import sqlite3

import pyarrow as pa
import pyarrow.parquet as pq

from .etf_holdings_storage import CATALOG, SCHEMA, digest, file_digest
from .publish_prices import Asset, encode, read_remote

FLOW = 'investor-flows/v1/'
ETF = 'etf-holdings/v1/'
DAY = r'[0-9]{4}-[0-9]{2}-[0-9]{2}'
VERSION = r'[0-9a-f]{32}'
HASH = r'[0-9a-f]{64}'


def local_file(root, relative, directory):
    path = Path(relative)
    if path.parent != directory or not re.fullmatch(VERSION + r'\.parquet', path.name):
        raise ValueError(f'수집 파일 경로를 확인하세요: {path}')
    absolute = (root / path).resolve()
    if not absolute.is_relative_to(root):
        raise ValueError(f'수집 파일이 데이터 디렉터리 밖에 있습니다: {path}')
    return absolute


def finish(prefix, days, files, **metadata):
    if not days:
        raise ValueError('게시할 일별 수집 이력이 없습니다.')
    assets = list(files.values())
    index = {'as_of': max(days), 'days': {}, **metadata}
    for day, entries in days.items():
        body = encode(entries)
        checksum = sha256(body).hexdigest()
        key = f'{prefix}catalog/{day}/{checksum}.json'
        assets.append(Asset(key, body, checksum, len(body)))
        index['days'][day] = key
    views = [a for a in files.values() if '/views/' in a.key]
    summary = {'first': min(days), 'as_of': max(days), 'days': len(days),
               'observations': sum(map(len, days.values())), 'files': len(files) - len(views),
               'views': len(views), 'view_bytes': sum(a.size for a in views),
               'bytes': sum(a.size for a in files.values() if '/views/' not in a.key)}
    return assets, encode(index), summary


def build_flows(root):
    root = Path(root).resolve()
    days, files = {}, {}
    with closing(sqlite3.connect((root / 'investor_flows.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        attempts = [dict(row) for row in db.execute(
            'SELECT date,market,status,created_at FROM attempts WHERE id IN '
            '(SELECT MAX(id) FROM attempts GROUP BY date,market) ORDER BY date,market')]
        for row in db.execute('SELECT * FROM partitions ORDER BY date,market'):
            market, day = row['market'], row['date']
            if market not in ('KOSPI', 'KOSDAQ') or not re.fullmatch(DAY, day):
                raise ValueError('투자자 매매 이력의 시장 또는 날짜를 확인하세요.')
            path = local_file(root, row['path'], Path('investor_flows', market, day))
            key = f'{FLOW}data/{market}/{day}/{path.name}'
            files[key] = Asset(key, path, row['sha256'], path.stat().st_size)
            days.setdefault(day, {})[market] = {'key': key, 'tickers': row['tickers'],
                                                'rows': row['rows'], 'schema_version': row['schema_version']}
    partitions = {market: {day: entries[market] for day, entries in days.items() if market in entries}
                  for market in ('KOSPI', 'KOSDAQ')}
    recent = recent_flow_views(partitions, files)
    from .portfolio_monthly import monthly_views
    monthly = monthly_views(root, days, files, FLOW)
    assets, index, summary = finish(FLOW, days, files, partitions=partitions, attempts=attempts,
                                   recent=recent, portfolio_months=monthly)
    summary.update(portfolio_months=len(monthly), portfolio_month_bytes=sum(files[k].size for k in monthly.values()))
    return assets, index, summary


def recent_flow_views(partitions, files):
    """Pack the chart's 20-session window in small ticker ranges for a single R2 read."""
    import duckdb
    from .investor_flows import METRICS

    result = {}
    with duckdb.connect() as db:
        for market, parts in partitions.items():
            dates = sorted(parts)[-20:]
            if not dates:
                continue
            paths = [str(files[parts[day]['key']].source) for day in dates]
            if not {'ticker', 'date', 'investor', *METRICS} <= set(pq.read_schema(paths[-1]).names):
                continue
            cursor = db.execute('SELECT * FROM read_parquet(?, union_by_name=true, hive_partitioning=false) '
                                'ORDER BY ticker,date,investor', [paths])
            fields = [value[0] for value in cursor.description]
            ticker_col = fields.index('ticker')
            metric_cols = [fields.index(name) for name in METRICS]
            records = (row for batch in iter(lambda: cursor.fetchmany(8192), []) for row in batch)
            ranges, entries = [], {}

            def flush():
                body = gzip.compress(encode({'fields': fields, 'tickers': entries}), compresslevel=3, mtime=0)
                checksum = sha256(body).hexdigest()
                key = f'{FLOW}views/recent-{checksum}.json.gz'
                files[key] = Asset(key, body, checksum, len(body))
                ranges.append({'first': min(entries), 'last': max(entries), 'key': key})
                entries.clear()

            for ticker, rows in groupby(records, key=lambda row: row[ticker_col]):
                entries[ticker] = values = []
                for row in rows:
                    record = list(row)
                    for col in metric_cols:
                        record[col] = str(record[col])
                    values.append(record)
                if len(entries) == 12:
                    flush()
            if entries:
                flush()
            result[market] = {'dates': dates, 'ranges': ranges}
    return result


def build_holdings(root):
    root = Path(root).resolve()
    days, files, pending = {}, {}, {}
    shards, latest, attempts, failed, timestamps = {}, {}, {}, {}, {}
    observed = set()
    with closing(sqlite3.connect((root / CATALOG).as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        for row in db.execute('SELECT ticker,as_of,status,attempted_at FROM attempts ORDER BY as_of,ticker'):
            ticker = row['ticker']
            observed.add(row['as_of'])
            attempts[ticker] = {k: row[k] for k in ('as_of', 'status', 'attempted_at')}
            if row['status'] == 'failed':
                failed.setdefault(ticker, []).append(row['as_of'])
        rows = db.execute('SELECT s.*,p.items_json FROM snapshots s LEFT JOIN pending p USING(ticker,as_of) '
                          'ORDER BY s.as_of,s.ticker')
        for row in rows:
            ticker, day = row['ticker'], row['as_of']
            if not re.fullmatch(r'[0-9A-Z]{6}', ticker) or not re.fullmatch(DAY, day):
                raise ValueError('ETF 구성 이력의 종목 코드 또는 날짜를 확인하세요.')
            entries = days.setdefault(day, {})
            timestamps[ticker, day] = row['fetched_at']
            entries[ticker] = {'count': row['item_count']}
            if row['path'] is None:
                # A successful snapshot may still be in the collector's SQLite buffer.
                items = json.loads(row['items_json'])
                if len(items) != row['item_count'] or digest(items) != row['sha256']:
                    raise ValueError(f'{ticker} {day} 임시 구성 이력 검증 실패')
                pending.setdefault(day, {})[ticker] = items
                continue
            key = f"{ETF}data/{day}/{Path(row['path']).name}"
            # Validate even shared references before deduplicating their physical object.
            directory = Path('etf_holdings', day)
            if Path(row['path']).parent != directory:
                raise ValueError(f'{ticker} {day} 구성 이력 파일 경로를 확인하세요.')
            if key not in files:
                path = local_file(root, row['path'], directory)
                files[key] = Asset(key, path, file_digest(path), path.stat().st_size)
            entries[ticker]['key'] = key
    for day, snapshots in pending.items():
        records = [{'ticker': ticker, 'as_of': day, 'ordinal': i, **item}
                   for ticker, items in snapshots.items() for i, item in enumerate(items)]
        stream = pa.BufferOutputStream()
        pq.write_table(pa.Table.from_pylist(records, schema=SCHEMA), stream, compression='zstd')
        body = stream.getvalue().to_pybytes()
        checksum = sha256(body).hexdigest()
        key = f'{ETF}data/{day}/pending-{checksum}.parquet'
        files[key] = Asset(key, body, checksum, len(body))
        for ticker in snapshots:
            days[day][ticker]['key'] = key
    for day, entries in sorted(days.items()):
        for ticker, part in entries.items():
            record = {**part, 'fetched_at': timestamps[ticker, day]}
            shards.setdefault(ticker[:3], {}).setdefault(ticker, {})[day] = record
            latest[ticker] = {**part, 'as_of': day}
    shard_keys = {}
    for label, entries in shards.items():
        body = encode(entries)
        checksum = sha256(body).hexdigest()
        key = f'{ETF}views/{label}-{checksum}.json'
        files[key] = Asset(key, body, checksum, len(body))
        shard_keys[label] = key
    return finish(ETF, days, files, ticker_shards=shard_keys, latest=latest,
                  attempts=attempts, failed=failed, observed=sorted(observed))


def check_coverage(client, bucket, previous_index, index, assets):
    previous = json.loads(previous_index)['days']
    current = json.loads(index)['days']
    if previous.keys() - current.keys():
        raise ValueError('이미 게시한 거래일이 로컬 이력에서 빠져 있어 게시를 중단했습니다.')
    new_catalogs = {a.key: a.source for a in assets if a.key.endswith('.json')}
    for day, key in previous.items():
        if key == current[day]:
            continue
        old, _ = read_remote(client, bucket, key)
        if old is None or json.loads(old).keys() - json.loads(new_catalogs[current[day]]).keys():
            raise ValueError(f'{day}의 기존 시장 또는 ETF 이력을 확인할 수 없어 게시를 중단했습니다.')


def managed(prefix, data_path):
    portfolio = rf'|views/portfolio-\d{{4}}-\d{{2}}-{HASH}\.json\.gz' if prefix == FLOW else ''
    return re.compile(re.escape(prefix) + rf'(?:catalog/{DAY}/{HASH}\.json|views/[0-9A-Z]{{3}}-{HASH}\.json|views/recent-{HASH}\.json\.gz{portfolio}|data/{data_path}\.parquet)')


HISTORY = {
    'investor-flows': (FLOW, build_flows, managed(FLOW, rf'(?:KOSPI|KOSDAQ)/{DAY}/{VERSION}')),
    'etf-holdings': (ETF, build_holdings, managed(ETF, rf'{DAY}/(?:{VERSION}|pending-{HASH})')),
}
