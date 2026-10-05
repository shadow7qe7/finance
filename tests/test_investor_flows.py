import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import pandas as pd

from kr_market_data.investor_flows import (
    FIELDS, INVESTORS, LEAVES, FlowCollector, FlowStore, date_arg,
    complete_missing_responses, flow_status, normalize_partition, query_flows,
)
from kr_market_data.provider import PykrxProvider
from kr_market_data.storage import ValidationError


def responses(price=1000):
    """11 disjoint investors; buys 1..11, sells 11..1, and a zero-trade stock."""
    result = {}
    for number, code in enumerate(LEAVES, 1):
        buy, sell = number, 12 - number
        result[code] = pd.DataFrame({
            "종목명": ["삼성전자", "Test zero"],
            "매수거래량": [buy, 0], "매도거래량": [sell, 0], "순매수거래량": [buy - sell, 0],
            "매수거래대금": [buy * price, 0], "매도거래대금": [sell * price, 0],
            "순매수거래대금": [(buy - sell) * price, 0],
        }, index=["005930", "0000D0"])
    for code, buy, sell in (("7050", 28, 56), ("9999", 66, 66)):
        result[code] = pd.DataFrame({
            "종목명": ["삼성전자", "Test zero"],
            "매수거래량": [buy, 0], "매도거래량": [sell, 0], "순매수거래량": [buy - sell, 0],
            "매수거래대금": [buy * price, 0], "매도거래대금": [sell * price, 0],
            "순매수거래대금": [(buy - sell) * price, 0],
        }, index=["005930", "0000D0"])
    return result


class FakeProvider:
    def __init__(self):
        self.calls = []
        self.bad_investor = None
        self.price = 1000

    def calendar(self, start, end):
        return pd.bdate_range(start, end).difference(pd.to_datetime(["2026-01-01"]))

    def tickers(self, day, market):
        return ["005930", "0000D0"]

    def investor_flows(self, day, market, investor):
        self.calls.append((day, market, investor))
        if investor == self.bad_investor:
            return pd.DataFrame()
        code = next(code for code, label in INVESTORS.items() if label == investor)
        return responses(self.price)[code]


class NormalizeFlowTests(unittest.TestCase):
    def normalize(self, data=None):
        return normalize_partition(data if data is not None else responses(), "20260102", "KOSPI", ["005930", "0000D0"])

    def test_all_investors_net_signs_totals_and_zero_rows(self):
        out = self.normalize()
        self.assertEqual(len(out), 28)
        pension = out[(out.ticker == "005930") & (out.investor == "6000")].iloc[0]
        self.assertEqual(pension.net_volume, 2)
        institution = out[(out.ticker == "005930") & (out.investor == "7050")].iloc[0]
        self.assertEqual(institution.net_value, -28000)
        foreign = out[(out.ticker == "005930") & (out.investor == "foreign_total")].iloc[0]
        self.assertEqual(foreign.buy_volume, 21)
        self.assertEqual(foreign.sell_volume, 3)
        self.assertTrue(foreign.is_aggregate)
        self.assertTrue(foreign.is_derived)
        self.assertTrue((out[out.ticker == "0000D0"][list(FIELDS.values())] == 0).all().all())

    def test_partial_and_duplicate_responses_rejected(self):
        for mutate in (
            lambda r: r.pop("6000"),
            lambda r: r.update({"6000": r["6000"].iloc[:1]}),
            lambda r: r.update({"6000": pd.concat([r["6000"], r["6000"]])}),
            lambda r: r.update({"6000": r["6000"].drop(columns="매수거래량")}),
        ):
            with self.subTest(mutate=mutate):
                data = responses()
                mutate(data)
                with self.assertRaises(ValidationError):
                    self.normalize(data)

    def test_invalid_numbers_and_identities_rejected(self):
        for field, value in (("매수거래량", -1), ("순매수거래량", 999),
                             ("매수거래대금", None), ("매수거래대금", float("inf"))):
            with self.subTest(field=field, value=value):
                data = responses()
                data["8000"][field] = value
                with self.assertRaises(ValidationError):
                    self.normalize(data)

    def test_totals_must_reconcile_even_when_net_identity_holds(self):
        for code in ("7050", "9999"):
            data = responses()
            data[code]["매수거래량"] += 1
            data[code]["매도거래량"] += 1
            with self.assertRaisesRegex(ValidationError, "reconcile"):
                self.normalize(data)

    def test_fractional_float_rejected(self):
        data = responses()
        data["8000"]["매수거래량"] = 1.5
        with self.assertRaises(ValidationError):
            self.normalize(data)

    def test_dates_strict(self):
        self.assertEqual(date_arg("20260101"), "2026-01-01")
        for value in ("today", "20260230", "2026-01-01T12:00:00"):
            with self.assertRaises(ValueError):
                date_arg(value)

    def test_provider_uses_one_day_and_explicit_investor(self):
        provider = PykrxProvider.__new__(PykrxProvider)
        provider.stock = SimpleNamespace(get_market_net_purchases_of_equities_by_ticker=Mock())
        provider.call = Mock()
        provider.investor_flows("20260102", "KOSDAQ", "연기금")
        provider.call.assert_called_once_with(provider.stock.get_market_net_purchases_of_equities_by_ticker,
                                             "20260102", "20260102", market="KOSDAQ", investor="연기금")


