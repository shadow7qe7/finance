import { ETF, integer, requireValue, batches, extractHoldings } from './reader.js';
import { shortCode, decimal } from './holdings.js';

function parse(query) {
  requireValue(query.length <= 500,'검색식은 500자 이하로 입력하세요.');
  const tokens = [], terms = new Set(), positive = new Set();
  const lex = /\s+|"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+/gy;
  for (let i=0;i<query.length;) {
    const match = lex.exec(query);
    requireValue(match,'큰따옴표가 닫혔는지 확인하세요.');
    i = lex.lastIndex;
    const word = match[0];
    if (!word.trim()) continue;
    if (/^(?:AND|OR|NOT|\(|\))$/i.test(word)) tokens.push({kind:word.toUpperCase()});
    else {
      let value = word;
      if (word.startsWith('"')) {
        try {value=JSON.parse(word).trim();} catch {requireValue(false,'따옴표 안의 검색어를 확인하세요.');}
      }
      requireValue(value.length > 0 && value.length<=100 && !/[\x00-\x1f]/.test(value),'구성종목 이름 또는 코드를 1~100자로 입력하세요.');
      tokens.push({kind:'term',value});
    }
    requireValue(tokens.length<=100,'검색 조건이 너무 많습니다.');
  }
  let pos = 0;
  function take(kind) {if (tokens[pos]?.kind !== kind) return false; pos++; return true;}
  function atom(depth,include) {
    requireValue(depth<=16,'괄호 또는 NOT 중첩은 16단계까지 가능합니다.');
    if (take('NOT')) {const test=atom(depth+1,!include); return hits => !test(hits);}
    if (take('(')) {const test=expression(depth+1,include); requireValue(take(')'),'닫는 괄호가 필요합니다.'); return test;}
    const token = tokens[pos++];
    requireValue(token?.kind==='term','구성종목 조건을 입력하세요.');
    terms.add(token.value); if (include) positive.add(token.value);
    return hits => hits.get(token.value).length>0;
  }
  function and(depth,include) {
    const nodes=[atom(depth,include)];
    while(take('AND')) nodes.push(atom(depth,include));
    return hits => nodes.every(test => test(hits));
  }
  function expression(depth,include) {
    const nodes=[and(depth,include)];
    while(take('OR')) nodes.push(and(depth,include));
    return hits => nodes.some(test => test(hits));
  }
  const test=tokens.length ? expression(0,true) : () => true;
  requireValue(pos===tokens.length,'조건 사이에 AND·OR를 넣고 괄호 짝을 확인하세요.');
  return {terms:[...terms],positive:[...positive],test};
}
const normal = s => (s || '').normalize('NFKC').toLowerCase().replace(/\s/g,'');
function matcher(term) {
  const value = shortCode(normal(term));
  const identifier = /^(?:[0-9a-z]{6}|[a-z]{2}[0-9a-z]{10})$/.test(value) && /\d/.test(value);
  return item => value===shortCode(normal(item.code)) || (!identifier && normal(item.name).includes(value));
}
export async function searchQuery(params,reader) {
  const query=params.get('q') || '', {terms,positive,test}=parse(query);
  const offset=integer(params.get('offset'),0,0,Number.MAX_SAFE_INTEGER), limit=integer(params.get('limit'),50,1,100);
  const sort=params.get('sort') || 'ticker', weightTerm=params.get('weight_term') || '';
  requireValue(['ticker','weight_desc','weight_asc'].includes(sort) && (!weightTerm || positive.includes(weightTerm)),'비중 정렬 조건을 확인하세요.');
  const matchers=terms.map(term => [term,matcher(term)]);
  const [index,securities]=await Promise.all([reader.json(ETF+'index.json'),reader.json('securities')]);
  requireValue(index.latest,'최신 ETF 검색 색인을 게시하세요.');
  const names = new Map(securities.items.filter(s => s.market==='ETF').map(s => [s.ticker,s.name]));
  const known = new Set([...names.keys(),...Object.keys(index.attempts || {})]);
  const groups=new Map(), available=[], found=[];
  for (const [ticker,part] of Object.entries(index.latest)) {
    if (!part.count) continue;
    known.add(ticker); available.push([ticker,part.as_of]);
    if (!groups.has(part.key)) groups.set(part.key,[]);
    groups.get(part.key).push([ticker,part]);
  }
  await batches([...groups],async ([key,entries]) => {
    const rows = await reader.parquet(key);
    const byTicker = new Map();
    for (const row of rows) {
      if (!byTicker.has(row.ticker)) byTicker.set(row.ticker,[]);
      byTicker.get(row.ticker).push(row);
    }
    for (const [ticker,part] of entries) {
      const items=extractHoldings(byTicker.get(ticker) || [],ticker,part.count);
      const hits=new Map(matchers.map(([term,matches]) => [term,items.flatMap((item,i) => matches(item) ? [i] : [])]));
      if (!test(hits)) continue;
      const evidence=[...new Set(positive.flatMap(t => hits.get(t)))].sort((a,b)=>a-b);
      const selected=weightTerm ? hits.get(weightTerm) : evidence;
      const weight=positive.length ? selected.reduce((sum,i) => decimal(sum,items[i].weight),'0') : null;
      found.push({ticker,name:names.get(ticker) || ticker,as_of:part.as_of,holdings_count:items.length,
        latest_attempt_failed:index.attempts?.[ticker]?.status==='failed',sort_weight:weight,
        matched_count:evidence.length,matched_holdings:evidence.slice(0,12).map(i=>items[i])});
    }
  });
  found.sort((a,b) => {
    if (sort!=='ticker') {
      if ((a.sort_weight==null)!==(b.sort_weight==null)) return a.sort_weight==null ? 1 : -1;
      const diff=Number(decimal(a.sort_weight,b.sort_weight,true));
      if (diff) return sort==='weight_asc' ? diff : -diff;
    }
    return a.ticker.localeCompare(b.ticker);
  });
  const days=available.map(([,day])=>day).sort(), latest=days.at(-1) || null;
  return {query,sort,weight_term:weightTerm,positive_terms:positive,total:found.length,items:found.slice(offset,offset+limit),
    offset,limit,searched_etfs:available.length,known_etfs:known.size,missing_etfs:known.size-available.length,
    oldest_date:days[0] || null,latest_date:latest,older_etfs:days.filter(d => d!==latest).length,
    failed_etfs:available.filter(([ticker]) => index.attempts?.[ticker]?.status==='failed').length};
}
