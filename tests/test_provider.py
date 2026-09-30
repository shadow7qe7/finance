import unittest
from unittest.mock import Mock, patch

from kr_market_data.provider import PykrxProvider


class ProviderTests(unittest.TestCase):
    def test_adjusted_uses_krx_adapter(self):
        provider = PykrxProvider()
        provider.call = Mock(return_value="fixture")
        with patch("pykrx.website.krx.get_market_ohlcv_by_date") as krx:
            provider.bars("20100101", "20260918", "006840", "KOSPI", "adjusted")
            provider.call.assert_called_once_with(krx, "20100101", "20260918", "006840", adjusted=True)
