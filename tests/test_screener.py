import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from kr_market_data.screener import METRICS, build_publication


class ScreenerTests(unittest.TestCase):
    def test_annual_samples_and_only_completed_weeks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            funds = root / 'fundamentals' / 'KOSPI'
            funds.mkdir(parents=True)
            for day, value in [('2023-11-23', 1), ('2024-11-01', 2), ('2025-11-21', 3),
                               ('2025-11-24', 4), ('2026-11-23', 5)]:
                row = dict(name='테스트', ticker='123456', **dict.fromkeys(METRICS, value))
                if day == '2026-11-23':
                    row['market_cap'] = 9007199254740993
                pq.write_table(pa.Table.from_pylist([row]), funds / (day + '.parquet'))
            friday = date(2026, 11, 20)
            as_of = friday + timedelta(days=3)
            bars = [dict(ticker='123456', date=friday-timedelta(weeks=119-i), close=i+1)
                    for i in range(120)]
            bars.extend([dict(ticker='123456', date=as_of, close=150),
                         dict(ticker='123456', date=as_of+timedelta(days=1), close=999)])
            pq.write_table(pa.Table.from_pylist(bars), root / 'bars.parquet')
            with closing(sqlite3.connect(root / 'catalog.sqlite')) as db, db:
                db.execute('CREATE TABLE series(market,ticker,path,quality_json,basis)')
                db.execute("INSERT INTO series VALUES ('KOSPI','123456','bars.parquet',?,'adjusted')",
                           [json.dumps({'quality_version': 2})])
            assets, index, summary = build_publication(root)
            payload = json.loads(assets[0].read())
            self.assertEqual(json.loads(index)['key'], assets[0].key)
            self.assertEqual(summary['count'], 1)
            self.assertEqual(payload['markets']['KOSPI'], ['2026-11-23','2025-11-21',None,'2023-11-23'])
            item, = payload['items']
            self.assertEqual(item['market_cap'], '9007199254740993')
            self.assertEqual((item['close'], item['sma120']), (150, 60.5))
            self.assertEqual(item['history'], [[3]*len(METRICS), None, [1]*len(METRICS)])
            with closing(sqlite3.connect(root / 'catalog.sqlite')) as db, db:
                db.execute('UPDATE series SET quality_json=?', [json.dumps({
                    'quality_version': 2, 'missing_sessions': ['2026-11-12']})])
            updated, _, new_summary = build_publication(root)
            self.assertNotEqual(summary['version'], new_summary['version'])
            self.assertIsNone(json.loads(updated[0].read())['items'][0]['sma120'])
