"""Read-only local viewer. Run with .venv\Scripts\python.exe scripts/serve_price_viewer.py."""
import argparse
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
import sys
from urllib.parse import parse_qs, urlsplit

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from kr_market_data.lifecycle import annotate
from kr_market_data.storage import with_quality_flags
from kr_market_data.investor_flows import query_flows, flow_status

CONFIG = json.loads((ROOT / 'config.json').read_text(encoding='utf-8'))
DATA = (ROOT / CONFIG['data_dir']).resolve()


def connection():
    db = sqlite3.connect((DATA / 'catalog.sqlite').as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    return db


def securities():
    db = connection()
    try:
        names = {r['ticker']: r['name'] for r in db.execute(
            'SELECT ticker,name FROM snapshots WHERE name IS NOT NULL ORDER BY as_of')}
        latest = db.execute('SELECT MAX(as_of) FROM snapshots').fetchone()[0]
        active = {r[0] for r in db.execute('SELECT ticker FROM snapshots WHERE as_of=?', (latest,))}
        rows = db.execute('SELECT ticker,market,MIN(first_date) first,MAX(last_date) last,MAX(request_end) as_of FROM series GROUP BY ticker,market ORDER BY market,ticker').fetchall()
        return {'as_of': latest, 'items': [{**dict(r), 'name': names.get(r['ticker']) or r['ticker'],
            'active': r['ticker'] in active} for r in rows]}
    finally:
        db.close()


@lru_cache(maxsize=24)
def read_prices(path, ticker, market):
    absolute = (DATA / path).resolve()
    if not absolute.is_relative_to(DATA):
        raise ValueError('Invalid data path')
    frame = annotate(with_quality_flags(pd.read_parquet(absolute)), ticker, market)
    records = []
    for row in frame.itertuples():
        records.append({'date': row.date.strftime('%Y-%m-%d'),
            'open': float(row.open), 'high': float(row.high), 'low': float(row.low),
            'close': float(row.close), 'volume': float(row.volume),
            'warning': bool(row.missing_ohl_with_volume), 'tradable': bool(row.tradable),
            'segment': row.listing_segment})
    return records


def prices(ticker, market, basis):
    db = connection()
    try:
        row = db.execute('SELECT * FROM series WHERE ticker=? AND market=? AND basis=?',
                         (ticker, market, basis)).fetchone()
        if row is None:
            raise LookupError('저장된 가격 이력이 없습니다.')
        q = json.loads(row['quality_json'])
        return {'ticker': ticker, 'market': market, 'basis': basis, 'as_of': row['request_end'],
                'missing_sessions': q.get('missing_sessions', []),
                'items': read_prices(row['path'], ticker, market)}
    finally:
        db.close()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlsplit(self.path)
        try:
            if parsed.path in ('/', '/price-viewer.html'):
                self.send_payload(200, (ROOT / 'web/price-viewer.html').read_bytes(), 'text/html; charset=utf-8')
            elif parsed.path in ('/investor-flows.js', '/indicators.js', '/price-panel.js', '/price-viewer.js', '/price-viewer.css'):
                content_type = 'text/css' if parsed.path.endswith('.css') else 'text/javascript'
                self.send_payload(200, (ROOT / 'web' / parsed.path[1:]).read_bytes(), content_type + '; charset=utf-8')
            elif parsed.path == '/api/securities':
                self.send_json(200, securities())
            elif parsed.path == '/api/prices':
                query = parse_qs(parsed.query)
                self.send_json(200, prices(*(query.get(k, [''])[0] for k in ('ticker','market','basis'))))
            elif parsed.path == '/api/investor-flows':
                query = parse_qs(parsed.query)
                self.send_json(200, query_flows(DATA,
                    ticker=query.get('ticker', [''])[0], market=query.get('market', ['KOSPI'])[0],
                    start=query.get('start', ['2026-01-01'])[0], end=query.get('end', [None])[0],
                    investor=query.get('investor', [None])[0],
                    sessions=int(query['sessions'][0]) if 'sessions' in query else None))
            elif parsed.path == '/api/investor-flow-status':
                self.send_json(200, flow_status(DATA))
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
        server.server_close()
