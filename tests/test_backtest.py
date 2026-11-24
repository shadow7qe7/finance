import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
import io
from email.message import Message
from unittest.mock import Mock
from unittest.mock import patch
import numpy as np
import pandas as pd

from kr_market_data.backtest.schema import request, settings, DEFAULT_STRATEGY
from kr_market_data.backtest.data import Dataset, snapshots, load
from kr_market_data.backtest.engine import simulate, run, Cancelled
from kr_market_data.backtest.indicators import signals, series, average
from kr_market_data.backtest import execute
from kr_market_data.backtest.jobs import Jobs
from kr_market_data.backtest.optimize import optimize
from kr_market_data.storage import Store, normalize_bars


def fixture(n=400):
    dates = pd.bdate_range('2020-01-01', periods=n)
    close = 100+np.sin(np.arange(n)*.3)*15+np.arange(n)*.02
    return Dataset(pd.DataFrame(dict(date=dates, open=close*.99, high=close+2, low=close-2, close=close, volume=100, tradable=True)))


def config(data, kind='ma_cross', start=40):
    return settings(dict(start=data.dates[start], end=data.dates[-1], initial=10000,
                         strategy={**DEFAULT_STRATEGY, 'kind':kind, 'fast':3, 'slow':8}))


class EngineTests(unittest.TestCase):
    def test_independent_rsi_entry_and_ma_exit(self):
        data = fixture(9)
        data.open[:] = 100
        data.close[:] = [110,105,100,95,90,100,110,105,100]
        cfg = settings(dict(start=data.dates[2], end=data.dates[-1], initial=1000, strategy={
            'kind':'rsi', 'trigger':'level', 'rsi_period':2, 'lower':30,
            'buyRule':{'op':'le','split':True,'days':2,'percent':50},
            'sell_kind':'price_ma','sell_period':2,'sell_trigger':'cross',
            'sellRule':{'split':True,'percent':10}}))
        result = run(data, cfg)
        self.assertEqual([(t['date'],t['side'],t['percent'],t['units']) for t in result['trades']],
                         [(data.dates[4],'buy',50,5), (data.dates[8],'sell',100,5)])
        self.assertEqual(result['benchmark']['metrics']['trades'], 1)

    def test_level_short_cashflow_and_partial_cover(self):
        data = fixture(7)
        data.open[:] = [100, 100, 100, 80, 80, 80, 80]
        data.close[:] = [120, 110, 80, 80, 80, 80, 80]
        cfg = settings(dict(start=data.dates[0], end=data.dates[-1], initial=1000, strategy={
            'kind':'price_level', 'account':'short', 'sellRule':{'value':120},
            'buyRule':{'value':80, 'split':True, 'days':2, 'percent':50, 'repeat':'interval'}}))
        result = run(data, cfg)
        self.assertEqual([t['action'] for t in result['trades']], ['short','cover','cover'])
        self.assertEqual(result['position']['units'], -2.5)
        self.assertEqual(result['position']['cash'], 1400)
        self.assertEqual(result['metrics']['final'], 1200)
        self.assertEqual(result['metrics']['closed_trades'], 0)

    def test_buy_hold_next_open_and_end_unliquidated(self):
        data=fixture(5);data.open[:]=100;data.close[:]=[100,110,120,130,140]
        s=config(data,'hold',0)
        result=run(data,s)
        self.assertEqual(result['trades'][0]['signal_date'],data.dates[0])
        self.assertEqual(result['trades'][0]['date'],data.dates[1])
        self.assertAlmostEqual(result['metrics']['final'],14000)
        self.assertEqual(result['metrics']['closed_trades'],0)
        self.assertTrue(result['metrics']['open_position'])
        self.assertIsNone(result['metrics']['win_rate_pct'])
        self.assertIsNone(result['metrics']['cagr_pct'])
        json.dumps(result,allow_nan=False)

    def test_round_trip_fee_slippage_hand_calculation(self):
        data=fixture(5);data.open[:]=100;data.close[:]=100
        s=config(data,start=0);s['costs']=dict(buy_fee=1,sell_fee=2,sell_tax=3,slippage=1)
        with patch('kr_market_data.backtest.engine.signals',return_value=(np.array([1,0,-1,0,0]),np.ones(5,dtype=bool))):
            r=simulate(data,s)
        units=10000/(101*1.01)
        final=units*99*.95
        self.assertAlmostEqual(r['metrics']['final'],final)
        self.assertAlmostEqual(r['metrics']['total_cost'],10000-final)
        self.assertEqual(r['metrics']['closed_trades'],1)
        self.assertEqual(r['position']['cash'],r['metrics']['final'])
        self.assertFalse(r['metrics']['open_position'])

    def test_no_trades_and_missing_price_are_not_fabricated(self):
        data=fixture(60);data.close[:]=100;data.open[:]=100
        result=simulate(data,config(data))
        self.assertEqual(result['metrics']['trades'],0)
        self.assertEqual(result['metrics']['return_pct'],0)
        data.close[45]=np.nan
        with self.assertRaisesRegex(ValueError,'평가 가격'):
            simulate(data,config(data))

    def test_untradable_orders_cancel_and_final_signal_unfilled(self):
        data=fixture(4);data.tradable[1]=False
        r=simulate(data,config(data,'hold',0))
        self.assertEqual(r['trades'],[])
        self.assertEqual(r['orders'][0]['status'],'cancelled')
        with patch('kr_market_data.backtest.engine.signals',return_value=(np.array([0,0,0,1]),np.ones(4,dtype=bool))):
            r=simulate(data,config(data,start=0))
        self.assertEqual(r['orders'][0]['status'],'unfilled')

    def test_insufficient_warmup_and_cancel(self):
        data=fixture()
        with self.assertRaisesRegex(ValueError,'준비 자료'):
            simulate(data,config(data,start=1))
        event=threading.Event();event.set()
        with self.assertRaises(Cancelled):
            simulate(data,config(data),event)

    def test_future_changes_do_not_change_past_signals(self):
        data=fixture();other=fixture();other.close[200:]*=3;other.frame.loc[200:,'close']*=3
        for kind in ['ma_cross','price_ma','rsi']:
            for method in ['sma','ema']:
                s={**DEFAULT_STRATEGY,'kind':kind,'method':method}
                np.testing.assert_array_equal(signals(data,s)[0][:200],signals(other,s)[0][:200])

    def test_weekly_completion_and_future_prices(self):
        data=fixture(80);values=series(data,'ma',2,timeframe='weekly')
        thursday=next(i for i in range(20,40) if data.frame.date.iloc[i].weekday()==3)
        other=fixture(80);other.close[thursday+1:]*=2;other.frame.loc[thursday+1:,'close']*=2
        np.testing.assert_allclose(values[:thursday+1],series(other,'ma',2,timeframe='weekly')[:thursday+1],equal_nan=True)
        self.assertEqual(values[thursday],values[thursday-1])
        self.assertNotEqual(values[thursday],values[thursday+1])

    def test_sma_seeded_ema_wilder_and_scale(self):
        np.testing.assert_allclose(average(np.array([1,2,3,4,5.]),3,'ema'),[np.nan,np.nan,2,3,4],equal_nan=True)
        data=fixture();s=config(data)
        r=simulate(data,s);r2=simulate(data,{**s,'initial':s['initial']*2})
        self.assertAlmostEqual(r['metrics']['return_pct'],r2['metrics']['return_pct'])
        self.assertAlmostEqual(r['metrics']['final']*2,r2['metrics']['final'])


