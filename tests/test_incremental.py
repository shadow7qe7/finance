import contextlib
import io
import json
import unittest

import pandas as pd

from kr_market_data.issues import auto_review, sync_all
from kr_market_data.lifecycle import expected_sessions
from kr_market_data.review import recheck, load_for_analysis
from kr_market_data.storage import ValidationError
import test_collection


class IncrementalTests(unittest.TestCase):
    setUp = test_collection.DataTests.setUp
    tearDown = test_collection.DataTests.tearDown
    collect = test_collection.DataTests.collect

    def auto(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return auto_review(self.store, self.provider, self.config)

    def seed_anomaly(self):
        original = self.provider.bars
        def response(s, e, t, m, b):
            f = original(s, e, t, m, b)
            if pd.Timestamp('2024-01-02') in f.index:
                f.loc[pd.Timestamp('2024-01-02')] = [0, 0, 0, 100, 20]
            return f
        self.provider.bars = response
        self.collect('2024-01-10')
        return original

    def test_adjustment_change_refetches_whole_history(self):
        self.collect('2024-01-10')
        original = self.provider.bars
        def split(s, e, t, m, b):
            f = original(s, e, t, m, b)
            return f / 2 if b == 'adjusted' else f
        self.provider.bars = split
        self.provider.calls.clear()
        result = self.collect('2024-01-11')
        self.assertEqual(result['adjustment_fallbacks'], 2)
        self.assertEqual(result['failed'], 0)
        row = self.store.previous('005930', 'KOSPI', 'adjusted')
        frame = pd.read_parquet(self.store.root / row['path'])
        self.assertTrue((frame.close == 50).all())
        self.assertEqual(frame.date.min(), pd.Timestamp('2024-01-02'))
        self.assertEqual([c[0] for c in self.provider.calls if c[2:] == ('005930', 'adjusted')], ['20240108', '20240102'])

    def test_volume_revision_updates_overlap_without_full_history(self):
        self.collect('2024-01-10')
        original = self.provider.bars
        def revised(s, e, t, m, b):
            f = original(s, e, t, m, b)
            if b == 'adjusted':
                f.loc[pd.Timestamp('2024-01-10'), '거래량'] = 348
            return f
        self.provider.bars = revised
        self.provider.calls.clear()
        result = self.collect('2024-01-11')
        self.assertEqual(result['adjustment_fallbacks'], 0)
        self.assertEqual(result['full_refresh'], 0)
        self.assertEqual(result['incremental'], 5)
        self.assertEqual([c[0] for c in self.provider.calls if c[2:] == ('005930', 'adjusted')], ['20240108'])
        row = self.store.previous('005930', 'KOSPI', 'adjusted')
        saved = pd.read_parquet(self.store.root / row['path']).set_index('date')
        self.assertEqual(saved.loc['2024-01-10', 'volume'], 348)
        self.assertEqual(saved.loc['2024-01-02', 'volume'], 20)
        self.assertEqual(saved.index.max(), pd.Timestamp('2024-01-11'))
        quality = json.loads(row['quality_json'])
        self.assertEqual(quality['last_full_refresh_end'], '2024-01-10')
        self.assertEqual(quality['adjusted_overlap_check']['volume_changed_dates'], ['2024-01-10'])

    def test_one_won_price_revision_still_requires_full_refresh(self):
        self.collect('2024-01-10')
        original = self.provider.bars
        def revised(s, e, t, m, b):
            f = original(s, e, t, m, b)
            if b == 'adjusted':
                f['고가'] += 1
            return f
        self.provider.bars = revised
        result = self.collect('2024-01-11')
        self.assertEqual(result['adjustment_fallbacks'], 2)
        row = self.store.previous('005930', 'KOSPI', 'adjusted')
        self.assertTrue((pd.read_parquet(self.store.root / row['path']).high == 111).all())
        check = json.loads(row['quality_json'])['adjusted_overlap_check']
        self.assertEqual(check['reason'], 'price_changed')
        self.assertEqual(check['price_changed_fields'], ['high'])

    def test_short_window_expands_to_saved_trading_sessions(self):
        self.collect('2024-01-08')  # Monday: a two-calendar-day overlap has only one session.
        self.provider.calls.clear()
        result = self.collect('2024-01-09')
        self.assertEqual(result['adjustment_fallbacks'], 0)
        self.assertEqual(result['full_refresh'], 0)
        self.assertEqual([c[0] for c in self.provider.calls if c[2:] == ('005930', 'adjusted')], ['20240104'])
        self.assertEqual([c[0] for c in self.provider.calls if c[2:] == ('005930', 'raw')], ['20240106'])

    def test_long_suspension_does_not_expand_into_years_of_history(self):
        self.collect('2024-01-10')
        original = self.provider.bars
        def suspended(s, e, t, m, b):
            f = original(s, e, t, m, b)
            f.loc[f.index > pd.Timestamp('2024-01-10'), '거래량'] = 0
            return f
        self.provider.bars = suspended
        self.collect('2024-05-10', force=True)
        self.provider.calls.clear()
        result = self.collect('2024-05-13')
        self.assertEqual(result['adjustment_fallbacks'], 2)
        self.assertEqual([c[0] for c in self.provider.calls if c[2:] == ('005930', 'adjusted')], ['20240508', '20240102'])
        q = json.loads(self.store.previous('005930', 'KOSPI', 'adjusted')['quality_json'])
        self.assertEqual(q['adjusted_overlap_check']['reason'], 'insufficient_sessions')

    def test_legacy_files_without_flag_column_update_without_full_download(self):
        self.collect('2024-01-10')
        for row in self.store.db.execute('SELECT * FROM series').fetchall():
            f = pd.read_parquet(self.store.root / row['path'])
            f.loc[0, ['open','high','low']] = 0
            f = f.drop(columns=['missing_ohl_with_volume'])
            q = json.loads(row['quality_json'])
            q.pop('missing_ohl_with_volume_dates', None)
            self.store.save(f, row['ticker'], row['market'], row['basis'], row['request_start'], row['request_end'], q)
        loaded = load_for_analysis(self.store, '005930', 'KOSPI', 'raw')
        self.assertFalse(loaded.iloc[0].quality_usable)
        self.provider.calls.clear()
        result = self.collect('2024-01-11')
        self.assertEqual(result['failed'], 0)
        self.assertEqual(result['incremental'], 5)
        self.assertEqual(result['full_refresh'], 0)
        self.assertTrue(all(c[0] == '20240108' for c in self.provider.calls))
        row = self.store.previous('005930','KOSPI','raw')
        saved = pd.read_parquet(self.store.root / row['path'])
        self.assertTrue(saved.iloc[0].missing_ohl_with_volume)
        self.assertFalse(saved.iloc[0].tradable)
        self.assertEqual(saved.iloc[0].close, 100)
        self.assertFalse(saved.missing_ohl_with_volume.isna().any())

    def test_insufficient_overlap_falls_back_and_failed_full_retains_old(self):
        self.collect('2024-01-10')
        before = dict(self.store.previous('005930', 'KOSPI', 'adjusted'))
        original = self.provider.bars
        def incomplete(s, e, t, m, b):
            f = original(s, e, t, m, b)
            if b == 'adjusted':
                return f.iloc[-1:]
            return f
        self.provider.bars = incomplete
        result = self.collect('2024-01-11')
        self.assertEqual(result['adjustment_fallbacks'], 2)
        self.assertEqual(result['failed'], 2)
        self.assertEqual(before, dict(self.store.previous('005930', 'KOSPI', 'adjusted')))

    def test_raw_dropped_overlap_preserves_previous(self):
        self.collect('2024-01-10')
        before = dict(self.store.previous('005930', 'KOSPI', 'raw'))
        original = self.provider.bars
        self.provider.bars = lambda s,e,t,m,b: original(s,e,t,m,b).iloc[1:]
        self.collect('2024-01-11')
        self.assertEqual(before, dict(self.store.previous('005930', 'KOSPI', 'raw')))

    def test_older_end_never_rolls_catalog_back_even_force(self):
        self.collect('2024-01-10')
        before = [dict(r) for r in self.store.db.execute('SELECT * FROM series')]
        self.provider.calls.clear()
        self.assertEqual(self.collect('2024-01-09', force=True)['skipped'], 5)
        self.assertEqual(self.provider.calls, [])
        self.assertEqual(before, [dict(r) for r in self.store.db.execute('SELECT * FROM series')])

    def test_periodic_budget_and_anchor_survive_incremental_updates(self):
        self.collect('2024-01-10')
        self.config.update(full_refresh_interval_days=2, max_periodic_refresh_per_run=1)
        self.collect('2024-01-11')
        q = json.loads(self.store.previous('005930', 'KOSPI', 'raw')['quality_json'])
        self.assertEqual(q['last_full_refresh_end'], '2024-01-10')
        result = self.collect('2024-01-12')
        self.assertEqual(result['periodic_refresh'], 1)
        self.assertEqual(result['periodic_deferred'], 4)
        result = self.collect('2024-01-12')
        self.assertEqual(result['periodic_refresh'], 1)
        self.assertEqual(result['periodic_deferred'], 3)

    def test_new_listing_prioritized_and_names_not_requested(self):
        self.collect('2024-01-10')
        self.provider.tickers = lambda d,m: ['005930', '000001'] if m == 'KOSPI' else [{'KOSDAQ':'035900','ETF':'069500'}[m]]
        self.provider.name = lambda *a: self.fail('per-ticker name lookup')
        self.provider.calls.clear()
        self.collect('2024-01-11')
        self.assertEqual(self.provider.calls[0][2], '000001')
        self.assertEqual(self.provider.calls[0][0], '20240102')

    def test_verified_initial_listing_bounds_both_bases_and_resume(self):
        from unittest.mock import Mock
        self.provider.listing_dates = Mock(side_effect=lambda market: {'005930':'2024-01-08'} if market=='KOSPI' else {})
        r=self.collect('2024-01-10')
        self.assertEqual(r['failed'],0)
        self.assertEqual([c[0] for c in self.provider.calls if c[2]=='005930'],['20240108','20240108'])
        prior=self.store.previous('005930','KOSPI','adjusted')
        self.assertEqual(prior['request_start'],'2024-01-02')
        self.assertFalse(json.loads(prior['quality_json'])['reference_unavailable'])
        self.provider.calls.clear();self.provider.listing_dates.reset_mock()
        self.collect('2024-01-11')
        self.provider.listing_dates.assert_not_called()
        self.assertEqual([c[0] for c in self.provider.calls if c[2:] == ('005930','adjusted')],['20240108'])
        self.provider.calls.clear();self.collect('2024-01-12',force=True)
        self.assertEqual([c[0] for c in self.provider.calls if c[2]=='005930'],['20240102','20240102'])

    def test_listing_hints_fail_closed_and_existing_history_is_never_clipped(self):
        self.provider.listing_dates=lambda market: {'005930':'2099-01-01','035900':'2024-01-06','069500':'invalid'}
        self.collect('2024-01-10')
        self.assertTrue(all(c[0]=='20240102' for c in self.provider.calls))
        self.provider.calls.clear()
        self.provider.listing_dates=lambda market: {'005930':'2024-01-09'}
        self.config.update(full_refresh_interval_days=1,max_periodic_refresh_per_run=10)
        self.collect('2024-01-11')
        self.assertTrue(all(c[0]=='20240102' for c in self.provider.calls))

    def test_listing_metadata_failure_falls_back_and_earlier_snapshot_blocks_hint(self):
        def failed(market):raise RuntimeError('not available')
        self.provider.listing_dates=failed
        self.collect('2024-01-10')
        self.assertTrue(all(c[0]=='20240102' for c in self.provider.calls))
        self.store.snapshot('2024-01-03',[dict(ticker='000001',market='KOSDAQ',name='older'),
            dict(ticker='005930',market='KOSPI',name='stock'),dict(ticker='069500',market='ETF',name='fund')])
        self.provider.tickers=lambda d,m:[{'KOSPI':'000001','KOSDAQ':'035900','ETF':'069500'}[m]]
        self.provider.listing_dates=lambda market:{'000001':'2024-01-08'}
        self.provider.calls.clear();self.collect('2024-01-11')
        self.assertTrue(all(c[0]=='20240102' for c in self.provider.calls if c[2]=='000001'))

    def test_missing_listing_day_remains_flagged_after_incremental(self):
        self.provider.listing_dates=lambda market:{'005930':'2024-01-08'} if market=='KOSPI' else {}
        original=self.provider.bars
        def missing(s,e,t,m,b):
            f=original(s,e,t,m,b)
            return f.drop(pd.Timestamp('2024-01-08'),errors='ignore') if t=='005930' else f
        self.provider.bars=missing
        self.collect('2024-01-10');self.collect('2024-01-11')
        q=json.loads(self.store.previous('005930','KOSPI','raw')['quality_json'])
        self.assertIn('2024-01-08',q['missing_sessions'])

    def test_known_anomaly_survives_new_file_hash_without_rechecking(self):
        self.seed_anomaly()
        self.assertEqual(self.auto()['issues'].get('known'), 5)
        before = self.store.previous('005930','KOSPI','raw')['sha256']
        self.collect('2024-01-11')
        self.assertNotEqual(before, self.store.previous('005930','KOSPI','raw')['sha256'])
        self.assertEqual(self.auto()['requests'], 0)
        self.assertEqual(sync_all(self.store)['known'], 5)

    def test_legacy_checks_imported_without_ledger(self):
        self.seed_anomaly()
        with contextlib.redirect_stdout(io.StringIO()):
            recheck(self.store, self.provider)
        with self.store.db:
            self.store.db.execute('DELETE FROM quality_issues')
        self.assertEqual(sync_all(self.store)['known'], 5)
        self.assertEqual(self.auto()['requests'], 0)

    def test_failed_auto_checks_have_cooldown_and_stop_after_retry(self):
        self.seed_anomaly()
        self.provider.bars = lambda *a: pd.DataFrame()
        first = self.auto()
        self.assertEqual(first['failed'], 5)
        self.assertEqual(first['issues']['retry_wait'], 5)
        self.assertEqual(self.auto()['requests'], 0)
        with self.store.db:
            self.store.db.execute("UPDATE quality_issues SET retry_after='2000-01-01'")
        self.assertEqual(self.auto()['issues']['deferred'], 5)
        self.assertEqual(self.auto()['requests'], 0)

    def test_auto_correction_repaired_under_budget_then_resumes(self):
        original = self.seed_anomaly()
        self.provider.bars = original
        self.config['auto_repair_max_securities'] = 1
        first = self.auto()
        self.assertEqual(len(first['repairs']), 1)
        self.assertGreater(first['issues'].get('resolved', 0), 0)
        # Candidates outside today's budget survive the next immutable version.
        self.collect('2024-01-11')
        second = self.auto()
        self.assertEqual(second['requests'], 0)
        self.assertGreater(second['repairs'][0]['repaired_clean'], 0)

    def test_verified_unlisted_intervals_only_removed(self):
        days = pd.to_datetime(['2016-05-04','2016-05-06','2024-03-12','2024-03-13'])
        self.assertEqual(expected_sessions(days, '036220').tolist(), [days[0],days[3]])
        days = pd.to_datetime(['2017-02-21','2023-01-18','2023-01-19'])
        self.assertEqual(expected_sessions(days, '198940').tolist(), days.tolist())

    def test_current_listing_loader_separates_prior_lifecycle(self):
        self.collect('2024-01-10')
        row = self.store.previous('005930','KOSPI','raw')
        frame = pd.read_parquet(self.store.root / row['path'])
        q = json.loads(row['quality_json'])
        q['missing_sessions'] = ['2017-02-21']
        self.store.save(frame, '198940', 'KOSDAQ', 'raw', '2010-01-01', '2024-01-10', q)
        current = load_for_analysis(self.store, '198940', 'KOSDAQ', 'raw')
        self.assertTrue((current.listing_segment == 'current_listing').all())
        with self.assertRaises(ValidationError):
            load_for_analysis(self.store, '198940', 'KOSDAQ', 'raw', segment='prior')
