import unittest

import pandas as pd

from kr_market_data.storage import normalize_bars, ValidationError


class EtfValidationTests(unittest.TestCase):
    def fixture(self):
        # Actual reported KRX rows with pykrx's ETF integer dtypes.
        frame = pd.DataFrame([
            [105005, 106785, 104705, 105720, 20998563],
            [109500, 110875, 108825, 110820, 18578602],
            [111860, 114260, 110320, 110335, 28659671],
            [110640, 113260, 110550, 112100, 24388329],
            [111815, 112405, 109350, 111865, 24523748],
        ], columns=["시가", "고가", "저가", "종가", "거래량"],
            index=pd.to_datetime(["2026-09-04", "2026-09-07", "2026-09-08", "2026-09-09", "2026-09-10"]))
        return frame.astype({"시가": "uint32", "고가": "uint32", "저가": "uint32", "종가": "uint32", "거래량": "uint64"})

    def normalize(self, frame):
        return normalize_bars(frame, "069500", "ETF", "etf_provider", "2026-09-04", "2026-09-18")

    def test_reported_valid_rows_pass_without_price_changes(self):
        original = self.fixture()
        out = self.normalize(original)
        self.assertFalse(out.ohlc_rounding_warning.any())
        self.assertTrue(out.tradable.all())
        for before, after in zip(original.columns, ["open", "high", "low", "close", "volume"]):
            pd.testing.assert_series_equal(original[before].reset_index(drop=True), out[after], check_names=False)

    def test_real_high_violation_still_fails(self):
        frame = self.fixture()
        frame.iloc[0, 3] = 106786
        with self.assertRaisesRegex(ValidationError, "2026-09-04"):
            self.normalize(frame)

    def test_real_low_violation_still_fails(self):
        frame = self.fixture()
        frame.iloc[0, 0] = 104704
        with self.assertRaises(ValidationError):
            self.normalize(frame)

    def test_zero_volume_row_preserved(self):
        frame = self.fixture()
        frame.iloc[0] = [0, 0, 0, 105720, 0]
        out = self.normalize(frame)
        self.assertFalse(out.iloc[0].tradable)
        self.assertEqual(out.iloc[0].close, 105720)