class ContractTests(unittest.TestCase):
    def spec(self):
        data=fixture()
        return dict(settings=config(data),targets=[dict(ticker='005930',market='KOSPI')])

    def test_input_bounds_and_enum(self):
        for mutation in [dict(targets=[]),dict(targets=[dict(ticker='../bad',market='KOSPI')]),dict(mode='exec')]:
            with self.assertRaises(ValueError):request({**self.spec(),**mutation})
        for val in [float('nan'),True,-1,1e13]:
            s=self.spec();s['settings']['initial']=val
            with self.assertRaises(ValueError):request(s)
        s=self.spec();s['settings']['start']='2020-02-31'
        with self.assertRaises(ValueError):request(s)

    def test_store_readonly_frozen_version_hash_and_quality(self):
        with tempfile.TemporaryDirectory() as temp:
            store=Store(temp);data=fixture(100)
            f=data.frame.set_index('date').rename(columns={'open':'시가','high':'고가','low':'저가','close':'종가','volume':'거래량'})
            f=normalize_bars(f,'005930','KOSPI','adjusted',data.dates[0],data.dates[-1])
            q=dict(quality_version=2,missing_sessions=[],reference_unavailable=False)
            store.save(f,'005930','KOSPI','adjusted',data.dates[0],data.dates[-1],q)
            target=dict(ticker='005930',market='KOSPI')
            frozen=snapshots(temp,[target]);old=load(frozen,target)
            store.save(f,'005930','KOSPI','adjusted',data.dates[0],data.dates[-1],{**q,'missing_sessions':[data.dates[10]]})
            self.assertEqual(load(frozen,target).metadata,old.metadata)
            with self.assertRaisesRegex(ValueError,'검토'):
                load(snapshots(temp,[target]),target)
            path=Path(temp)/old.metadata['path'];path.write_bytes(b'corrupt')
            with self.assertRaisesRegex(ValueError,'해시'):load(frozen,target)
            store.db.close()

    def test_comparison_does_not_silently_use_different_start_dates(self):
        full=fixture(100)
        late=Dataset(full.frame.iloc[42:].reset_index(drop=True))
        value=dict(settings=config(full,'hold',40),targets=[dict(ticker='005930',market='KOSPI'),dict(ticker='069500',market='ETF')])
        with patch('kr_market_data.backtest.snapshots',return_value=None), patch('kr_market_data.backtest.load',side_effect=[full,late]):
            result=execute('unused',value)
        self.assertIn('result',result['items'][0])
        self.assertIn('평가 기간',result['items'][1]['error'])


