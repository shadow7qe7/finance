import tempfile
import unittest
from pathlib import Path

import pandas as pd

from kr_market_data.investor_flows import FlowStore, METRICS, query_flows
from kr_market_data.investor_portfolio import query_portfolio


class PortfolioTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.store = FlowStore(self.root)

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def save(self, day, market, values):
        rows = []
        for ticker, code, buy, sell in values:
            rows.append(dict(ticker=ticker,investor=code,name='주식 '+ticker,date=day,market=market,
                buy_value=buy,sell_value=sell,net_value=buy-sell,
                buy_volume=buy//10,sell_volume=sell//10,net_volume=buy//10-sell//10))
        self.store.save(pd.DataFrame(rows),day,market)

    def test_all_traded_stocks_zero_net_and_exact_large_totals(self):
        large=9007199254740993
        for day in ('2026-01-02','2026-01-05'):
            self.save(day,'KOSPI',[('005930','8000',large,0),('012450','8000',10,80),('000001','8000',20,20),('000002','8000',0,0)])
        self.save('2026-01-02','KOSDAQ',[('000003','8000',100,50)])
        r=query_portfolio(self.root,'20260102','20260105')
        rows={x['ticker']:x for x in r['items']}
        self.assertEqual(set(rows),{'005930','012450','000001','000003'})
        self.assertEqual(rows['005930']['net_value'],str(large*2))
        self.assertEqual(rows['012450']['net_value'],'-140')
        self.assertEqual(rows['000001']['net_value'],'0')
        self.assertEqual(r['coverage'][1]['missing_known_dates'],['2026-01-05'])
        detail=query_flows(self.root,'005930',start='2026-01-02',end='2026-01-05',investor='8000')
        for metric in METRICS:
            self.assertEqual(rows['005930'][metric],str(sum(int(x[metric]) for x in detail['items'])))

    def test_custom_institutions_never_double_count_and_include_partial_day(self):
        self.save('2026-01-02','KOSPI',[('005930','1000',100,20),('005930','6000',50,10),('005930','7050',150,30)])
        self.save('2026-01-05','KOSPI',[('005930','1000',900,0),('005930','7050',900,0)])
        r=query_portfolio(self.root,'2026-01-02','2026-01-05','custom',['1000','6000'],['KOSPI'])
        self.assertEqual(r['items'][0]['net_value'],'1020')
        self.assertEqual(r['items'][0]['summed_days'],2)
        self.assertEqual(r['items'][0]['incomplete_days'],1)
        self.assertEqual(query_portfolio(self.root,'2026-01-02','2026-01-02','7050',markets=['KOSPI'])['items'][0]['net_value'],'120')
        with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-02','2026-01-05','custom',['7050','6000'])
        with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-02','2026-01-05','custom',['1000','1000'])

    def test_missing_dates_and_invalid_inputs_are_not_zero(self):
        self.save('2026-01-02','KOSPI',[('005930','1000',100,10)])
        self.store.attempt('2026-01-05','KOSPI','failed','test')
        r=query_portfolio(self.root,'2026-01-01','2026-01-05','custom',['1000','6000'],['KOSPI'])
        self.assertEqual(r['items'][0]['net_value'],'90')
        self.assertEqual(r['items'][0]['missing_by_investor'],{'1000':0,'6000':1})
        self.assertEqual(r['coverage'][0]['missing_known_dates'],['2026-01-05'])
        self.assertEqual(len(r['unresolved_attempts']),1)
        self.assertEqual(query_portfolio(self.root,'2025-01-01','2025-12-31')['items'],[])
        for kwargs in [dict(investor='9999'),dict(investor='custom',institutions=[]),dict(markets=['ETF'])]:
            with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-01','2026-01-05',**kwargs)
        with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-05','2026-01-01')

    def test_month_file_preserves_universe_and_confirmed_masks_after_correction(self):
        import gzip
        import json
        from kr_market_data.publish_history import build_flows

        def monthly():
            assets,index,_ = build_flows(self.root)
            key = json.loads(index)['portfolio_months']['2026-09']
            asset = next(a for a in assets if a.key == key)
            return key, json.loads(gzip.decompress(asset.read()))

        day1,day2 = '2026-09-01','2026-09-02'
        self.save(day1,'KOSPI',[('005930','2000',10**9,0),('000001','8000',10,0),('000002','2000',0,0)])
        self.save(day2,'KOSPI',[('005930','2000',3*10**8,0),('005930','4000',2*10**8,0)])
        key,pack = monthly()
        self.assertEqual((pack['as_of'],pack['version']),(day2,1))
        stocks = {r[1]:r for r in pack['stocks']}
        index = pack['codes'].index
        insurance,bank = (stocks['005930'][4][index(code)] for code in ('2000','4000'))
        net = 1 + pack['metrics'].index('net_value')
        self.assertEqual((stocks['005930'][3],insurance[0],bank[0]),(3,3,2))
        self.assertEqual(int(insurance[net])+int(bank[net]),1500000000)
        self.assertIsNone(stocks['000001'][4][index('2000')])
        self.assertEqual(stocks['000002'][4][index('2000')][net],'0')
        self.assertEqual(monthly()[0],key)
        self.save(day1,'KOSPI',[('005930','2000',10**9,0),('005930','4000',0,4*10**8)])
        new_key,new_pack = monthly()
        self.assertNotEqual(new_key,key)
        row = next(r for r in new_pack['stocks'] if r[1]=='005930')
        self.assertEqual(int(row[4][index('2000')][net])+int(row[4][index('4000')][net]),1100000000)


if __name__=='__main__':unittest.main()
