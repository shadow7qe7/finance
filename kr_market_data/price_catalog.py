def securities_from_catalog(db):
    names = {r['ticker']: r['name'] for r in db.execute(
        'SELECT ticker,name FROM snapshots WHERE name IS NOT NULL ORDER BY as_of')}
    latest = db.execute('SELECT MAX(as_of) FROM snapshots').fetchone()[0]
    active = {r[0] for r in db.execute('SELECT ticker FROM snapshots WHERE as_of=?', (latest,))}
    rows = db.execute('SELECT ticker,market,MIN(first_date) first,MAX(last_date) last,'
                      'MAX(request_end) as_of FROM series GROUP BY ticker,market ORDER BY market,ticker')
    return {'as_of': latest, 'items': [{**dict(r), 'name': names.get(r['ticker']) or r['ticker'],
            'active': r['ticker'] in active} for r in rows]}


def analysis_metadata(row, quality):
    return {
        'quality_version': quality.get('quality_version'),
        'reference_unavailable': bool(quality.get('reference_unavailable')),
        'bad_dates': quality.get('missing_ohl_with_volume_dates', []),
        'sha256': row['sha256'], 'fetched_at': row['updated_at'], 'path': row['path'],
    }
