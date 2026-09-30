"""Offline compatibility check; all catalog mutations happen in memory."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import sys

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from kr_market_data.collector import Collector
from kr_market_data.issues import auto_review, sync_all
from kr_market_data.review import build_report, load_for_analysis
from kr_market_data.storage import Store, utc_now


def main():
    config = json.loads((ROOT / 'config.json').read_text(encoding='utf-8'))
    store = Store.__new__(Store)
    store.root = ROOT / config['data_dir']
    store.db = sqlite3.connect(':memory:')
    store.db.row_factory = sqlite3.Row
    source = sqlite3.connect((store.root / 'catalog.sqlite').as_uri() + '?mode=ro', uri=True)
    source.backup(store.db)
    source.close()
    before = [dict(r) for r in store.db.execute('SELECT * FROM series ORDER BY ticker,market,basis')]
    ends = {r['request_end'] for r in before}
    assert len(ends) == 1, 'This baseline check requires one common end date'
    end = ends.pop()
    for row in before:
        assert hashlib.sha256((store.root / row['path']).read_bytes()).hexdigest() == row['sha256'], row['path']
    baseline = store.previous('005930', 'KOSPI', 'raw')
    calendar = pd.DatetimeIndex(pd.read_parquet(store.root / baseline['path']).date)

    class OfflineProvider:
        def calendar(self, start, end):
            return calendar[(calendar >= pd.Timestamp(start)) & (calendar <= pd.Timestamp(end))]

        def tickers(self, day, market):
            return [r[0] for r in store.db.execute('SELECT ticker FROM snapshots WHERE as_of=? AND market=? ORDER BY ticker', (end, market))]

        def bars(self, *args):
            raise AssertionError('Unexpected price request in baseline rerun')

    with contextlib.redirect_stdout(io.StringIO()):
        states = sync_all(store)
        collection = Collector(OfflineProvider(), store, config).collect(end)
        review = auto_review(store, OfflineProvider(), config)
    assert collection['skipped'] == len(before) and collection['failed'] == 0, collection
    assert review['requests'] == 0 and not review['repairs'], review
    after = [dict(r) for r in store.db.execute('SELECT * FROM series ORDER BY ticker,market,basis')]
    assert before == after, 'Baseline catalog changed'
    listing_rows = {}
    for ticker in ('036220', '101970', '198940'):
        f = load_for_analysis(store, ticker, 'KOSDAQ', 'raw')
        listing_rows[ticker] = {'first': str(f.date.min().date()), 'rows': len(f)}
    report = build_report(store)
    result = {'verified_at': utc_now(), 'as_of': end, 'verified_file_hashes': len(before),
              'catalog_unchanged': True, 'collection': collection, 'issues': states,
              'automatic_review_requests': review['requests'], 'current_listings': listing_rows,
              'review_series': report['review_series'], 'review_securities': report['review_securities']}
    output = ROOT / 'reports' / 'incremental-validation.json'
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(result, ensure_ascii=False, indent=2))
    store.db.close()


if __name__ == '__main__':
    main()