class OptimizeTests(unittest.TestCase):
    def spec(self,data):
        s=dict(mode='optimize',settings=config(data),targets=[dict(ticker='005930',market='KOSPI')],
               optimization=dict(trials=50,count=3,min_trades=0,seed=9,ranges=dict(fast=[2,5],slow=[6,10])))
        return request(s)

    def test_holdout_cannot_change_selection_and_manual_matches(self):
        data=fixture(180);spec=self.spec(data)
        a=optimize(data,spec)
        self.assertTrue(a['candidates'])
        cut=data.dates.index(a['split']['evaluation'][0])
        other=fixture(180);other.close[cut:]*=2;other.frame.loc[cut:,'close']*=2
        b=optimize(other,spec)
        self.assertEqual([c['settings'] for c in a['candidates']],[c['settings'] for c in b['candidates']])
        self.assertEqual([c['training']['metrics'] for c in a['candidates']],[c['training']['metrics'] for c in b['candidates']])
        c=a['candidates'][0]
        self.assertEqual(run(data,c['training']['settings'])['metrics'],c['training']['metrics'])
        self.assertEqual(a['diagnostics'], b['diagnostics'])
        self.assertEqual(a['default_evaluation']['metrics'], run(data, a['default_evaluation']['settings'])['metrics'])
        for part in ['training', 'evaluation']:
            benchmark = a['benchmarks'][part]
            self.assertEqual(benchmark['metrics'], simulate(data, benchmark['settings'], detail=False)['metrics'])
        json.dumps(a,allow_nan=False)

    def test_no_candidates_full_mode_and_cancel(self):
        data=fixture(100);s=self.spec(data);s['optimization'].update(split='full',min_trades=1000)
        result=optimize(data,s)
        self.assertEqual(result['candidates'],[]);self.assertIsNone(result['split']['evaluation'])
        self.assertEqual(result['diagnostics']['simulated'],50)
        self.assertLess(result['diagnostics']['closed_trades_max'],1000)
        self.assertEqual(sum(result['failures'].values()),50)
        self.assertIsNone(result['default_evaluation'])
        self.assertIsNone(result['benchmarks']['evaluation'])
        event=threading.Event();event.set()
        with self.assertRaises(Cancelled):optimize(data,s,event)

    def test_search_diagnostics_distinguish_no_trades_and_invalid_warmup(self):
        data=fixture(100);data.close[:]=100;data.open[:]=100
        spec=self.spec(data);spec['optimization'].update(min_trades=5)
        result=optimize(data,spec)
        d=result['diagnostics']
        self.assertEqual(d['zero_trade_trials'],50)
        self.assertEqual((d['closed_trades_min'],d['closed_trades_max']),(0,0))
        self.assertEqual(d['training_sessions']+d['evaluation_sessions'],60)
        self.assertLessEqual(d['unique_settings'],20)
        self.assertEqual(result['candidates'],[])
        spec['optimization']['ranges'].update(fast=[150,150],slow=[200,200])
        result=optimize(data,spec)
        self.assertEqual(result['diagnostics']['simulated'],0)
        self.assertIsNone(result['diagnostics']['closed_trades_max'])
        self.assertEqual(result['diagnostics']['unique_settings'],1)
        self.assertIn('metrics',result['benchmarks']['training'])


