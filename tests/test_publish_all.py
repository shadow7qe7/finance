from contextlib import nullcontext, redirect_stdout
from datetime import date
from io import StringIO
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch
from uuid import uuid4

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from kr_market_data import fundamentals, publish_check, publish_prices
from kr_market_data.etf_holdings_storage import HoldingsStore
from kr_market_data.investor_flows import FlowStore, LABELS, METRICS
from kr_market_data.storage import Store


class PublishAllTests(unittest.TestCase):
    day = '2026-11-27'

    def setUp(self):
        self.root = Path('.test-tmp', uuid4().hex).resolve()
        self.root.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, self.root)
        self.prices = Store(self.root)
        self.flows = FlowStore(self.root)
        self.etfs = HoldingsStore(self.root)
        for store in (self.prices, self.flows, self.etfs):
            self.addCleanup(store.db.close)
        records = [('KOSPI', '005930'), ('KOSDAQ', '000001'), ('ETF', '069500')]
        self.prices.snapshot(self.day, [dict(market=m, ticker=t) for m, t in records])
        for market, ticker in records:
            bars = pd.DataFrame([dict(ticker=ticker, date=pd.Timestamp(self.day), close=100)])
            for basis in (('etf_provider',) if market == 'ETF' else ('raw', 'adjusted')):
                self.prices.save(bars, ticker, market, basis, self.day, self.day, {})
            if market == 'ETF':
                self.etfs.save(ticker, self.day, [])
                continue
            frame = pd.DataFrame([dict(ticker=ticker, investor=i, market=market, date=self.day,
                                       name=ticker, **dict.fromkeys(METRICS, 0)) for i in LABELS])
            self.flows.save(frame, self.day, market)
            self.flows.attempt(self.day, market, 'success')
            row = dict(ticker=ticker, date=date.fromisoformat(self.day), market=market, name=ticker,
                       **dict.fromkeys(fundamentals.FIELDS.values(), 1))
            table = pa.Table.from_pylist([row], schema=fundamentals.SCHEMA)
            folder = self.root / 'fundamentals' / market
            folder.mkdir(parents=True)
            pq.write_table(table.replace_schema_metadata(fundamentals.partition_metadata(self.day, market)),
                           folder / (self.day + '.parquet'))
        self.enterContext(patch.object(publish_check, 'latest_candidate', return_value=self.day))
        self.log = self.enterContext(redirect_stdout(StringIO()))
        self.connect = self.enterContext(patch.object(publish_prices, 'connect'))

    def run_publish(self, **kwargs):
        return publish_prices.publish_all(self.root, 'test', {}, **kwargs)

    def test_check_and_real_dry_run_do_not_contact_r2(self):
        self.assertTrue(self.run_publish(check_only=True)['ready'])
        result = self.run_publish(dry_run=True)
        self.assertEqual(list(result), ['prices', 'investor-flows', 'etf-holdings', 'fundamentals'])
        for summary in result.values():
            self.assertEqual(summary['as_of'], self.day)
        self.connect.assert_not_called()

    def test_partial_and_failed_collections_stop_before_any_upload(self):
        self.prices.attempt('005930', 'KOSPI', 'adjusted', self.day, self.day, 'failed')
        self.flows.attempt(self.day, 'KOSDAQ', 'running')
        self.etfs.failed('069500', self.day)
        (self.root / 'fundamentals' / 'KOSPI' / (self.day + '.parquet')).unlink()
        with self.assertRaisesRegex(ValueError, '미완료'):
            self.run_publish()
        for dataset, _, _ in publish_check.CHECKS:
            self.assertIn('[미완료] '+dataset, self.log.getvalue())
        self.connect.assert_not_called()

    def test_all_phases_share_lock_and_stop_on_first_error(self):
        with patch.object(publish_prices, 'publication_lock', return_value=nullcontext()) as lock:
            with patch.object(publish_prices, 'publish_and_prune', side_effect=[{}, OSError('중단')]) as upload:
                with self.assertRaisesRegex(ValueError, 'publish-investor-flows.*완료 단계 prices'):
                    self.run_publish()
            self.assertEqual([c.kwargs['prefix'] for c in upload.call_args_list], ['prices/v1/', 'investor-flows/v1/'])
            lock.assert_called_once_with(self.connect.return_value, self.root, 'test')

    def test_older_local_maximum_requires_external_calendar(self):
        config = dict(request_interval_seconds=1, request_timeout_seconds=10, retry_attempts=1)
        with patch.object(publish_check, 'latest_candidate', return_value='2026-11-30'), \
             patch('kr_market_data.collector.latest_candidate', return_value='2026-11-30'), \
             patch.object(publish_check, 'ensure_krx_credentials'), patch.object(publish_check, 'PykrxProvider') as provider:
            provider.return_value.calendar.return_value = pd.DatetimeIndex([self.day])
            self.assertEqual(publish_check.target_day(self.root, config), self.day)
            provider.return_value.calendar.return_value = pd.DatetimeIndex([self.day, '2026-11-30'])
            self.assertFalse(publish_check.check_collections(self.root, config))
