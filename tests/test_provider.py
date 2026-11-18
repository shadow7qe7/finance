import unittest
from unittest.mock import Mock, patch
import pandas as pd

from kr_market_data.provider import PykrxProvider


class ProviderTests(unittest.TestCase):
    def listing_provider(self):
        provider=object.__new__(PykrxProvider)
        provider._listing_dates={};provider._delisted_codes=None
        return provider

    def test_listing_bulk_metadata_excludes_relisted_duplicate_and_bad_dates(self):
        provider=self.listing_provider()
        frame=pd.DataFrame({'ISU_SRT_CD':['000001','000002','000003','000003','000004','000005'],
                            'LIST_DD':['2026/11/12','2026/11/12','2026/11/10','2026/11/11','bad','2026/02/30']})
        provider.call=Mock(side_effect=[frame,pd.DataFrame({'short_code':['000002']})])
        self.assertEqual(provider.listing_dates('KOSPI'),{'000001':'2026-11-12'})
        self.assertEqual(provider.listing_dates('KOSPI'),{'000001':'2026-11-12'})
        self.assertEqual(provider.call.call_count,2)

    def test_etf_listing_and_missing_columns(self):
        provider=self.listing_provider()
        provider.call=Mock(return_value=pd.DataFrame({'ISU_SRT_CD':['0087F0'],'LIST_DD':['2026/01/02']}))
        self.assertEqual(provider.listing_dates('ETF'),{'0087F0':'2026-01-02'})
        self.assertEqual(provider.call.call_count,1)
        provider.call.return_value=pd.DataFrame({'wrong':['value']})
        with self.assertRaises(RuntimeError):provider.listing_dates('KOSPI')

    def test_adjusted_uses_krx_adapter(self):
        provider = PykrxProvider()
        provider.call = Mock(return_value="fixture")
        with patch("pykrx.website.krx.get_market_ohlcv_by_date") as krx:
            provider.bars("20100101", "20260918", "006840", "KOSPI", "adjusted")
            provider.call.assert_called_once_with(krx, "20100101", "20260918", "006840", adjusted=True)
