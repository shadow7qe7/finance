from contextlib import contextmanager, redirect_stdout, redirect_stderr
import io
import re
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
        self._listing_dates = {}
        self._delisted_codes = None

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

    def listing_dates(self, market):
        """Optional KRX listing hints; failures must never stop price collection."""
        if market in self._listing_dates:
            return self._listing_dates[market]
        if market == 'ETF':
            from pykrx.website.krx.etx.core import ETF_전종목기본종목
            frame = self.call(ETF_전종목기본종목().fetch)
            excluded = set()
        else:
            from pykrx.website.krx.market.core import 전종목기본정보, 상폐종목검색
            frame = self.call(전종목기본정보().fetch, {'KOSPI':'STK','KOSDAQ':'KSQ'}[market])
            # A current listing date can hide earlier listing segments, including KONEX.
            if self._delisted_codes is None:
                past = self.call(상폐종목검색().fetch, 'ALL')
                if 'short_code' not in past:
                    raise DataUnavailable('상장폐지 이력 형식을 확인할 수 없습니다.')
                self._delisted_codes = set(past['short_code'].astype(str))
            excluded = self._delisted_codes
        if not {'ISU_SRT_CD','LIST_DD'}.issubset(frame.columns):
            raise DataUnavailable('상장일 응답 형식을 확인할 수 없습니다.')
        duplicated = set(frame.loc[frame.ISU_SRT_CD.duplicated(keep=False),'ISU_SRT_CD'].astype(str))
        dates = {}
        for ticker, value in frame[['ISU_SRT_CD','LIST_DD']].itertuples(index=False, name=None):
            ticker = str(ticker)
            if not re.fullmatch('[0-9A-Z]{6}', ticker) or ticker in excluded or ticker in duplicated:
                continue
            value = str(value).replace('/','').replace('-','')
            if not re.fullmatch(r'\d{8}', value):
                continue
            try:
                dates[ticker] = pd.to_datetime(value, format='%Y%m%d', errors='raise').strftime('%Y-%m-%d')
            except ValueError:
                continue
        self._listing_dates[market] = dates
        return dates

    def investor_flows(self, day, market, investor):
        # Equal endpoints are essential: a range would return period totals.
        return self.call(self.stock.get_market_net_purchases_of_equities_by_ticker,
                         day, day, market=market, investor=investor)

    def fundamentals(self, day, market):
        # The high-level wrapper turns KRX's missing indicator ("-") into zero.
        from pykrx.website.krx.market.core import PER_PBR_배당수익률_전종목, 전종목시세
        market_id = {"KOSPI": "STK", "KOSDAQ": "KSQ"}[market]
        indicators = self.call(PER_PBR_배당수익률_전종목().fetch, day, market_id)
        quotes = self.call(전종목시세().fetch, day, market_id)
        if not {"ISU_SRT_CD", "MKTCAP"}.issubset(quotes) or "ISU_SRT_CD" not in indicators:
            raise DataUnavailable("투자지표 또는 시가총액 응답에 필수 열이 없습니다.")
        if not indicators["ISU_SRT_CD"].isin(quotes["ISU_SRT_CD"]).all():
            raise DataUnavailable("시가총액 응답에서 투자지표 대상 종목이 누락되었습니다.")
        return indicators.merge(quotes[["ISU_SRT_CD", "MKTCAP"]], on="ISU_SRT_CD", how="left", validate="one_to_one")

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
