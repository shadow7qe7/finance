import { ETF,FLOW,day,ticker,integer,requireValue,etfDates,holdings,batches } from './reader.js';

export function decimal(a,b,subtract=false) {
  if (a == null || b == null) return null;
  const scale = Math.max((a.split('.')[1] || '').length,(b.split('.')[1] || '').length);
  const scaled = v => BigInt(v.replace('.','') + '0'.repeat(scale-(v.split('.')[1] || '').length));
  const n = scaled(a) + (subtract ? -scaled(b) : scaled(b));
  if (!scale) return String(n);
  const digits = String(n < 0n ? -n : n).padStart(scale+1,'0');
  return (n < 0n ? '-' : '') + digits.slice(0,-scale) + '.' + digits.slice(-scale);
}
export function shortCode(code) {return /^KR7[0-9A-Z]{8}[0-9]$/i.test(code) ? code.slice(3,9) : code;}
function grouped(items) {
  const groups = new Map();
  for (const item of items) {
    const id = shortCode(item.code);
    const key = JSON.stringify(id ? ['code',id] : ['name',item.name]);
    const current = groups.get(key);
    if (!current) groups.set(key,{...item});
    else for (const field of ['weight','quantity']) current[field] = decimal(current[field],item[field]);
  }
  return groups;
}
function compare(left,right) {
  const rows = [];
  for (const id of new Set([...left.keys(),...right.keys()])) {
    const a = left.get(id), b = right.get(id);
    const row = {key:JSON.parse(id),code:(b || a).code,name:(b || a).name,change:!a ? 'added' : !b ? 'removed' : 'held'};
    for (const field of ['weight','quantity']) {
      const x = a ? a[field] : '0', y = b ? b[field] : '0';
      row['before_'+field] = x; row['after_'+field] = y; row['delta_'+field] = decimal(y,x,true);
    }
    rows.push(row);
  }
  return rows;
}
function kind(row) {
  if (row.change !== 'held') return row.change;
  if (Number(row.delta_weight)) return Number(row.delta_weight)>0 ? 'increased' : 'decreased';
  if (row.delta_weight == null || row.delta_quantity == null) return 'unknown';
  return Number(row.delta_quantity) ? 'quantity' : 'unchanged';
}
export async function holdingsQuery(params,reader) {
  const code = ticker(params.get('ticker'));
  const requested = params.has('date') ? day(params.get('date')) : null;
  const start = params.has('start') ? day(params.get('start')) : null;
  const end = params.has('end') ? day(params.get('end')) : null;
  requireValue((!start && !end) || (start && end && start <= end && !requested),'시작일과 종료일을 확인하세요.');
  const index = await reader.json(ETF+'index.json');
  const parts = await etfDates(reader,index,code);
  const dates = Object.keys(parts).sort(), failed = index.failed?.[code] || [];
  if (params.get('mode') === 'history' || params.has('component')) {
    requireValue(start && end && Date.parse(end)-Date.parse(start) <= 366*86400000,'최대 366일 범위로 조회하세요.');
    return history(params,reader,index,parts,code,start,end,failed);
  }
  const date = end || requested || dates.at(-1);
  const items = await holdings(reader,parts[date],code);
  let comparison = null;
  if (start) {
    const before = start === date ? items : await holdings(reader,parts[start],code);
    const available = !!before && !!items;
    comparison = {start,end,available,items:available ? compare(grouped(before),grouped(items)) : []};
  }
  return {ticker:code,as_of:items ? date : null,fetched_at:parts[date]?.fetched_at || null,
    items:items || [],available_dates:dates,failed_dates:failed,latest_attempt:index.attempts?.[code] || null,
    source:'KRX Portfolio Deposit File (PDF)',requested_date:requested,comparison};
}
async function history(params,reader,index,parts,code,start,end,failed) {
  const filter = params.get('filter') || 'all';
  requireValue(['all','added','removed','increased','decreased'].includes(filter),'변동 필터를 확인하세요.');
  let component = null;
  if (params.has('component')) {
    let key;
    try {key = JSON.parse(params.get('component'));} catch {}
    requireValue(Array.isArray(key) && key.length===2 && ['code','name'].includes(key[0]) &&
      typeof key[1] === 'string' && key[1].length && key[1].length<=500,'구성종목 식별자를 확인하세요.');
    component = JSON.stringify(key);
  }
  const offset = integer(params.get('offset'),0,0,Number.MAX_SAFE_INTEGER), limit = integer(params.get('limit'),50,1,100);
  const between = d => d >= start && d <= end;
  const flowIndex = await reader.json(FLOW+'index.json');
  const days = [...new Set([start,end,...Object.keys(index.days),...(index.observed || []),...Object.keys(flowIndex.days)])].filter(between).sort();
  const summary = {added:0,removed:0,increased:0,decreased:0,quantity:0,unknown:0};
  const result = {ticker:code,start,end,available_dates:Object.keys(parts).filter(between).sort(),missing_dates:[],
    failed_dates:failed.filter(between),basis:'저장된 거래일·수집 기록 기준',series:[],
    history:{items:[],total:0,offset,limit,filter,summary,compared_intervals:0}};
  let previous, previousDate, retained = [];
  for (let i=0;i<days.length;i+=4) {
    const chunk = days.slice(i,i+4);
    const snapshots = await Promise.all(chunk.map(date => holdings(reader,parts[date],code)));
    for (const [j,date] of chunk.entries()) {
      const items = snapshots[j], groups = items?.length ? grouped(items) : null;
      if (!groups) result.missing_dates.push(date);
      if (component) {
        const item = groups?.get(component);
        result.series.push({date,available:!!groups,present:groups ? !!item : null,weight:item?.weight ?? null,quantity:item?.quantity ?? null});
      } else if (previous && groups) {
        result.history.compared_intervals++;
        const events = [];
        for (const row of compare(previous,groups)) {
          const change = kind(row);
          if (change === 'unchanged') continue;
          summary[change]++;
          if (filter === 'all' || filter === change) events.push({...row,kind:change,date,previous_date:previousDate});
        }
        result.history.total += events.length;
        events.sort((a,b) => Math.abs(Number(b.delta_weight))-Math.abs(Number(a.delta_weight)));
        retained = events.concat(retained).slice(0,offset+limit);
      }
      previous = groups; previousDate = date;
    }
  }
  result.history.items = retained.slice(offset);
  return result;
}
