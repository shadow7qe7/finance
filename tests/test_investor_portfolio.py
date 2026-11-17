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

    def test_custom_institutions_never_double_count_and_omit_partial_day(self):
        self.save('2026-01-02','KOSPI',[('005930','1000',100,20),('005930','6000',50,10),('005930','7050',150,30)])
        self.save('2026-01-05','KOSPI',[('005930','1000',900,0),('005930','7050',900,0)])
        r=query_portfolio(self.root,'2026-01-02','2026-01-05','custom',['1000','6000'],['KOSPI'])
        self.assertEqual(r['items'][0]['net_value'],'120')
        self.assertEqual(r['items'][0]['summed_days'],1)
        self.assertEqual(r['items'][0]['incomplete_days'],1)
        self.assertEqual(query_portfolio(self.root,'2026-01-02','2026-01-02','7050',markets=['KOSPI'])['items'][0]['net_value'],'120')
        with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-02','2026-01-05','custom',['7050','6000'])
        with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-02','2026-01-05','custom',['1000','1000'])

    def test_missing_dates_and_invalid_inputs_are_not_zero(self):
        self.save('2026-01-02','KOSPI',[('005930','1000',100,10)])
        self.store.attempt('2026-01-05','KOSPI','failed','test')
        r=query_portfolio(self.root,'2026-01-01','2026-01-05','custom',['1000','6000'],['KOSPI'])
        self.assertIsNone(r['items'][0]['net_value'])
        self.assertEqual(r['coverage'][0]['missing_known_dates'],['2026-01-05'])
        self.assertEqual(len(r['unresolved_attempts']),1)
        self.assertEqual(query_portfolio(self.root,'2025-01-01','2025-12-31')['items'],[])
        for kwargs in [dict(investor='9999'),dict(investor='custom',institutions=[]),dict(markets=['ETF'])]:
            with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-01','2026-01-05',**kwargs)
        with self.assertRaises(ValueError):query_portfolio(self.root,'2026-01-05','2026-01-01')


if __name__=='__main__':unittest.main()
