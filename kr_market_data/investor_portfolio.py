"""Period flow totals over all stocks, using immutable daily partitions read-only."""
from pathlib import Path

from .investor_flows import INSTITUTIONS, LABELS, MARKETS, METRICS, date_arg, read_connection


def query_portfolio(root, start, end, investor='8000', institutions=None, markets=MARKETS):
    start, end = date_arg(start), date_arg(end)
    if start > end:
        raise ValueError('시작일은 종료일 이하여야 합니다.')
    if not markets or len(set(markets)) != len(markets) or not set(markets) <= set(MARKETS):
        raise ValueError('KOSPI·KOSDAQ 시장을 선택하세요.')
    if investor == 'custom':
        codes = list(institutions or [])
        if not codes or len(set(codes)) != len(codes) or not set(codes) <= set(INSTITUTIONS):
            raise ValueError('합산할 세부 기관을 하나 이상 선택하세요.')
    elif investor in ('8000', 'foreign_total', '7050'):
        codes = [investor]
    else:
        raise ValueError('개인·외국인·기관 또는 기관 상세를 선택하세요.')
    root = Path(root).resolve()
    db = read_connection(root)
    try:
        db.execute('BEGIN')
        partitions = [dict(r) for r in db.execute('SELECT * FROM partitions ORDER BY date,market')]
        attempts = [dict(r) for r in db.execute(
            'SELECT a.date,a.market,a.status FROM attempts a JOIN '
            '(SELECT MAX(id) id FROM attempts GROUP BY date,market) b ON a.id=b.id '
            "WHERE a.status!='success' AND a.date BETWEEN ? AND ?", (start,end)) if r['market'] in markets]
    finally:
        db.close()
    selected = [r for r in partitions if r['market'] in markets and start <= r['date'] <= end]
    paths = []
    for row in selected:
        path = (root / row['path']).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError('수급 데이터 파일을 찾을 수 없습니다. 수집 상태를 확인하세요.')
        paths.append(str(path))
    known_dates = sorted({r['date'] for r in partitions if start <= r['date'] <= end} | {r['date'] for r in attempts})
    coverage = []
    for market in markets:
        dates = sorted(r['date'] for r in selected if r['market'] == market)
        all_dates = sorted(r['date'] for r in partitions if r['market'] == market)
        coverage.append(dict(market=market, days=len(dates), first=dates[0] if dates else None,
            last=dates[-1] if dates else None, available_first=all_dates[0] if all_dates else None,
            available_last=all_dates[-1] if all_dates else None,
            missing_known_dates=sorted(set(known_dates)-set(dates))))
    items = []
    if paths:
        import duckdb
        # Aggregate in HUGEINT so summing a year of int64 daily amounts cannot overflow.
        columns = ', '.join(f'SUM(CAST({m} AS HUGEINT)) AS {m}' for m in METRICS)
        totals = ', '.join(f'SUM(CASE WHEN complete THEN {m} ELSE NULL END) AS {m}' for m in METRICS)
        with duckdb.connect() as con:
            result = con.execute(f'''
                WITH daily AS (
                    SELECT market,ticker,date,MAX(name) AS name,
                        COUNT(*)=? AND COUNT(DISTINCT investor)=? AS complete,
                        {columns}
                    FROM read_parquet(?, hive_partitioning=false, union_by_name=true)
                    WHERE investor IN (SELECT unnest(?)) AND market IN (SELECT unnest(?))
                        AND date BETWEEN ? AND ?
                    GROUP BY market,ticker,date
                )
                SELECT market,ticker,arg_max(name,date) AS name,MIN(date) AS first_date,MAX(date) AS last_date,
                    COUNT(*) AS observed_days,COUNT(*) FILTER (WHERE complete) AS summed_days,
                    COUNT(*) FILTER (WHERE NOT complete) AS incomplete_days,
                    {totals},
                    BOOL_OR(buy_volume!=0 OR sell_volume!=0 OR buy_value!=0 OR sell_value!=0) AS traded
                FROM daily GROUP BY market,ticker
                HAVING traded OR COUNT(*) FILTER (WHERE NOT complete)>0
                ORDER BY market,ticker
            ''', [len(codes),len(codes),paths,codes,list(markets),start,end])
            fields = [c[0] for c in result.description]
            for values in result.fetchall():
                row = dict(zip(fields, values))
                for metric in METRICS:
                    row[metric] = str(row[metric]) if row[metric] is not None else None
                for key in ('first_date','last_date'):
                    row[key] = str(row[key])[:10]
                items.append(row)
    return dict(start=start,end=end,investor=investor,codes=codes,
        label=' + '.join(LABELS[c] for c in codes),coverage=coverage,unresolved_attempts=attempts,
        items=items,units={'value':'KRW','volume':'shares','encoding':'integer_string'},
        note='기간 내 저장 자료의 매수·매도 차이입니다. 기간 이전 보유량, 현재 보유잔고, 평가금액 또는 수익률을 뜻하지 않습니다.')
