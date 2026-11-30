import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import subprocess
import sys

from .collector import Collector, latest_candidate, compact
from .auth import ensure_krx_credentials
from .provider import PykrxProvider, DataUnavailable
from .storage import Store, utc_now, normalize_bars, ValidationError

CHECKS = ["KOSPI", "KOSDAQ", "ETF", "stock_raw", "stock_adjusted", "etf_bars", "history_2010"]


def error_result(exc):
    result = {"ok": False, "error": type(exc).__name__}
    if isinstance(exc, (DataUnavailable, ValidationError)):
        result["detail"] = str(exc)
    return result


def dump(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def worker(check, end, config):
    print("STAGE: login_and_import", flush=True)
    timeout = max(60, config["request_timeout_seconds"]) if check == "history_2010" else config["request_timeout_seconds"]
    provider = PykrxProvider(config["request_interval_seconds"], timeout, attempts=1)
    if check == "history_2010":
        start = config["start_date"]
        print("STAGE: history_raw", flush=True)
        raw = normalize_bars(provider.bars(compact(start), compact(end), "006840", "KOSPI", "raw"), "006840", "KOSPI", "raw", start, end)
        print("STAGE: history_adjusted", flush=True)
        adjusted = normalize_bars(provider.bars(compact(start), compact(end), "006840", "KOSPI", "adjusted"), "006840", "KOSPI", "adjusted", start, end)
        import pandas as pd
        missing = pd.DatetimeIndex(raw.date).difference(pd.DatetimeIndex(adjusted.date))
        if len(missing):
            raise ValidationError(f"Adjusted history missing {len(missing)} raw dates; first={missing[0].date()}")
        if raw.date.min() > pd.Timestamp(start) + pd.Timedelta(days=10):
            raise ValidationError(f"Long-history probe did not reach requested start: first={raw.date.min().date()}")
        return {"raw_rows": len(raw), "adjusted_rows": len(adjusted), "first": str(adjusted.date.min().date()), "source": "pykrx/krx", "missing_vs_raw": 0}
    if check in ("KOSPI", "KOSDAQ", "ETF"):
        print("STAGE: ticker_list", flush=True)
        result = provider.tickers(compact(end), check)
        return {"count": len(result), "sample": result[:5]}
    import pandas as pd
    start = (pd.Timestamp(end) - pd.Timedelta(days=14)).strftime("%Y-%m-%d")
    ticker, market, basis = {"stock_raw": ("005930", "KOSPI", "raw"),
                             "stock_adjusted": ("005930", "KOSPI", "adjusted"),
                             "etf_bars": ("069500", "ETF", "etf_provider")}[check]
    print("STAGE: bars_fetch_and_validate", flush=True)
    frame = normalize_bars(provider.bars(compact(start), compact(end), ticker, market, basis), ticker, market, basis, start, end)
    return {"rows": len(frame), "first": str(frame.date.min().date()), "last": str(frame.date.max().date()), "columns": list(frame.columns)}


def diagnose(config_path, config, end, history=False, selected=None):
    report = {"checked_at": utc_now(), "end": end, "python": sys.version.split()[0],
              "pykrx": importlib.metadata.version("pykrx"),
              "credentials_present": {key: bool(os.getenv(key)) for key in ("KRX_ID", "KRX_PW")}, "checks": {}}
    # Separate processes impose a wall-clock deadline, including pykrx login/name lookups.
    checks = list(selected) if selected else CHECKS[:-1].copy()
    if history and "history_2010" not in checks:
        checks.append("history_2010")
    for check in checks:
        deadline = 240 if check == "history_2010" else 60
        print(f"Checking {check} (deadline {deadline}s)...", flush=True)
        command = [sys.executable, "-m", "kr_market_data", "--config", str(config_path), "_probe", "--check", check, "--end", end]
        try:
            run = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=deadline)
            # Only accept our structured marker; never persist upstream output or secrets.
            lines = [line[8:] for line in run.stdout.splitlines() if line.startswith("RESULT: ")]
            result = json.loads(lines[-1]) if lines else {"ok": False, "error": "WorkerFailed"}
        except subprocess.TimeoutExpired as exc:
            output = exc.stdout or ""
            if isinstance(output, bytes):
                output = output.decode("utf-8", errors="replace")
            stages = [line[7:] for line in output.splitlines() if line.startswith("STAGE: ")]
            result = {"ok": False, "error": f"Timeout{deadline}s", "last_stage": stages[-1] if stages else "worker_start"}
        report["checks"][check] = result
        print(f"{check}: {json.dumps(result, ensure_ascii=False)}", flush=True)
    report["all_passed"] = all(item.get("ok") for item in report["checks"].values())
    report["full_suite"] = all(check in checks for check in CHECKS)
    report["distribution_events"] = {"status": "additional_source_required", "reason": "DIV/DPS indicators are not dated cash-payment events"}
    dump(config_path.parent / "reports" / "diagnostic.json", report)
    return 0 if report["all_passed"] else 2


