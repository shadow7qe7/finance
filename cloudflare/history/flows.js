import { FLOW, day, ticker, requireValue, flowParts, batches } from './reader.js';

const markets = ['KOSPI', 'KOSDAQ'];
const institutions = ['1000','2000','3000','3100','4000','5000','6000'];
const labels = {1000:'금융투자',2000:'보험',3000:'투신',3100:'사모',4000:'은행',5000:'기타금융',6000:'연기금',
  7050:'기관합계',7100:'기타법인',8000:'개인',9000:'외국인',9001:'기타외국인',9999:'전체',foreign_total:'외국인합계'};
const metrics = ['buy_volume','sell_volume','net_volume','buy_value','sell_value','net_value'];
const units = {value:'KRW',volume:'shares',encoding:'integer_string'};
const within = (dates,start,end) => dates.filter(d => d >= start && d <= end).sort();
const zeros = () => Object.fromEntries(metrics.map(m => [m,0n]));
function selection(values, allowed) {
  return values.length > 0 && new Set(values).size === values.length && values.every(v => allowed.includes(v));
}
export async function flowQuery(route, params, reader) {
  const index = await reader.json(FLOW + 'index.json');
  const parts = await flowParts(reader,index);
  const attempts = index.attempts || [];
  if (route === 'investor-flow-status') {
    const status = Object.entries(parts).filter(([,entries]) => Object.keys(entries).length).sort().map(([market,entries]) => {
      const dates = Object.keys(entries).sort();
      return {market,first_date:dates[0],last_date:dates.at(-1),days:dates.length,
        rows:Object.values(entries).reduce((n,part) => n + part.rows, 0)};
    });
    return {markets:status,latest_attempts:attempts};
  }
  if (route === 'investor-portfolio') return portfolio(params,reader,parts,attempts);
  const code = ticker(params.get('ticker')), market = params.get('market') || 'KOSPI';
  const investor = params.get('investor');
  const start = day(params.get('start') || '2026-01-01'), end = day(params.get('end') || '9999-12-31');
  requireValue(start <= end && markets.includes(market) && (!investor || Object.hasOwn(labels,investor)), '조회 조건을 확인하세요.');
  let dates = within(Object.keys(parts[market] || {}),start,end);
  if (params.has('sessions')) {
    const n = params.get('sessions');
    requireValue(['5','10','15','20'].includes(n),'5·10·15·20거래일 중에서 선택하세요.');
    dates = dates.slice(-Number(n));
  }
  const byDate = new Map();
  const recent = index.recent?.[market];
  if (recent && dates.every(d => recent.dates.includes(d))) {
    const range = recent.ranges.find(r => r.first <= code && r.last >= code);
    if (range) {
      const pack = await reader.json(range.key);
      for (const values of pack.tickers[code] || []) {
        const row = Object.fromEntries(pack.fields.map((f,i) => [f,values[i]]));
        if (!dates.includes(row.date) || (investor && row.investor !== investor)) continue;
        row.observation ||= 'reported';
        if (!byDate.has(row.date)) byDate.set(row.date,[]);
        byDate.get(row.date).push(row);
      }
    }
  } else await batches(dates, async date => {
    const rows = await reader.parquet(parts[market][date].key,{filter:{ticker:code}});
    byDate.set(date,rows.filter(r => r.ticker === code && (!investor || r.investor === investor))
      .sort((a,b) => a.investor.localeCompare(b.investor)).map(r => {
        for (const metric of metrics) r[metric] = String(r[metric]);
        r.schema_version = Number(r.schema_version || 1);
        r.observation ||= 'reported';
        return r;
      }));
  });
  return {ticker:code,market,start,end:params.has('end') ? end : null,schema_version:2,
    as_of:dates.at(-1) || null,stored_dates:dates,source:'pykrx/krx',units,investors:labels,
    unresolved_attempts:attempts.filter(r => r.market === market && r.status !== 'success' && r.date >= start && r.date <= end),
    items:dates.flatMap(date => byDate.get(date) || [])};
}
async function portfolio(params,reader,parts,attempts) {
  const start = day(params.get('start')), end = day(params.get('end'));
  const selected = (params.get('markets') ?? markets.join(',')).split(',');
  const investor = params.get('investor') || '8000';
  const codes = investor === 'custom' ? (params.get('institutions') || '').split(',') : [investor];
  requireValue(start <= end && selection(selected,markets),'시장과 기간을 확인하세요.');
  requireValue(selection(codes,investor === 'custom' ? institutions : ['8000','7050','foreign_total']), '투자자 유형을 확인하세요.');
  const unresolved = attempts.filter(r => r.status !== 'success' && selected.includes(r.market) && r.date >= start && r.date <= end);
  const known = within([...new Set([...Object.keys(parts.KOSPI),...Object.keys(parts.KOSDAQ),...unresolved.map(r => r.date)])],start,end);
  const tasks = [];
  const coverage = selected.map(market => {
    const all = Object.keys(parts[market]).sort(), dates = within(all,start,end);
    tasks.push(...dates.map(date => ({market,date,key:parts[market][date].key})));
    return {market,days:dates.length,first:dates[0] || null,last:dates.at(-1) || null,available_first:all[0] || null,
      available_last:all.at(-1) || null,missing_known_dates:known.filter(d => !parts[market][d])};
  });
  const totals = new Map();
  await batches(tasks,async ({market,date,key}) => {
    const rows = await reader.parquet(key,{columns:['ticker','name','investor',...metrics]});
    const daily = new Map();
    for (const r of rows) {
      if (!codes.includes(r.investor)) continue;
      let group = daily.get(r.ticker);
      if (!group) daily.set(r.ticker,group = {name:r.name,count:0,codes:new Set(),...zeros()});
      group.count++; group.codes.add(r.investor);
      for (const metric of metrics) group[metric] += BigInt(r[metric]);
    }
    for (const [ticker,r] of daily) {
      const id = market + '/' + ticker;
      let total = totals.get(id);
      if (!total) totals.set(id,total = {market,ticker,name:r.name,first_date:date,last_date:date,
        observed_days:0,summed_days:0,incomplete_days:0,traded:false,...zeros()});
      if (date < total.first_date) total.first_date = date;
      if (date >= total.last_date) { total.last_date = date; total.name = r.name; }
      total.observed_days++;
      total.traded ||= !!(r.buy_value || r.sell_value || r.buy_volume || r.sell_volume);
      if (r.count !== codes.length || r.codes.size !== codes.length) {total.incomplete_days++; continue;}
      total.summed_days++;
      for (const metric of metrics) total[metric] += r[metric];
    }
  });
  const items = [...totals.values()].filter(r => r.traded || r.incomplete_days)
    .sort((a,b) => a.market.localeCompare(b.market) || a.ticker.localeCompare(b.ticker));
  for (const r of items) for (const metric of metrics) r[metric] = r.summed_days ? String(r[metric]) : null;
  return {start,end,investor,codes,label:codes.map(c => labels[c]).join(' + '),coverage,units,unresolved_attempts:unresolved,items};
}