class JobTests(unittest.TestCase):
    def test_queue_cancel_and_no_persistence(self):
        entered=threading.Event();release=threading.Event()
        def runner(root,spec,cancel,progress):
            entered.set();release.wait(3)
            if cancel.is_set():raise Cancelled()
            return {'items':[]}
        jobs=Jobs('unused',runner=runner)
        spec=dict(settings=config(fixture()),targets=[dict(ticker='005930',market='KOSPI')])
        first=jobs.submit(spec);self.assertTrue(entered.wait(1))
        for _ in range(3):jobs.submit(spec)
        with self.assertRaisesRegex(ValueError,'가득'):jobs.submit(spec)
        jobs.cancel(first['id']);release.set();jobs.queue.join()
        self.assertEqual(jobs.get(first['id'])['status'],'cancelled')
        jobs.close()


class APITests(unittest.TestCase):
    def test_json_post_get_cancel_validation_and_origin(self):
        path=Path(__file__).resolve().parents[1]/'scripts/serve_price_viewer.py'
        spec=importlib.util.spec_from_file_location('backtest_viewer_test',path)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        handler=object.__new__(module.Handler);handler.headers=Message()
        handler.headers['Host']='127.0.0.1:8773';handler.headers['Content-Type']='application/json'
        payload=dict(settings=config(fixture()),targets=[dict(ticker='005930',market='KOSPI')])
        raw=json.dumps(payload).encode();handler.headers['Content-Length']=str(len(raw))
        handler.rfile=io.BytesIO(raw);handler.path='/api/backtests';handler.send_json=Mock()
        jobs=Mock();jobs.submit.return_value={'id':'abc','status':'queued'}
        with patch.object(module,'backtest_jobs',return_value=jobs):
            handler.do_POST();self.assertEqual(handler.send_json.call_args.args[0],202)
            handler.path='/api/backtests/abc';handler.do_GET();jobs.get.assert_called_once_with('abc')
            handler.path='/api/backtests/abc/cancel';handler.rfile=io.BytesIO(raw);handler.do_POST();jobs.cancel.assert_called_once_with('abc')
            handler.headers['Origin']='https://example.com';handler.path='/api/backtests';handler.do_POST()
            self.assertEqual(handler.send_json.call_args.args[0],403)
            del handler.headers['Origin'];handler.headers.replace_header('Content-Length','100001');handler.do_POST()
            self.assertEqual(handler.send_json.call_args.args[0],400)


if __name__=='__main__':unittest.main()