def main():
    parser = argparse.ArgumentParser(description="Korean daily stock/ETF data collector")
    parser.add_argument("--config", default="config.json")
    commands = parser.add_subparsers(dest="command", required=True)
    backtest = commands.add_parser('backtest', help='저장 데이터로 로컬 백테스트·자동 탐색 실행')
    backtest.add_argument('--request', required=True, help='화면에서 내보낸 실행 요청 JSON 파일')
    backtest.add_argument('--output', help='결과 JSON 저장 경로')
    diagnostic = commands.add_parser("diagnose")
    diagnostic.add_argument("--end", default=latest_candidate())
    diagnostic.add_argument("--history", action="store_true", help="Also compare raw and adjusted history back to configured start")
    diagnostic.add_argument("--checks", nargs="+", choices=CHECKS, help="Rerun only selected checks")
    collect = commands.add_parser("collect")
    collect.add_argument("--end")
    collect.add_argument("--limit", type=int, help="Collect the first N securities for a smoke run")
    collect.add_argument("--force", action="store_true", help="Refetch entire histories, including successful jobs")
    collect.add_argument("--no-auto-review", action="store_true", help="Only update prices; leave new issue checks queued")
    commands.add_parser("status")
    commands.add_parser("configure-r2", help="현재 Windows 사용자용 R2 게시 키를 암호화하여 저장")
    publish_commands = {"publish-prices": "주식·ETF 가격", "publish-investor-flows": "투자자 일별 매매",
                        "publish-etf-holdings": "ETF 일별 구성종목", "publish-fundamentals": "종목 조건검색 자료"}
    all_data = commands.add_parser("publish", help="최신 수집 상태를 확인하고 네 종류의 데이터를 순서대로 R2에 게시")
    all_data.add_argument("--bucket", default="orca-market-data", help="게시할 R2 버킷")
    modes = all_data.add_mutually_exclusive_group()
    modes.add_argument("--check-only", action="store_true", help="최신 수집 상태만 확인")
    modes.add_argument("--dry-run", action="store_true", help="최신성 확인 후 네 게시 단계를 로컬에서 모의 실행")
    for name, label in publish_commands.items():
        command = commands.add_parser(name, help=f"{label} 이력을 R2에 게시하고 교체된 버전 정리")
        command.add_argument("--bucket", default="orca-market-data", help="게시할 R2 버킷")
        command.add_argument("--dry-run", action="store_true", help="R2에 접속하지 않고 로컬 게시 대상과 용량 확인")
    flows = commands.add_parser("collect-investor-flows", help="Collect daily stock flows for all detailed investors")
    flows.add_argument("--start", default="2026-01-01")
    flows.add_argument("--end")
    flows.add_argument("--markets", nargs="+", choices=["KOSPI", "KOSDAQ"], default=["KOSPI", "KOSDAQ"])
    flows.add_argument("--limit-days", type=int, help="Only the first N trading days in the requested range")
    flows.add_argument("--force", action="store_true", help="Refetch all selected daily partitions")
    fundamentals = commands.add_parser("collect-fundamentals", help="주식의 일별 EPS·PER·PBR 등 투자지표 수집")
    fundamentals.add_argument("--start", default="2026-01-01", help="시작일, 기본 20260101")
    fundamentals.add_argument("--end", help="종료일, 생략 시 최근 완료 거래일")
    fundamentals.add_argument("--markets", nargs="+", choices=["KOSPI", "KOSDAQ"], default=["KOSPI", "KOSDAQ"])
    fundamentals.add_argument("--limit-days", type=int, help="조회 기간의 첫 N거래일만 선택")
    fundamentals.add_argument("--force", action="store_true", help="선택한 시장·날짜의 저장 자료도 다시 수집")
    commands.add_parser("investor-flow-status", help="Show saved daily flow coverage and latest attempts")
    holdings = commands.add_parser("collect-etf-holdings", help="ETF 구성종목의 일별 스냅샷 수집")
    holdings.add_argument("--start", default="2026-01-01", help="시작일, 기본 20260101")
    holdings.add_argument("--end", help="기준일 YYYYMMDD 또는 YYYY-MM-DD, 생략 시 최근 거래일")
    holdings.add_argument("--tickers", nargs="+", help="ETF 종목 코드, 생략 시 전체 ETF")
    holdings.add_argument("--limit", type=int, help="앞 N개 ETF만 수집")
    holdings.add_argument("--limit-days", type=int, help="앞 N거래일만 수집")
    holdings.add_argument("--force", action="store_true", help="같은 기준일의 저장 자료도 다시 수집")
    commands.add_parser("migrate-etf-holdings", help="기존 ETF 구성 이력을 날짜별 Parquet로 이전하고 원본과 대조")
    flow_query = commands.add_parser("query-investor-flows", help="Read stored flows as website-ready JSON")
    flow_query.add_argument("--ticker", required=True)
    flow_query.add_argument("--market", choices=["KOSPI", "KOSDAQ"], default="KOSPI")
    flow_query.add_argument("--start", default="2026-01-01")
    flow_query.add_argument("--end")
    flow_query.add_argument("--investor", help="KRX investor code, e.g. 8000 (individual), 6000 (pension)")
    flow_query.add_argument("--output", help="Write UTF-8 JSON to this file instead of stdout")
    review = commands.add_parser("review", help="Report or recheck saved quality issues")
    review.add_argument("--recheck", action="store_true", help="Query only issue windows; save evidence without changing prices")
    review.add_argument("--ticker", help="Only recheck this ticker")
    review.add_argument("--max-requests", type=int, default=20, help="Maximum price-history windows per invocation")
    review.add_argument("--repeat", action="store_true", help="Recheck windows already examined for the same data version")
    review.add_argument("--include-long-gaps", action="store_true", help="Explicitly query missing histories exceeding 60 sessions; otherwise deferred for official-history review")
    review.add_argument("--repair-candidates", action="store_true", help="Revalidate full histories only for detected correction candidates; preserve old versions")
    probe = commands.add_parser("_probe", help=argparse.SUPPRESS)
    probe.add_argument("--check", required=True)
    probe.add_argument("--end", required=True)
    args = parser.parse_args()
    if args.command == 'configure-r2':
        from .r2_credentials import configure
        try:
            print(f'R2 게시 인증정보 저장 완료: {configure()}')
            return 0
        except (ValueError, OSError, EOFError, KeyboardInterrupt) as exc:
            print(str(exc) or 'R2 인증정보 저장을 취소했습니다.', file=sys.stderr)
            return 2
    config_path = Path(args.config).resolve()
    config = json.loads(config_path.read_text(encoding="utf-8"))
    if args.command == 'publish' or args.command in publish_commands:
        from .publish_prices import publish, publish_all
        try:
            root = config_path.parent / config['data_dir']
            if args.command == 'publish':
                result = publish_all(root, args.bucket, config, check_only=args.check_only, dry_run=args.dry_run)
            else:
                result = publish(root, args.bucket, dry_run=args.dry_run, dataset=args.command.removeprefix('publish-'))
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
        except Exception as exc:
            detail = str(exc) if isinstance(exc, (ValueError, OSError, RuntimeError)) else type(exc).__name__
            if hasattr(exc, 'response'):
                detail = exc.response.get('Error', {}).get('Code', detail)
            print(f'R2 {publish_commands.get(args.command, "통합")} 게시 중단 · {detail}', file=sys.stderr)
            return 2
    if args.command == 'backtest':
        from .backtest import execute
        try:
            raw = Path(args.request).read_text(encoding='utf-8-sig')
            if len(raw) > 100000:
                raise ValueError('요청 JSON은 100KB 이하여야 합니다.')
            payload = json.loads(raw)
            result = execute(config_path.parent / config['data_dir'], payload.get('request', payload))
            if args.output:
                dump(args.output, result)
            else:
                print(json.dumps(result, ensure_ascii=False, allow_nan=False))
            return 2 if any('error' in item for item in result.get('items', [])) else 0
        except (ValueError, OSError) as exc:
            print('백테스트 실패: '+str(exc), file=sys.stderr)
            return 2
    for key, default, minimum in [("refresh_overlap_days", 10, 1),
            ("adjusted_min_overlap_sessions", 3, 1), ("full_refresh_interval_days", 30, 0),
            ("max_periodic_refresh_per_run", 10, 0), ("auto_review_max_requests", 20, 0),
            ("auto_repair_max_securities", 2, 0)]:
        value = config.get(key, default)
        if type(value) is not int or value < minimum:
            parser.error(f"{key} must be an integer >= {minimum}")
    if args.command == "review" and args.max_requests < 1:
        parser.error("--max-requests must be positive")
    if args.command == "review" and args.recheck and args.repair_candidates:
        parser.error("Run --recheck before --repair-candidates, not together")
    if args.command in ("collect-investor-flows", "query-investor-flows", "collect-fundamentals"):
        from .investor_flows import date_arg, LABELS
        try:
            args.start = date_arg(args.start)
            args.end = date_arg(args.end) if args.end else None
            if args.end and args.start > args.end:
                raise ValueError("시작일이 종료일보다 늦습니다.")
            if args.command in ("collect-investor-flows", "collect-fundamentals"):
                if args.limit_days is not None and args.limit_days < 1:
                    raise ValueError("--limit-days는 1 이상이어야 합니다.")
                if len(set(args.markets)) != len(args.markets):
                    raise ValueError("같은 시장을 중복 선택했습니다.")
            elif args.investor is not None and args.investor not in LABELS:
                raise ValueError("Unknown investor code")
        except ValueError as exc:
            parser.error(str(exc))
    if args.command == "collect-etf-holdings":
        from .etf_holdings import date_arg, ticker_arg
        try:
            args.start = date_arg(args.start)
            args.end = date_arg(args.end) if args.end else None
            args.tickers = [ticker_arg(value) for value in args.tickers] if args.tickers else None
            if args.limit is not None and args.limit < 1:
                raise ValueError("--limit는 1 이상이어야 합니다.")
            if args.limit_days is not None and args.limit_days < 1:
                raise ValueError("--limit-days는 1 이상이어야 합니다.")
            if args.end and args.start > args.end:
                raise ValueError("시작일이 종료일보다 늦습니다.")
        except ValueError as exc:
            parser.error(str(exc))
    if args.command in ("diagnose", "collect", "collect-fundamentals", "collect-investor-flows", "collect-etf-holdings", "_probe") or (args.command == "review" and (args.recheck or args.repair_candidates)):
        try:
            ensure_krx_credentials()
        except (RuntimeError, EOFError, KeyboardInterrupt) as exc:
            print(str(exc) if isinstance(exc, RuntimeError) else "KRX 로그인 입력을 취소했습니다.", file=sys.stderr)
            return 2
    if args.command == "_probe":
        try:
            result = {"ok": True, **worker(args.check, args.end, config)}
        except Exception as exc:
            result = error_result(exc)
        print("RESULT: " + json.dumps(result, ensure_ascii=False))
        return 0 if result["ok"] else 2
    if args.command == "diagnose":
        return diagnose(config_path, config, args.end, args.history, args.checks)
    if args.command == "collect-fundamentals":
        from .fundamentals import collect_fundamentals
        try:
            provider = PykrxProvider(config["request_interval_seconds"], config["request_timeout_seconds"], config["retry_attempts"])
            result = collect_fundamentals(provider, config_path.parent / config["data_dir"], config,
                                          args.start, args.end, args.markets, args.limit_days, args.force)
            dump(config_path.parent / "reports" / "fundamentals.json", result)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 2 if result["failed"] else 0
        except Exception as exc:
            detail = str(exc) if isinstance(exc, (ValueError, DataUnavailable)) else type(exc).__name__
            print(f"투자지표 수집 중단 · {detail}", file=sys.stderr)
            return 2
    if args.command == "migrate-etf-holdings":
        from .etf_holdings_storage import migrate_holdings
        try:
            result = migrate_holdings(config_path.parent / config["data_dir"])
            if result["status"] == "migrated":
                dump(config_path.parent / "reports" / "etf-holdings-migration.json", result)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 0
        except Exception as exc:
            print(f"ETF 구성종목 이전 중단: {exc}", file=sys.stderr)
            return 2
    if args.command == "collect-etf-holdings":
        from .etf_holdings import HoldingsStore, collect_holdings
        holdings_store = None
        try:
            provider = PykrxProvider(config["request_interval_seconds"], config["request_timeout_seconds"], config["retry_attempts"])
            holdings_store = HoldingsStore(config_path.parent / config["data_dir"])
            result = collect_holdings(provider, holdings_store, config, args.start, args.end, args.tickers, args.limit, args.force, args.limit_days)
            dump(config_path.parent / "reports" / "etf-holdings.json", result)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 2 if result["failed"] else 0
        except Exception as exc:
            print(f"ETF 구성종목 수집 중단: {type(exc).__name__}", file=sys.stderr)
            from .storage import ValidationError
            if isinstance(exc, ValidationError):
                print(str(exc), file=sys.stderr)
            return 2
        finally:
            if holdings_store is not None:
                holdings_store.db.close()
    if args.command in ("collect-investor-flows", "query-investor-flows", "investor-flow-status"):
        from .investor_flows import FlowCollector, FlowStore, flow_status, query_flows
        root = config_path.parent / config["data_dir"]
        flow_store = None
        try:
            if args.command == "collect-investor-flows":
                provider = PykrxProvider(config["request_interval_seconds"], config["request_timeout_seconds"], config["retry_attempts"])
                flow_store = FlowStore(root)
                result = FlowCollector(provider, flow_store, config).collect(
                    args.start, args.end, args.markets, args.force, args.limit_days)
                dump(config_path.parent / "reports" / "investor-flows.json", result)
            elif args.command == "query-investor-flows":
                result = query_flows(root, args.ticker, args.market, args.start, args.end, args.investor)
                if args.output:
                    dump(args.output, result)
                    return 0
            else:
                result = flow_status(root)
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 2 if result.get("failed") else 0
        except Exception as exc:
            detail = str(exc) if isinstance(exc, (ValidationError, DataUnavailable, ValueError, LookupError)) else type(exc).__name__
            print(f"Investor flows stopped: {detail}", file=sys.stderr)
            return 2
        finally:
            if flow_store is not None:
                flow_store.db.close()
    store = Store(config_path.parent / config["data_dir"])
    try:
        if args.command == "status":
            print(json.dumps(store.status(), ensure_ascii=False, indent=2))
            return 0
        if args.command == "review":
            from .review import recheck, write_report, repair_candidates
            from .issues import sync_all
            sync_all(store)
            result = {}
            if args.recheck or args.repair_candidates:
                provider = PykrxProvider(config["request_interval_seconds"], config["request_timeout_seconds"], config["retry_attempts"])
                try:
                    if args.recheck:
                        result = recheck(store, provider, args.ticker, args.max_requests, args.repeat, args.include_long_gaps)
                    else:
                        result = repair_candidates(store, provider, config, args.ticker)
                finally:
                    sync_all(store)
                    write_report(store, config_path.parent / "reports")
            result["report"] = write_report(store, config_path.parent / "reports")
            print(json.dumps(result, ensure_ascii=False, indent=2))
            return 2 if result.get("failed") else 0
        if args.limit is not None and args.limit < 1:
            parser.error("--limit must be positive")
        provider = PykrxProvider(config["request_interval_seconds"], config["request_timeout_seconds"], config["retry_attempts"])
        from .issues import sync_all, auto_review
        # Import existing confirmations before new file versions are saved.
        sync_all(store)
        result = Collector(provider, store, config).collect(args.end, args.limit, args.force)
        if not args.no_auto_review:
            result["auto_review"] = auto_review(store, provider, config)
        else:
            result["issues"] = sync_all(store)
        dump(config_path.parent / "reports" / "collection.json", result)
        from .review import write_report
        write_report(store, config_path.parent / "reports")
        print(json.dumps(result, ensure_ascii=False, indent=2))
        auto = result.get("auto_review", {})
        # Known data limitations remain visible without treating them as new run failures.
        return 2 if result["failed"] or auto.get("failed") or any(r.get("failed") for r in auto.get("repairs", [])) else 0
    except Exception as exc:
        print(f"Collection stopped safely: {type(exc).__name__}. Run diagnose; verify KRX authentication and connectivity.", file=sys.stderr)
        return 2
    finally:
        store.db.close()
