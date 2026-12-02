r"""Local viewer and in-memory backtests. Run with .venv\Scripts\python.exe scripts/serve_price_viewer.py."""
import argparse
from functools import lru_cache
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import sqlite3
import sys
from urllib.parse import parse_qs, urlsplit

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from kr_market_data.lifecycle import LISTINGS, annotate
from kr_market_data.price_catalog import analysis_metadata, securities_from_catalog
from kr_market_data.storage import with_quality_flags
from kr_market_data.investor_flows import query_flows, flow_status
from kr_market_data.investor_portfolio import query_portfolio
from kr_market_data.etf_holdings import query_holdings, query_holdings_history
from kr_market_data.etf_search import search_etfs
from kr_market_data.backtest.jobs import Jobs

CONFIG = json.loads((ROOT / 'config.json').read_text(encoding='utf-8'))
DATA = (ROOT / CONFIG['data_dir']).resolve()
BACKTEST_JOBS = None


def backtest_jobs():
    # Handler may receive simultaneous requests; construction is guarded.
    with JOB_LOCK:
        global BACKTEST_JOBS
        if BACKTEST_JOBS is None:
            BACKTEST_JOBS = Jobs(DATA)
        return BACKTEST_JOBS


import threading
JOB_LOCK = threading.Lock()


