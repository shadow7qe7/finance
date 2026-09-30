"""Replay incremental merge on real legacy files; no network or data writes."""
import hashlib
import json
from pathlib import Path
import sqlite3
import sys

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from kr_market_data.collector import Collector
from kr_market_data.storage import with_quality_flags


def main():
    db = sqlite3.connect((ROOT / 'data/catalog.sqlite').as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    collector = Collector(None, None, {'adjusted_min_overlap_sessions': 3})
    results = []
    for ticker, basis in [('282330','adjusted'), ('138930','raw'), ('138930','adjusted'), ('001460','raw'), ('001460','adjusted')]:
        row = db.execute('SELECT * FROM series WHERE ticker=? AND basis=?', (ticker,basis)).fetchone()
        path = ROOT / 'data' / row['path']
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        legacy = pd.read_parquet(path)
        old = with_quality_flags(legacy)
        # Simulated new session with unchanged overlap; retained historical
        # columns/dtypes come directly from the user's actual Parquet file.
        start = old.date.max() - pd.Timedelta(days=10)
        new = old.loc[old.date >= start].copy()
        next_day = old.iloc[-1:].copy()
        next_day['date'] = old.date.max() + pd.offsets.BDay(1)
        new = pd.concat([new, next_day], ignore_index=True)
        calendar = pd.DatetimeIndex(pd.concat([old.date, next_day.date]).drop_duplicates())
        if basis == 'adjusted':
            assert collector.adjusted_compatible(old, new, ticker, start, row['request_end'], calendar)
        combined = pd.concat([old,new]).drop_duplicates('date',keep='last').sort_values('date')
        # This is where raw failed with a legacy bool/NaN mask.
        combined.loc[combined.missing_ohl_with_volume, 'date'].dt.strftime('%Y-%m-%d').tolist()
        assert not combined.missing_ohl_with_volume.isna().any()
        pd.testing.assert_frame_equal(combined.iloc[:len(legacy)][list(legacy.columns)].reset_index(drop=True), legacy.reset_index(drop=True))
        assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
        results.append({'ticker': ticker, 'basis': basis, 'legacy_missing_flag': 'missing_ohl_with_volume' not in legacy,
                        'incremental_replay': 'passed', 'original_file_unchanged': True})
    db.close()
    output = {'network_requests': 0, 'synthetic_new_session': True, 'checks': results}
    (ROOT / 'reports/legacy-incremental-validation.json').write_text(json.dumps(output,indent=2), encoding='utf-8')
    print(json.dumps(output,indent=2))


if __name__ == '__main__':
    main()
