"""Immutable monthly portfolio views, derived only from a publication's daily snapshot."""
import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
from uuid import uuid4
import zlib

import duckdb

from .investor_flows import INSTITUTIONS, METRICS
from .publish_prices import Asset, encode

VERSION = 1
CODES = ('8000', 'foreign_total', '7050', *INSTITUTIONS)


def build_month(db, paths, month, as_of, signature):
    # The grouping set without investor includes stocks even when no selected
    # investor reported a value. Bit 0 is the first calendar day of the month.
    valid = ' AND '.join(f'{m} IS NOT NULL' for m in METRICS)
    sums = ', '.join(f'SUM({m}::HUGEINT) FILTER (WHERE confirmed)' for m in METRICS)
    cursor = db.execute(f'''
        WITH daily AS (
            SELECT *, 1::BIGINT << (dayofmonth(date::DATE)-1) AS bit,
                ({valid}) AS confirmed
            FROM read_parquet(?, hive_partitioning=false, union_by_name=true)
        )
        SELECT market,ticker,GROUPING(investor) AS universe,investor,
            arg_max(name,date),bit_or(bit),bit_or(bit) FILTER (WHERE confirmed),{sums}
        FROM daily GROUP BY GROUPING SETS ((market,ticker),(market,ticker,investor))
        HAVING universe=1 OR investor IN (SELECT unnest(?))
        ORDER BY market,ticker,universe DESC,investor
    ''', [paths, list(CODES)])
    stocks = []
    for market,ticker,universe,investor,name,expected,observed,*values in cursor.fetchall():
        if universe:
            groups = [None] * len(CODES)
            stocks.append([market,ticker,name,expected,groups])
        elif observed:
            groups[CODES.index(investor)] = [observed, *(str(n) for n in values)]
    return gzip.compress(encode(dict(version=VERSION, month=month, as_of=as_of, source=signature,
                                     codes=CODES, metrics=METRICS, stocks=stocks)), compresslevel=5, mtime=0)


def monthly_views(root, days, files, prefix):
    cache = Path(root) / 'portfolio_monthly'
    cache.mkdir(exist_ok=True)
    months = {}
    for day, markets in sorted(days.items()):
        months.setdefault(day[:7], []).extend((day,market,files[part['key']]) for market,part in sorted(markets.items()))
    keys = {}
    with duckdb.connect() as db:
        for month, parts in months.items():
            signature = sha256(encode([VERSION, [(d,m,a.digest) for d,m,a in parts]])).hexdigest()
            dest = cache / (month + '.json.gz')
            try:
                body = dest.read_bytes()
                if json.loads(gzip.decompress(body))['source'] != signature:
                    body = None
            except (OSError, EOFError, ValueError, KeyError, zlib.error):
                body = None
            if body is None:
                body = build_month(db, [str(a.source) for _,_,a in parts], month, parts[-1][0], signature)
                tmp = dest.with_suffix('.' + uuid4().hex + '.tmp')
                try:
                    tmp.write_bytes(body)
                    os.replace(tmp, dest)
                finally:
                    tmp.unlink(missing_ok=True)
            checksum = sha256(body).hexdigest()
            key = f'{prefix}views/portfolio-{month}-{checksum}.json.gz'
            files[key] = Asset(key, body, checksum, len(body))
            keys[month] = key
    return keys