class MissingFlowTests(unittest.TestCase):
    def setUp(self):
        self.provider = Mock()
        self.provider.investor_daily_activity.return_value = pd.DataFrame(
            {"거래량": [66, 0], "거래대금": [66000, 0]}, index=["005930", "0000D0"])
        self.data = responses()
        self.detail = {}
        for unit, suffix in (("value", "거래대금"), ("volume", "거래량")):
            self.detail[unit] = pd.DataFrame({side: [int(self.data[c].at["005930", side + suffix]) for c in INVESTORS]
                                            for side in ("매수", "매도", "순매수")}, index=list(INVESTORS.values()))
        self.provider.investor_flows_for_ticker.return_value = self.detail

    def complete(self):
        with contextlib.redirect_stdout(io.StringIO()):
            data = complete_missing_responses(self.provider, self.data, "2026-01-02", "KOSPI", ["005930", "0000D0"])
        return normalize_partition(data, "2026-01-02", "KOSPI", ["005930", "0000D0"])

    def test_nontrading_stock_omitted_from_every_investor_is_confirmed(self):
        self.data = {code: f.drop(index="0000D0") for code, f in self.data.items()}
        out = self.complete()
        zero = out[(out.ticker == "0000D0") & (out.investor != "foreign_total")]
        self.assertEqual(len(zero), 13)
        self.assertTrue((zero[list(FIELDS.values())] == 0).all().all())
        self.assertTrue(zero.observation.eq("confirmed_zero_daily_ohlcv").all())
        self.assertTrue(zero.is_derived.all())
        self.provider.investor_flows_for_ticker.assert_not_called()

    def test_only_missing_investor_row_is_added_and_name_kept(self):
        self.data["1000"] = self.data["1000"].drop(index="0000D0")
        out = self.complete()
        zero = out[(out.ticker == "0000D0") & (out.investor == "1000")].iloc[0]
        self.assertEqual(zero["name"], "Test zero")
        self.assertEqual(zero.observation, "confirmed_zero_daily_ohlcv")

    def test_traded_stock_uses_detail_instead_of_zero(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        out = self.complete()
        row = out[(out.ticker == "005930") & (out.investor == "1000")].iloc[0]
        self.assertEqual(row.net_value, -10000)
        self.assertEqual(row.observation, "ticker_detail")
        self.provider.investor_flows_for_ticker.assert_called_once_with("20260102", "005930")

    def test_activity_missing_is_not_assumed_zero(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        self.provider.investor_daily_activity.return_value = self.provider.investor_daily_activity.return_value.drop(index="005930")
        self.complete()
        self.provider.investor_flows_for_ticker.assert_called_once()

    def test_detail_failure_stays_failure(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        self.provider.investor_flows_for_ticker.side_effect = RuntimeError("fixture failure")
        with self.assertRaises(RuntimeError):
            self.complete()

    def test_conflicting_detail_rejected(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        self.detail["value"].loc["개인", "매수"] += 100
        with self.assertRaisesRegex(ValidationError, "contradicts"):
            self.complete()

    def test_spaced_krx_labels_and_columns_are_normalized(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        for unit in self.detail:
            self.detail[unit] = self.detail[unit].rename(
                index={"연기금": "연기금 등", "사모": "사모펀드", "기타외국인": "기타 외국인", "전체": " 전체합계 "},
                columns={"매수": " 매수 ", "매도": "매도\u00a0"})
        out = self.complete()
        row = out[(out.ticker == "005930") & (out.investor == "1000")].iloc[0]
        self.assertEqual(row.net_value, -10000)

    def test_unknown_detail_label_error_includes_received_and_missing(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        self.detail["value"] = self.detail["value"].rename(index={"연기금": "새로운분류"})
        with self.assertRaisesRegex(ValidationError, "missing=.*연기금.*received=.*새로운분류"):
            self.complete()

    def test_duplicate_aliases_rejected_after_normalization(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        other = self.detail["value"].loc[["연기금"]].rename(index={"연기금": "연기금 등"})
        self.detail["value"] = pd.concat([self.detail["value"], other])
        with self.assertRaisesRegex(ValidationError, "duplicate_labels=True"):
            self.complete()

    def test_conflicting_zero_evidence_rejected(self):
        self.data["1000"] = self.data["1000"].drop(index="005930")
        self.provider.investor_daily_activity.return_value.loc["005930"] = [0, 0]
        with self.assertRaisesRegex(ValidationError, "contradicts"):
            self.complete()

    def test_completely_empty_investor_response_not_zero_filled(self):
        self.data["1000"] = self.data["1000"].iloc[:0]
        with self.assertRaises(ValidationError):
            self.complete()
        self.provider.investor_daily_activity.assert_not_called()

    def test_zero_net_with_gross_activity_is_not_zero(self):
        self.data["5000"] = self.data["5000"].drop(index="005930")
        out = self.complete()
        row = out[(out.ticker == "005930") & (out.investor == "5000")].iloc[0]
        self.assertEqual((row.buy_volume, row.sell_volume, row.net_volume), (6, 6, 0))
        self.assertEqual(row.observation, "ticker_detail")

    def test_reference_provider_never_uses_previous_trading_day(self):
        provider = PykrxProvider.__new__(PykrxProvider)
        provider.stock = SimpleNamespace(get_market_ohlcv_by_ticker=Mock())
        provider.call = Mock()
        provider.investor_daily_activity("20260102", "KOSPI")
        provider.call.assert_called_once_with(provider.stock.get_market_ohlcv_by_ticker,
                                             "20260102", market="KOSPI", alternative=False)

    def test_missing_aggregate_derived_without_ticker_request(self):
        self.data["7050"] = self.data["7050"].drop(index="005930")
        out = self.complete()
        row = out[(out.ticker == "005930") & (out.investor == "7050")].iloc[0]
        self.assertEqual(row.net_value, -28000)
        self.assertEqual(row.observation, "reconciled_from_totals")
        self.assertTrue(row.is_derived)
        self.provider.investor_flows_for_ticker.assert_not_called()


class RealResponseFlowTests(unittest.TestCase):
    """Replay public KRX responses captured by the user, without credentials/network."""
    def setUp(self):
        fixture = Path(__file__).parent / "fixtures" / "investor_flows_20260102_000020.json"
        self.probe = json.loads(fixture.read_text(encoding="utf-8"))
        self.detail = {unit: pd.DataFrame(**frame) for unit, frame in self.probe["detail"].items()}
        self.responses = {}
        # Keep a second zero-activity stock so every market response is nonempty,
        # even when the captured ticker was omitted for an investor.
        for code, item in self.probe["ranking"].items():
            frame = pd.DataFrame(**item["ticker_row"])
            zero = pd.DataFrame({"종목명": ["Fixture zero"], **{field: [0] for field in FIELDS}}, index=["0000D0"])
            self.responses[code] = pd.concat([frame, zero])
            for field in FIELDS:
                self.responses[code][field] = self.responses[code][field].astype("int64")
        self.provider = Mock()
        self.provider.investor_flows_for_ticker.return_value = self.detail
        self.provider.investor_daily_activity.return_value = pd.DataFrame(
            {"거래량": [73031, 0], "거래대금": [454875500, 0]}, index=["000020", "0000D0"])

    def collect_response(self):
        with contextlib.redirect_stdout(io.StringIO()):
            completed = complete_missing_responses(self.provider, self.responses, "2026-01-02", "KOSPI", ["000020", "0000D0"])
        return normalize_partition(completed, "2026-01-02", "KOSPI", ["000020", "0000D0"])

    def test_real_sparse_rankings_reconcile_to_real_ticker_detail(self):
        out = self.collect_response()
        self.provider.investor_flows_for_ticker.assert_not_called()
        indexed = out[out.ticker == "000020"].set_index("investor")
        for unit, table in self.detail.items():
            for code, label in INVESTORS.items():
                label = "연기금 등" if label == "연기금" else label
                for side, field in (("매수", "buy"), ("매도", "sell"), ("순매수", "net")):
                    self.assertEqual(int(indexed.at[code, field + "_" + unit]), int(table.at[label, side]))
        self.assertEqual(indexed.at["6000", "observation"], "reconciled_from_totals")

    def test_real_spaced_label_parses_when_detail_fallback_is_needed(self):
        self.responses["9999"] = self.responses["9999"].drop(index="000020")
        out = self.collect_response()
        self.provider.investor_flows_for_ticker.assert_called_once_with("20260102", "000020")
        pension = out[(out.ticker == "000020") & (out.investor == "6000")].iloc[0]
        self.assertEqual(pension.buy_value, 0)
        self.assertEqual(pension.observation, "ticker_detail")


class CollectFlowTests(unittest.TestCase):
    def setUp(self):
        root = Path(__file__).resolve().parents[1] / ".test-tmp"
        root.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=root)
        self.store = FlowStore(self.temp.name)
        self.provider = FakeProvider()
        self.collector = FlowCollector(self.provider, self.store, {"investor_refresh_overlap_days": 2})

    def tearDown(self):
        self.store.db.close()
        self.temp.cleanup()

    def collect(self, **kwargs):
        params = {"start": "20260101", "end": "20260106", "markets": ["KOSPI"]}
        params.update(kwargs)
        with contextlib.redirect_stdout(io.StringIO()), patch("kr_market_data.collector.latest_candidate", return_value="2026-01-06"):
            return self.collector.collect(**params)

    def test_holidays_resume_and_overlap_refresh(self):
        self.assertEqual(self.collect()["success"], 3)
        self.assertEqual(len(self.provider.calls), 39)
        self.provider.calls.clear()
        result = self.collect()
        self.assertEqual((result["skipped"], result["success"]), (1, 2))
        self.assertEqual(len(self.provider.calls), 26)
        self.assertEqual(self.store.db.execute("SELECT COUNT(*) FROM partitions").fetchone()[0], 3)

    def test_failed_refresh_retains_old_file_and_query_exposes_failure(self):
        self.collect(limit_days=1)
        prior = self.store.previous("2026-01-02", "KOSPI")["path"]
        self.provider.bad_investor = "연기금"
        result = self.collect(limit_days=1, force=True)
        self.assertEqual(result["failed"], 1)
        self.assertEqual(prior, self.store.previous("2026-01-02", "KOSPI")["path"])
        payload = query_flows(self.temp.name, "005930")
        self.assertEqual(len(payload["items"]), 14)
        self.assertEqual(payload["unresolved_attempts"][0]["status"], "failed")

    def test_failed_initial_collection_is_retried(self):
        self.provider.bad_investor = "개인"
        self.assertEqual(self.collect(limit_days=1)["failed"], 1)
        self.assertIsNone(self.store.previous("2026-01-02", "KOSPI"))
        self.provider.bad_investor = None
        self.assertEqual(self.collect(limit_days=1)["success"], 1)
        self.assertEqual(flow_status(self.temp.name)["latest_attempts"][0]["status"], "success")

    def test_force_replaces_manifest_not_history_and_keeps_exact_json(self):
        self.collect(limit_days=1)
        prior = self.store.previous("2026-01-02", "KOSPI")["path"]
        self.provider.price = 10**15
        self.collect(limit_days=1, force=True)
        self.assertTrue((Path(self.temp.name) / prior).is_file())
        payload = query_flows(self.temp.name, "005930", investor="foreign_total")
        self.assertEqual(len(payload["items"]), 1)
        self.assertEqual(payload["items"][0]["buy_value"], "21000000000000000")
        self.assertEqual(json.loads(json.dumps(payload))["items"][0]["net_value"], "18000000000000000")

    def test_file_write_failure_preserves_manifest(self):
        self.collect(limit_days=1)
        prior = self.store.previous("2026-01-02", "KOSPI")["path"]
        with patch("kr_market_data.investor_flows.os.replace", side_effect=OSError("fixture")):
            self.assertEqual(self.collect(limit_days=1, force=True)["failed"], 1)
        self.assertEqual(prior, self.store.previous("2026-01-02", "KOSPI")["path"])

    def test_query_filters_and_validation(self):
        self.collect()
        payload = query_flows(self.temp.name, "005930", start="20260105", end="20260105", investor="6000")
        self.assertEqual(len(payload["items"]), 1)
        self.assertEqual(payload["items"][0]["date"], "2026-01-05")
        self.assertEqual(query_flows(self.temp.name, "999999")["items"], [])
        for kwargs in ({"ticker": "../bad"}, {"ticker": "005930", "investor": "invalid"},
                       {"ticker": "005930", "market": "ETF"}):
            with self.assertRaises(ValueError):
                query_flows(self.temp.name, **kwargs)

    def test_recent_sessions_uses_stored_trading_dates_and_limits_reads(self):
        dates = pd.bdate_range("2026-01-02", periods=24).strftime("%Y-%m-%d").tolist()
        for date in dates:
            frame = normalize_partition(responses(), date, "KOSPI", ["005930", "0000D0"])
            self.store.save(frame, date, "KOSPI")
        for count in (5, 10, 15, 20):
            result = query_flows(self.temp.name, "005930", sessions=count)
            self.assertEqual(result["stored_dates"], dates[-count:])
            self.assertEqual(len(result["items"]), count * 14)
        bounded = query_flows(self.temp.name, "005930", sessions=5, end=dates[10])
        self.assertEqual(bounded["stored_dates"], dates[6:11])
        self.assertEqual(len(query_flows(self.temp.name, "005930")["stored_dates"]), 24)
        for invalid in (0, 1, 25, -5, True, "5"):
            with self.assertRaises(ValueError):
                query_flows(self.temp.name, "005930", sessions=invalid)

    def test_future_end_and_stale_calendar_rejected(self):
        with self.assertRaises(ValueError):
            self.collect(end="20260107")
        self.provider.calendar = lambda a, b: pd.to_datetime(["2025-12-01"])
        with self.assertRaises(ValueError):
            self.collect()

    def test_missing_saved_file_is_recollected(self):
        self.collect(limit_days=1)
        path = Path(self.temp.name) / self.store.previous("2026-01-02", "KOSPI")["path"]
        path.unlink()
        self.assertEqual(self.collect(limit_days=1)["success"], 1)

    def test_sparse_provider_response_collected_and_evidence_exported(self):
        original = self.provider.investor_flows
        self.provider.investor_flows = lambda *args: original(*args).drop(index="0000D0")
        self.provider.investor_daily_activity = Mock(return_value=pd.DataFrame(
            {"거래량": [66, 0], "거래대금": [66000, 0]}, index=["005930", "0000D0"]))
        self.assertEqual(self.collect(limit_days=1)["success"], 1)
        row = query_flows(self.temp.name, "0000D0", investor="1000")["items"][0]
        self.assertEqual(row["observation"], "confirmed_zero_daily_ohlcv")
        self.assertEqual(row["buy_volume"], "0")
        self.assertTrue(row["is_derived"])

    def test_query_can_mix_old_and_new_parquet_schemas(self):
        self.collect()
        frame = normalize_partition(responses(), "20260102", "KOSPI", ["005930", "0000D0"])
        frame = frame.drop(columns="observation")
        frame["schema_version"] = 1
        self.store.save(frame, "2026-01-02", "KOSPI")
        payload = query_flows(self.temp.name, "005930", investor="1000")
        self.assertEqual(len(payload["items"]), 3)
        self.assertTrue(all(row["observation"] == "reported" for row in payload["items"]))

    def test_cli_collect_and_read_do_not_open_price_catalog(self):
        from kr_market_data.cli import main
        config = Path(self.temp.name) / "config.json"
        config.write_text(json.dumps({"data_dir": "flows", "request_interval_seconds": 1.2,
                                      "request_timeout_seconds": 20, "retry_attempts": 3}), encoding="utf-8")
        with patch("sys.argv", ["kr-data", "--config", str(config), "collect-investor-flows", "--end", "20260102"]), \
                patch("kr_market_data.cli.ensure_krx_credentials"), \
                patch("kr_market_data.cli.PykrxProvider", return_value=self.provider), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(main(), 0)
        self.assertFalse((config.parent / "flows" / "catalog.sqlite").exists())
        output = config.parent / "sample.json"
        with patch("sys.argv", ["kr-data", "--config", str(config), "query-investor-flows",
                               "--ticker", "005930", "--output", str(output)]), \
                patch("kr_market_data.cli.ensure_krx_credentials", side_effect=AssertionError("No auth for reads")):
            self.assertEqual(main(), 0)
        self.assertEqual(len(json.loads(output.read_text(encoding="utf-8"))["items"]), 14)

    def test_cli_partial_failure_returns_nonzero(self):
        from kr_market_data.cli import main
        config = Path(self.temp.name) / "config.json"
        config.write_text(json.dumps({"data_dir": "flows", "request_interval_seconds": 1.2,
                                      "request_timeout_seconds": 20, "retry_attempts": 3}), encoding="utf-8")
        self.provider.bad_investor = "연기금"
        with patch("sys.argv", ["kr-data", "--config", str(config), "collect-investor-flows", "--end", "20260102"]), \
                patch("kr_market_data.cli.ensure_krx_credentials"), \
                patch("kr_market_data.cli.PykrxProvider", return_value=self.provider), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(main(), 2)

    def test_http_route_reads_saved_flows_and_invalid_input_returns_400(self):
        self.collect(limit_days=1)
        script = Path(__file__).resolve().parents[1] / "scripts" / "serve_price_viewer.py"
        spec = importlib.util.spec_from_file_location("flow_viewer_test", script)
        viewer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(viewer)
        viewer.DATA = Path(self.temp.name)
        handler = viewer.Handler.__new__(viewer.Handler)
        handler.send_json = Mock()
        handler.path = "/api/investor-flows?ticker=005930&market=KOSPI&investor=6000"
        handler.do_GET()
        status, payload = handler.send_json.call_args.args
        self.assertEqual(status, 200)
        self.assertEqual(payload["items"][0]["net_value"], "2000")
        handler.path = "/api/investor-flows?ticker=bad"
        handler.do_GET()
        self.assertEqual(handler.send_json.call_args.args[0], 400)
        handler.path = "/api/investor-flows?ticker=005930&sessions=20"
        handler.do_GET()
        self.assertEqual(handler.send_json.call_args.args[0], 200)
        for invalid in ("21", "abc", "0"):
            handler.path = "/api/investor-flows?ticker=005930&sessions=" + invalid
            handler.do_GET()
            self.assertEqual(handler.send_json.call_args.args[0], 400)


if __name__ == "__main__":
    unittest.main()
