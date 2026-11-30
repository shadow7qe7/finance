"""Publish immutable price objects first, then switch the Pages catalog in one write."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import re
import sqlite3
from uuid import uuid4

from .lifecycle import LISTINGS
from .price_catalog import analysis_metadata, securities_from_catalog
from . import r2_credentials

PREFIX = 'prices/v1/'
INDEX = PREFIX + 'index.json'
WRITER = PREFIX + 'publisher.json'
MANAGED_ASSET = re.compile(re.escape(PREFIX) + (
    r'(?:bars/(?:KOSPI|KOSDAQ|ETF)/[0-9A-Z]{6}/(?:raw|adjusted|etf_provider)/[0-9a-f]{32}\.parquet'
    r'|catalog/(?:[0-9A-Z]{2}|securities)-[0-9a-f]{64}\.json)'
))


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), sort_keys=True,
                      allow_nan=False).encode('utf-8')


@dataclass
class Asset:
    key: str
    source: Path | bytes
    digest: str
    size: int

    def read(self):
        data = self.source.read_bytes() if isinstance(self.source, Path) else self.source
        if sha256(data).hexdigest() != self.digest:
            raise ValueError(f'카탈로그와 파일 해시가 다릅니다: {self.key}')
        return data


def metadata_asset(label, value):
    data = encode(value)
    digest = sha256(data).hexdigest()
    return Asset(f'{PREFIX}catalog/{label}-{digest}.json', data, digest, len(data))


def build_publication(root):
    root = Path(root).resolve()
    shards = {}
    assets = []
    with closing(sqlite3.connect((root / 'catalog.sqlite').as_uri() + '?mode=ro', uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute('BEGIN')
        catalog = securities_from_catalog(db)
        if not catalog['items'] or not catalog['as_of']:
            raise ValueError('게시할 종목 목록 또는 가격이 없습니다.')
        for row in db.execute('SELECT * FROM series ORDER BY market,ticker,basis'):
            ticker, market, basis = row['ticker'], row['market'], row['basis']
            relative = Path(row['path'])
            directory = Path('bars', market, ticker, basis)
            if (relative.parent != directory or not re.fullmatch(r'[0-9A-Z]{6}', ticker)
                    or not re.fullmatch(r'[0-9a-f]{32}\.parquet', relative.name)
                    or market not in ('KOSPI', 'KOSDAQ', 'ETF')
                    or basis not in (('etf_provider',) if market == 'ETF' else ('raw', 'adjusted'))):
                raise ValueError(f'가격 파일 경로를 확인하세요: {relative}')
            path = root / relative
            size = path.stat().st_size
            key = PREFIX + relative.as_posix()
            assets.append(Asset(key, path, row['sha256'], size))
            shard = shards.setdefault(ticker[:2], {})
            security = shard.setdefault(f'{market}/{ticker}', {})
            quality = json.loads(row['quality_json'])
            security[basis] = {'key': key, 'as_of': row['request_end'],
                               'missing_sessions': quality.get('missing_sessions', [])}
            if basis in ('adjusted', 'etf_provider'):
                security[basis]['analysis'] = analysis_metadata(row, quality)
            if ticker in LISTINGS:
                security[basis]['current_listing_start'] = LISTINGS[ticker]['current_start']
    summary = {'securities': len(catalog['items']), 'files': len(assets),
               'bytes': sum(asset.size for asset in assets), 'as_of': catalog['as_of']}
    overview = metadata_asset('securities', catalog)
    assets.append(overview)
    index = {'as_of': catalog['as_of'], 'securities': overview.key, 'shards': {}}
    for prefix, entries in shards.items():
        asset = metadata_asset(prefix, entries)
        assets.append(asset)
        index['shards'][prefix] = asset.key
    return assets, encode(index), summary


def connect():
    try:
        import boto3
        from botocore.config import Config
    except ImportError as exc:
        raise ValueError('R2 게시 도구를 설치하세요: uv pip install -e ".[r2]"') from exc

    values = r2_credentials.load()
    account = values['R2_ACCOUNT_ID']
    return boto3.client('s3', region_name='auto', endpoint_url=f'https://{account}.r2.cloudflarestorage.com',
                        aws_access_key_id=values['R2_ACCESS_KEY_ID'],
                        aws_secret_access_key=values['R2_SECRET_ACCESS_KEY'],
                        config=Config(retries={'mode': 'standard', 'max_attempts': 4},
                                      request_checksum_calculation='when_required'))


def read_remote(client, bucket, key):
    from botocore.exceptions import ClientError
    try:
        obj = client.get_object(Bucket=bucket, Key=key)
    except ClientError as exc:
        if exc.response['Error']['Code'] != 'NoSuchKey':
            raise
        return None, {'IfNoneMatch': '*'}
    with closing(obj['Body']) as body:
        return body.read(), {'IfMatch': obj['ETag']}


@contextmanager
def publication_lock(client, root, bucket):
    # SQLite releases the local lock on process exit. The persistent owner ID
    # lets a restarted publisher reclaim its R2 lock after a hard interruption.
    from botocore.exceptions import ClientError
    reports = Path(root).resolve().parent / 'reports'
    reports.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(reports / 'r2-publisher.sqlite', timeout=1)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS publisher (id INTEGER PRIMARY KEY, owner TEXT NOT NULL)')
        db.execute('INSERT OR IGNORE INTO publisher VALUES (1, ?)', (uuid4().hex,))
        db.commit()
        db.execute('BEGIN IMMEDIATE')
        owner = db.execute('SELECT owner FROM publisher WHERE id=1').fetchone()[0]
        state, condition = read_remote(client, bucket, WRITER)
        if state and json.loads(state).get('owner') not in (None, owner):
            raise ValueError('다른 작업 공간에서 같은 버킷에 게시 중입니다.')
        try:
            lock = client.put_object(Bucket=bucket, Key=WRITER, ContentType='application/json',
                                     Body=encode({'owner': owner, 'run': uuid4().hex}), **condition)
        except ClientError as exc:
            if exc.response['Error']['Code'] in ('PreconditionFailed', 'ConditionalRequestConflict'):
                raise ValueError('다른 게시 작업이 먼저 시작했습니다. 완료 후 다시 실행하세요.') from exc
            raise
        try:
            yield
        finally:
            client.put_object(Bucket=bucket, Key=WRITER, Body=b'{}', ContentType='application/json',
                              IfMatch=lock['ETag'])


def publication_spec(dataset):
    from .publish_history import HISTORY
    if dataset == 'fundamentals':
        from . import screener
        prefix, builder = screener.PREFIX, screener.build_publication
        managed = re.compile(re.escape(prefix) + r'[0-9a-f]{64}\.json')
    else:
        prefix, builder, managed = (PREFIX, build_publication, MANAGED_ASSET) if dataset == 'prices' else HISTORY[dataset]
    return prefix, builder, managed


def publish(root, bucket, *, dry_run=False, dataset='prices'):
    prefix, builder, managed = publication_spec(dataset)
    if dry_run:
        return builder(root)[2]
    client = connect()
    with publication_lock(client, root, bucket):
        return publish_and_prune(client, root, bucket, prefix=prefix, builder=builder, managed=managed)


def publish_all(root, bucket, config, *, check_only=False, dry_run=False):
    from .publish_check import CHECKS, check_collections
    if not check_collections(root, config):
        raise ValueError('수집 미완료 항목이 있습니다. 표시된 수집 명령 실행 후 다시 확인하세요.')
    if check_only:
        return {'ready': True}

    def run(client=None):
        results = {}
        for number, (dataset, _, _) in enumerate(CHECKS, 1):
            prefix, builder, managed = publication_spec(dataset)
            print(f'[{number}/{len(CHECKS)}] publish-{dataset} {"모의 실행" if dry_run else "게시"}', flush=True)
            try:
                results[dataset] = (builder(root)[2] if dry_run else
                                    publish_and_prune(client, root, bucket, prefix=prefix, builder=builder, managed=managed))
            except Exception as exc:
                reason = getattr(exc, 'response', {}).get('Error', {}).get('Code')
                detail = reason or (str(exc) if isinstance(exc, (ValueError, OSError)) else type(exc).__name__)
                completed = ', '.join(results) or '없음'
                raise ValueError(f'publish-{dataset} 중단 · {detail} · 완료 단계 {completed}') from exc
        return results

    if dry_run:
        return run()
    client = connect()
    with publication_lock(client, root, bucket):
        return run(client)


def publish_and_prune(client, root, bucket, *, prefix=PREFIX, builder=None, managed=MANAGED_ASSET):
    index_key = prefix + 'index.json'
    previous_index, condition = read_remote(client, bucket, index_key)

    assets, index, summary = (builder or build_publication)(root)
    if previous_index and json.loads(previous_index)['as_of'] > summary['as_of']:
        raise ValueError('R2에 더 최근 자료가 있습니다. 최신 수집 데이터로 다시 실행하세요.')
    if previous_index and prefix == 'screener/v1/':
        for market, day in json.loads(previous_index)['dates'].items():
            if summary['dates'].get(market, '') < day:
                raise ValueError(f'{market}의 게시 자료보다 이전 시점입니다.')
    elif previous_index and prefix != PREFIX and previous_index != index:
        from .publish_history import check_coverage
        check_coverage(client, bucket, previous_index, index, assets)
    sizes = {}
    for page in client.get_paginator('list_objects_v2').paginate(Bucket=bucket, Prefix=prefix):
        sizes.update((obj['Key'], obj['Size']) for obj in page.get('Contents', []))
    pending = [asset for asset in assets if sizes.get(asset.key) != asset.size]
    print(f"{prefix} 업로드 대상 {len(pending):,}개", flush=True)

    def upload(asset):
        client.put_object(Bucket=bucket, Key=asset.key, Body=asset.read(),
                          ContentType='application/json' if asset.key.endswith('.json') else 'application/octet-stream')

    with ThreadPoolExecutor(max_workers=8) as pool:
        for count, _ in enumerate(pool.map(upload, pending), 1):
            if count % 100 == 0 or count == len(pending):
                print(f'업로드 {count:,}/{len(pending):,}', flush=True)
    if previous_index != index:
        client.put_object(Bucket=bucket, Key=index_key, Body=index, ContentType='application/json', **condition)
    live_keys = {asset.key for asset in assets}
    obsolete = [key for key in sizes if key not in live_keys and managed.fullmatch(key)]
    for start in range(0, len(obsolete), 1000):
        batch = obsolete[start:start + 1000]
        result = client.delete_objects(Bucket=bucket, Delete={'Objects': [{'Key': key} for key in batch],
                                                               'Quiet': True})
        if result.get('Errors'):
            error = result['Errors'][0]
            raise ValueError(f"새 목록 게시 완료, 이전 버전 정리 미완료 ({error.get('Code')}). "
                             "같은 명령을 다시 실행하세요.")
    return {**summary, 'uploaded': len(pending), 'catalog_updated': previous_index != index,
            'deleted': len(obsolete), 'deleted_bytes': sum(sizes[key] for key in obsolete)}
