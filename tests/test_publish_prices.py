import io
import json
import unittest
from hashlib import sha256
from pathlib import Path
from uuid import uuid4
import shutil
from unittest.mock import Mock, patch

from kr_market_data import publish_prices as publisher

try:
    from botocore.exceptions import ClientError
except ImportError:
    ClientError = None


@unittest.skipUnless(ClientError, 'R2 선택 의존성 필요')
class PricePublicationTests(unittest.TestCase):
    def setUp(self):
        self.objects = {}
        self.client = Mock()
        self.client.get_object.side_effect = self.get_object
        self.client.put_object.side_effect = self.put_object
        self.client.delete_objects.side_effect = self.delete_objects
        self.client.get_paginator.return_value.paginate.side_effect = lambda **kwargs: [
            {'Contents': [{'Key': k, 'Size': len(v)} for k, v in self.objects.items()]}]
        self.asset = publisher.metadata_asset('securities', {'items': []})
        self.index = publisher.encode({'as_of': '2026-11-19', 'securities': self.asset.key})
        self.old_price = publisher.PREFIX + 'bars/KOSPI/005930/raw/' + 'a'*32 + '.parquet'

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            raise ClientError({'Error': {'Code': 'NoSuchKey'}}, 'GetObject')
        value = self.objects[Key]
        return {'Body': io.BytesIO(value), 'ETag': sha256(value).hexdigest()}

    def put_object(self, Bucket, Key, Body, **kwargs):
        if Key in (publisher.INDEX, publisher.WRITER):
            current = self.objects.get(Key)
            if current is None:
                self.assertEqual(kwargs['IfNoneMatch'], '*')
            elif kwargs.get('IfMatch') != sha256(current).hexdigest():
                raise ClientError({'Error': {'Code': 'PreconditionFailed'}}, 'PutObject')
        self.objects[Key] = Body
        return {'ETag': sha256(Body).hexdigest()}

    def delete_objects(self, Bucket, Delete):
        self.assertLessEqual(len(Delete['Objects']), 1000)
        for obj in Delete['Objects']:
            del self.objects[obj['Key']]
        return {}

    def publish(self):
        plan = ([self.asset], self.index, {'securities': 1, 'as_of': '2026-11-19'})
        with patch.object(publisher, 'build_publication', return_value=plan):
            return publisher.publish_and_prune(self.client, '.', 'test')

    def test_unpublished_then_idempotent(self):
        self.assertEqual(self.publish()['uploaded'], 1)
        self.assertEqual(self.objects[publisher.INDEX], self.index)
        self.client.put_object.reset_mock()
        self.assertFalse(self.publish()['catalog_updated'])
        self.client.put_object.assert_not_called()

    def test_failure_and_resume(self):
        previous = b'{"as_of":"2026-11-18"}'
        self.objects[publisher.INDEX] = previous
        self.objects[self.old_price] = b'previous'
        self.client.put_object.side_effect = OSError('upload interrupted')
        with self.assertRaises(OSError):
            self.publish()
        self.assertEqual(self.objects[publisher.INDEX], previous)
        self.client.delete_objects.assert_not_called()
        self.client.put_object.side_effect = self.put_object
        self.assertTrue(self.publish()['catalog_updated'])

    def test_concurrent_publication_preserved(self):
        self.objects[publisher.INDEX] = b'{"as_of":"2026-11-18"}'
        competing = b'{"as_of":"2026-11-20"}'
        def race(**kwargs):
            if kwargs['Key'] == publisher.INDEX:
                self.objects[publisher.INDEX] = competing
            self.put_object(**kwargs)
        self.client.put_object.side_effect = race
        with self.assertRaises(ClientError):
            self.publish()
        self.assertEqual(self.objects[publisher.INDEX], competing)
        self.client.delete_objects.assert_not_called()

    def test_prune_only_generated_keys_after_publication(self):
        protected = ['status.json', '005930/raw/old.parquet', publisher.WRITER,
                     publisher.PREFIX + 'bars/manual.parquet', publisher.PREFIX + 'catalog/notes.json']
        self.objects.update(dict.fromkeys(protected, b'keep'))
        old_keys = [publisher.PREFIX + f'bars/KOSDAQ/000020/raw/{n:032x}.parquet' for n in range(1001)]
        old_keys.append(publisher.metadata_asset('00', {}).key)
        self.objects.update(dict.fromkeys(old_keys, b'old'))
        result = self.publish()
        self.assertEqual(result['deleted'], len(old_keys))
        self.assertEqual(result['deleted_bytes'], len(old_keys)*3)
        self.assertEqual(set(self.objects), {*protected, publisher.INDEX, self.asset.key})
        self.assertEqual(self.client.delete_objects.call_count, 2)

    def test_partial_delete_failure_retried_with_identical_index(self):
        self.objects[self.old_price] = b'old'
        self.client.delete_objects.side_effect = lambda **kwargs: {'Errors': [{'Code': 'InternalError'}]}
        with self.assertRaisesRegex(ValueError, '정리 미완료'):
            self.publish()
        self.assertEqual(self.objects[publisher.INDEX], self.index)
        self.client.delete_objects.side_effect = self.delete_objects
        result = self.publish()
        self.assertFalse(result['catalog_updated'])
        self.assertEqual(result['deleted'], 1)

    def test_other_writer_blocked_and_same_workspace_can_resume(self):
        workspace = Path('.test-tmp') / uuid4().hex
        workspace.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, workspace)
        other = workspace / 'other' / 'data'
        original = workspace / 'data'
        with publisher.publication_lock(self.client, original, 'test'):
            abandoned = self.objects[publisher.WRITER]
            with self.assertRaisesRegex(ValueError, '다른 작업 공간'):
                with publisher.publication_lock(self.client, other, 'test'):
                    self.fail('두 게시자가 동시에 실행됨')
        self.objects[publisher.WRITER] = abandoned
        with publisher.publication_lock(self.client, original, 'test'):
            self.assertNotEqual(self.objects[publisher.WRITER], abandoned)
        self.assertEqual(self.objects[publisher.WRITER], b'{}')

    def test_daily_publications_keep_history_and_partially_replaced_etf_batches(self):
        import pandas as pd
        from kr_market_data.etf_holdings_storage import HoldingsStore
        from kr_market_data.investor_flows import FlowStore
        from kr_market_data.publish_history import HISTORY

        root = Path('.test-tmp') / uuid4().hex
        root.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, root)
        etfs, flows = HoldingsStore(root), FlowStore(root)
        self.addCleanup(etfs.db.close)
        self.addCleanup(flows.db.close)

        def run(dataset):
            prefix, builder, managed = HISTORY[dataset]
            return publisher.publish_and_prune(self.client, root, 'test', prefix=prefix,
                                               builder=builder, managed=managed)

        def entries(dataset, day):
            index = json.loads(self.objects[f'{dataset}/v1/index.json'])
            return json.loads(self.objects[index['days'][day]])

        first, second = '2026-01-02', '2026-01-05'
        item = dict(code='005930', name='삼성전자', quantity='3', amount=None, market_value=None, weight='10')
        etfs.save('069500', first, [item])
        etfs.save('0000D0', first, [])
        etfs.flush()
        etfs.save('069500', second, [item])  # pending in SQLite
        run('etf-holdings')
        original = entries('etf-holdings', first)['069500']['key']
        self.assertEqual(entries('etf-holdings', first)['0000D0']['key'], original)
        pending = entries('etf-holdings', second)['069500']['key']
        etfs.flush()
        etfs.save('069500', first, [dict(item, weight='12')])
        etfs.flush()
        run('etf-holdings')
        self.assertIn(original, self.objects)
        self.assertNotIn(pending, self.objects)
        self.assertNotEqual(entries('etf-holdings', first)['069500']['key'], original)
        etfs.save('0000D0', first, [item])
        etfs.flush()
        run('etf-holdings')
        self.assertNotIn(original, self.objects)
        self.assertEqual(run('etf-holdings')['uploaded'], 0)

        from kr_market_data.investor_flows import METRICS
        frame = pd.DataFrame([dict(ticker='005930', investor='8000', market='KOSPI', name='삼성전자',
                                   **{metric: 0 for metric in METRICS})])
        for day in (first, second):
            flows.save(frame.assign(date=day), day, 'KOSPI')
        run('investor-flows')
        old = entries('investor-flows', first)['KOSPI']['key']
        preserved = entries('investor-flows', second)['KOSPI']['key']
        month_key = json.loads(self.objects['investor-flows/v1/index.json'])['portfolio_months']['2026-01']
        flows.save(frame.assign(date=first, buy_value=123, net_value=123), first, 'KOSPI')
        run('investor-flows')
        self.assertNotIn(old, self.objects)
        self.assertIn(preserved, self.objects)
        self.assertNotIn(month_key, self.objects)
        self.assertIn(entries('etf-holdings', first)['069500']['key'], self.objects)
        flows.db.execute('DELETE FROM partitions WHERE date=?', (first,))
        flows.db.commit()
        with self.assertRaisesRegex(ValueError, '거래일'):
            run('investor-flows')
        self.assertIn(entries('investor-flows', first)['KOSPI']['key'], self.objects)