def connection():
    db = sqlite3.connect((DATA / 'catalog.sqlite').as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    return db


def securities():
    db = connection()
    try:
        return securities_from_catalog(db)
    finally:
        db.close()


@lru_cache(maxsize=24)
def read_prices(path, ticker, market, expected_hash=None):
    absolute = (DATA / path).resolve()
    if not absolute.is_relative_to(DATA):
        raise ValueError('Invalid data path')
    source = absolute
    if expected_hash is not None:
        body = absolute.read_bytes()
        if sha256(body).hexdigest() != expected_hash:
            raise ValueError('가격 파일 해시가 일치하지 않습니다.')
        source = BytesIO(body)
    frame = annotate(with_quality_flags(pd.read_parquet(source)), ticker, market)
    records = []
    for row in frame.itertuples():
        records.append({'date': row.date.strftime('%Y-%m-%d'),
            'open': float(row.open), 'high': float(row.high), 'low': float(row.low),
            'close': float(row.close), 'volume': float(row.volume),
            'warning': bool(row.missing_ohl_with_volume), 'tradable': bool(row.tradable),
            'segment': row.listing_segment})
    return records


def prices(ticker, market, basis, *, analysis=False):
    db = connection()
    try:
        row = db.execute('SELECT * FROM series WHERE ticker=? AND market=? AND basis=?',
                         (ticker, market, basis)).fetchone()
        if row is None:
            raise LookupError('저장된 가격 이력이 없습니다.')
        q = json.loads(row['quality_json'])
        return {'ticker': ticker, 'market': market, 'basis': basis, 'as_of': row['request_end'],
                'missing_sessions': q.get('missing_sessions', []),
                'current_listing_start': LISTINGS.get(ticker, {}).get('current_start'),
                'analysis': analysis_metadata(row, q) if analysis else None,
                'items': read_prices(row['path'], ticker, market, row['sha256'] if analysis else None)}
    finally:
        db.close()


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            if urlsplit('http://' + self.headers.get('Host', '')).hostname not in ('127.0.0.1', 'localhost', '::1'):
                self.send_json(403, {'error':'로컬 주소로 접속하세요.'})
                return
            origin = self.headers.get('Origin')
            if origin and origin != 'http://' + self.headers.get('Host', ''):
                self.send_json(403, {'error':'다른 사이트의 실행 요청은 허용하지 않습니다.'})
                return
            if self.headers.get_content_type() != 'application/json':
                raise ValueError('JSON 요청만 지원합니다.')
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 100000:
                raise ValueError('요청 크기는 1~100,000바이트여야 합니다.')
            payload = json.loads(self.rfile.read(length))
            path = urlsplit(self.path).path
            if path == '/api/backtests':
                self.send_json(202, backtest_jobs().submit(payload))
            elif path.startswith('/api/backtests/') and path.endswith('/cancel'):
                self.send_json(200, backtest_jobs().cancel(path.split('/')[-2]))
            else:
                self.send_json(404, {'error':'지원하지 않는 요청입니다.'})
        except LookupError as exc:
            self.send_json(404, {'error':str(exc)})
        except (ValueError, UnicodeError) as exc:
            self.send_json(400, {'error':str(exc)})

    def do_GET(self):
        parsed = urlsplit(self.path)
        try:
            if parsed.path in ('/', '/price-viewer.html'):
                self.send_payload(200, (ROOT / 'web/price-viewer.html').read_bytes(), 'text/html; charset=utf-8')
            elif parsed.path in ('/investor-portfolio.js', '/viewer-help.js', '/viewer-help.css', '/backtest.js', '/backtest.css', '/backtest-worker.js', '/backtest-conditions.js', '/backtest-engine.js', '/backtest-account.js', '/backtest-search.js', '/investor-flows.js', '/etf-analysis.js', '/indicators.js', '/price-panel.js', '/viewer-profiles.js', '/etf-search.js', '/price-viewer.js', '/price-viewer.css'):
                content_type = 'text/css' if parsed.path.endswith('.css') else 'text/javascript'
                self.send_payload(200, (ROOT / 'web' / parsed.path[1:]).read_bytes(), content_type + '; charset=utf-8')
            elif parsed.path in ('/screener.js', '/cloud-presets.js'):
                self.send_payload(200, (ROOT / 'web' / parsed.path[1:]).read_bytes(), 'text/javascript; charset=utf-8')
            elif parsed.path == '/api/screener':
                from kr_market_data.screener import snapshot
                body, meta = snapshot(DATA)
                if parse_qs(parsed.query).get('version') == [meta['version']]:
                    self.send_json(200, {'unchanged': True})
                else:
                    self.send_json(200, {**json.loads(body), 'version': meta['version']})
            elif parsed.path == '/api/securities':
                self.send_json(200, securities())
            elif parsed.path.startswith('/api/backtests/'):
                self.send_json(200, backtest_jobs().get(parsed.path.rsplit('/',1)[-1]))
            elif parsed.path == '/api/prices':
                query = parse_qs(parsed.query)
                self.send_json(200, prices(*(query.get(k, [''])[0] for k in ('ticker','market','basis')),
                                           analysis=query.get('analysis') == ['1']))
            elif parsed.path == '/api/investor-flows':
                query = parse_qs(parsed.query)
                self.send_json(200, query_flows(DATA,
                    ticker=query.get('ticker', [''])[0], market=query.get('market', ['KOSPI'])[0],
                    start=query.get('start', ['2026-01-01'])[0], end=query.get('end', [None])[0],
                    investor=query.get('investor', [None])[0],
                    sessions=int(query['sessions'][0]) if 'sessions' in query else None))
            elif parsed.path == '/api/investor-flow-status':
                self.send_json(200, flow_status(DATA))
            elif parsed.path == '/api/investor-portfolio':
                query = parse_qs(parsed.query)
                self.send_json(200, query_portfolio(DATA, query.get('start',[''])[0], query.get('end',[''])[0],
                    investor=query.get('investor',['8000'])[0], institutions=query.get('institutions',[''])[0].split(','),
                    markets=query.get('markets',['KOSPI,KOSDAQ'])[0].split(',')))
            elif parsed.path == '/api/etf-holdings':
                query = parse_qs(parsed.query)
                if query.get('mode', [''])[0] == 'history' or 'component' in query:
                    self.send_json(200, query_holdings_history(DATA, query.get('ticker', [''])[0],
                        query.get('start', [None])[0], query.get('end', [None])[0], component=query.get('component', [None])[0],
                        filter=query.get('filter', ['all'])[0], offset=int(query.get('offset', ['0'])[0]), limit=int(query.get('limit', ['50'])[0])))
                else:
                    self.send_json(200, query_holdings(DATA, query.get('ticker', [''])[0],
                        date=query.get('date', [None])[0], start=query.get('start', [None])[0], end=query.get('end', [None])[0]))
            elif parsed.path == '/api/etf-search':
                query = parse_qs(parsed.query)
                self.send_json(200, search_etfs(DATA, query.get('q', [''])[0],
                    offset=int(query.get('offset', ['0'])[0]), limit=int(query.get('limit', ['50'])[0]),
                    sort=query.get('sort', ['ticker'])[0], weight_term=query.get('weight_term', [''])[0]))
            else:
                self.send_json(404, {'error': 'Not found'})
        except LookupError as exc:
            self.send_json(404, {'error': str(exc)})
        except ValueError as exc:
            self.send_json(400, {'error': str(exc)})
        except Exception:
            self.send_json(500, {'error': '저장 데이터를 읽지 못했습니다. 서버 터미널을 확인하세요.'})
            import traceback
            traceback.print_exc()

    def send_json(self, status, data):
        self.send_payload(status, json.dumps(data, ensure_ascii=False, allow_nan=False).encode(), 'application/json; charset=utf-8')

    def send_payload(self, status, payload, content_type):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(payload)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    print(f'가격 탐색기: http://127.0.0.1:{args.port} (종료: Ctrl+C)', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if BACKTEST_JOBS:
            BACKTEST_JOBS.close()
        server.server_close()
