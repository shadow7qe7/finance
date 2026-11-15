from contextlib import contextmanager, redirect_stdout, redirect_stderr
import io
from time import monotonic, sleep
from unittest.mock import patch

import pandas as pd
import requests


class DataUnavailable(RuntimeError):
    pass


class PykrxProvider:
    def __init__(self, interval=1.2, timeout=20, attempts=3):
        self.timeout = timeout
        with self.bounded_requests(), redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
            from pykrx import stock
        self.stock = stock
        self.interval = interval
        self.timeout = timeout
        self.attempts = attempts
        self.last_request = 0.0

    @contextmanager
    def bounded_requests(self):
        # pykrx does not expose transport timeouts. Only used in this serial CLI.
        original = requests.sessions.Session.request
        timeout = self.timeout

        def request(session, method, url, **kwargs):
            kwargs.setdefault("timeout", timeout)
            return original(session, method, url, **kwargs)

        with patch.object(requests.sessions.Session, "request", request):
            yield

    def call(self, function, *args, **kwargs):
        error = None
        for attempt in range(self.attempts):
            sleep(max(0, self.interval - (monotonic() - self.last_request)))
            self.last_request = monotonic()
            try:
                with self.bounded_requests(), redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                    result = function(*args, **kwargs)
                if result is None or len(result) == 0:
                    raise DataUnavailable("Empty response: holiday, authentication, or provider failure; not confirmed missing data")
                return result
            except Exception as exc:
                # Never persist exception bodies: upstream messages may contain credentials.
                error = type(exc).__name__
                if attempt + 1 < self.attempts:
                    sleep(2 ** attempt)
        raise DataUnavailable(f"{function.__name__} failed after {self.attempts} attempt(s): {error}")

    def calendar(self, start, end):
        frame = self.call(self.stock.get_index_ohlcv_by_date, start, end, "1001")
        return pd.DatetimeIndex(frame.index).normalize()

    def tickers(self, day, market):
        if market == "ETF":
            return self.call(self.stock.get_etf_ticker_list, day)
        return self.call(self.stock.get_market_ticker_list, day, market=market)

    def name(self, ticker, market):
        fn = self.stock.get_etf_ticker_name if market == "ETF" else self.stock.get_market_ticker_name
        return self.call(fn, ticker)

    def investor_flows(self, day, market, investor):
        # Equal endpoints are essential: a range would return period totals.
        return self.call(self.stock.get_market_net_purchases_of_equities_by_ticker,
                         day, day, market=market, investor=investor)

    def etf_holdings(self, day, ticker):
        # Preserve missing values and original identifiers; the public wrapper
        # replaces '-' with zero and truncates some foreign security codes.
        def fetch_pdf():
            from pykrx.website.krx.etx.core import PDF
            from pykrx.website.krx.etx.ticker import get_etx_isin
            return PDF().fetch(day, get_etx_isin(ticker))
        return self.call(fetch_pdf)

    def investor_daily_activity(self, day, market):
        return self.call(self.stock.get_market_ohlcv_by_ticker,
                         day, market=market, alternative=False)

    def investor_flows_for_ticker(self, day, ticker):
        return {
            "value": self.call(self.stock.get_market_trading_value_by_investor, day, day, ticker),
            "volume": self.call(self.stock.get_market_trading_volume_by_investor, day, day, ticker),
        }

    def bars(self, start, end, ticker, market, basis):
        if market == "ETF":
            return self.call(self.stock.get_etf_ohlcv_by_date, start, end, ticker)
        if basis == "adjusted":
            # Public stock API uses Naver's truncated history. Use pykrx's
            # KRX adapter explicitly, and never mix the two sources.
            from pykrx.website import krx
            return self.call(krx.get_market_ohlcv_by_date, start, end, ticker, adjusted=True)
        return self.call(self.stock.get_market_ohlcv_by_date, start, end, ticker, adjusted=(basis == "adjusted"))
