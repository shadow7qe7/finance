"""Read immutable versions via the existing conservative analysis loader."""
import hashlib
from pathlib import Path
import sqlite3
import pandas as pd
from ..review import load_for_analysis


class FrozenStore:
    def __init__(self, root, rows):
        self.root, self.rows = root, rows

    def previous(self, ticker, market, basis):
        return self.rows.get((ticker, market, basis))


def snapshots(root, targets):
    root = Path(root).resolve()
    if not (root / 'catalog.sqlite').exists():
        raise ValueError('가격 데이터가 없습니다. 먼저 collect를 실행하세요.')
    db = sqlite3.connect((root / 'catalog.sqlite').as_uri() + '?mode=ro', uri=True, timeout=10)
    db.row_factory = sqlite3.Row
    try:
        db.execute('BEGIN')
        rows = {}
        for t in targets:
            basis = 'etf_provider' if t['market'] == 'ETF' else 'adjusted'
            key = (t['ticker'], t['market'], basis)
            row = db.execute('SELECT * FROM series WHERE ticker=? AND market=? AND basis=?', key).fetchone()
            if row:
                rows[key] = dict(row)
        return FrozenStore(root, rows)
    finally:
        db.close()


def load(store, target):
    key = (target['ticker'], target['market'], 'etf_provider' if target['market'] == 'ETF' else 'adjusted')
    row = store.previous(*key)
    if not row:
        raise ValueError('선택한 가격 기준의 수집 자료가 없습니다.')
    path = (store.root / row['path']).resolve()
    if not path.is_relative_to(store.root) or not path.is_file():
        raise ValueError('저장된 가격 파일을 찾을 수 없습니다.')
    if hashlib.sha256(path.read_bytes()).hexdigest() != row['sha256']:
        raise ValueError('가격 파일 해시가 일치하지 않습니다.')
    try:
        frame = load_for_analysis(store, *key).sort_values('date').reset_index(drop=True)
    except ValueError as exc:
        raise ValueError('가격 이력·원주가 참조·상장 구간 검토가 필요합니다: ' + str(exc)) from None
    if frame.empty or len(frame) > 20000 or frame.date.duplicated().any():
        raise ValueError('가격 자료가 비어 있거나 중복 또는 조회 한도 초과입니다.')
    return Dataset(frame, dict(ticker=key[0], market=key[1], basis=key[2], sha256=row['sha256'],
                              path=row['path'], as_of=row['request_end'], fetched_at=row['updated_at']))


class Dataset:
    def __init__(self, frame, metadata=None):
        self.frame = frame.reset_index(drop=True)
        self.metadata = metadata or {}
        self.dates = self.frame.date.dt.strftime('%Y-%m-%d').tolist()
        self.close = self.frame.close.to_numpy(dtype=float)
        self.open = self.frame.open.to_numpy(dtype=float)
        self.tradable = self.frame.tradable.to_numpy(dtype=bool)
        self.cache = {}

    def interval(self, start, end):
        import bisect
        lo, hi = bisect.bisect_left(self.dates, start), bisect.bisect_right(self.dates, end)
        if hi - lo < 2:
            raise ValueError('선택 기간에 최소 2거래일의 가격이 필요합니다.')
        if pd.Timestamp(self.dates[lo]) - pd.Timestamp(start) > pd.Timedelta(days=7):
            raise ValueError('시작일의 가격 자료가 부족합니다. 수집·상장 시작일을 확인하세요.')
        if pd.Timestamp(end) - pd.Timestamp(self.dates[hi-1]) > pd.Timedelta(days=7):
            raise ValueError('종료일까지 가격 자료가 없습니다. 최신 데이터를 수집하세요.')
        return lo, hi
