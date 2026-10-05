"""Small authenticated probe: persist only public market tables, never HTTP/auth data."""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from kr_market_data.auth import ensure_krx_credentials
from kr_market_data.provider import PykrxProvider
from kr_market_data.investor_flows import INVESTORS


def main():
    config = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))
    ensure_krx_credentials()
    provider = PykrxProvider(config["request_interval_seconds"], config["request_timeout_seconds"], config["retry_attempts"])
    day, market, ticker = "20260102", "KOSPI", "000020"
    report = {"date": day, "market": market, "ticker": ticker, "detail": {}, "ranking": {}}
    path = ROOT / "reports" / "investor-flow-probe.json"
    path.parent.mkdir(parents=True, exist_ok=True)

    def save():
        path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    for unit, frame in provider.investor_flows_for_ticker(day, ticker).items():
        report["detail"][unit] = json.loads(frame.to_json(orient="split", force_ascii=False))
        save()
        print(f"{unit}: investors={list(frame.index)!r}, columns={list(frame.columns)!r}", flush=True)
    expected = set(provider.tickers(day, market))
    report["universe_count"] = len(expected)
    for code, label in INVESTORS.items():
        frame = provider.investor_flows(day, market, label)
        report["ranking"][code] = {
            "rows": len(frame), "missing": len(expected - set(frame.index)),
            "sample_missing": sorted(expected - set(frame.index))[:10],
            "ticker_row": json.loads(frame.loc[frame.index == ticker].to_json(orient="split", force_ascii=False)),
        }
        save()
        print(f"{label}: rows={len(frame)}, missing={report['ranking'][code]['missing']}", flush=True)
    print(f"Saved: {path}", flush=True)


if __name__ == "__main__":
    main()
