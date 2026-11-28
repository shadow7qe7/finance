import { historyReader, BadQuery, MissingObject } from './reader.js';
import { query,planType } from './query.js';
import { withPriceCatalog,securitiesResponse } from '../price-catalog.js';

const immutableFlow = /^investor-flows\/v1\/(?:catalog\/\d{4}-\d\d-\d\d\/[a-f0-9]{64}\.json|views\/(?:recent|portfolio-\d{4}-\d\d)-[a-f0-9]{64}\.json\.gz|data\/(?:KOSPI|KOSDAQ)\/\d{4}-\d\d-\d\d\/[a-f0-9]{32}\.parquet)$/;
const immutableETF = /^etf-holdings\/v1\/(?:catalog\/\d{4}-\d\d-\d\d\/[a-f0-9]{64}\.json|views\/[A-Z0-9]{3}-[a-f0-9]{64}\.json|data\/\d{4}-\d\d-\d\d\/(?:[a-f0-9]{32}|pending-[a-f0-9]{64})\.parquet)$/;
export function publicKey(key) {
  return key==='investor-flows/v1/index.json' || key==='etf-holdings/v1/index.json' || immutableFlow.test(key) || immutableETF.test(key);
}
async function read(bucket,key) {
  if (key==='securities') return withPriceCatalog(bucket,index=>securitiesResponse(bucket,index));
  if (!publicKey(key)) throw new BadQuery('게시 데이터 경로를 확인하세요.');
  const object = await bucket.get(key);
  if (!object) throw new MissingObject('요청한 게시 파일이 없습니다. 새로고침 후 다시 시도하세요.');
  return new Response(object.body,{headers:{
    'Content-Type':key.endsWith('.json') ? 'application/json; charset=utf-8' : 'application/octet-stream',
    'Cache-Control':key.endsWith('/index.json') ? 'no-cache' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options':'nosniff',
  }});
}
function failure(error) {
  const status = error instanceof BadQuery ? 400 : error instanceof MissingObject ? 404 : 503;
  return Response.json({error:status===503 ? '게시 데이터를 읽지 못했습니다.' : error.message},{status});
}
export async function dataResponse({env,request,waitUntil}) {
  try {
    const key = new URL(request.url).searchParams.get('key');
    if (!publicKey(key)) throw new BadQuery('게시 데이터 경로를 확인하세요.');
    const cache = !key.endsWith('/index.json') && globalThis.caches?.default;
    // Canonicalize the cache key so unrelated query parameters cannot duplicate objects.
    const canonical = new URL('/api/history-data',request.url);
    canonical.searchParams.set('key',key);
    const cached = cache && await cache.match(canonical.href);
    if (cached) return cached;
    const response = await read(env.MARKET_DATA,key);
    if (cache) waitUntil(cache.put(canonical.href,response.clone()));
    return response;
  } catch(error) {return failure(error);}
}
export async function respond({env,request}) {
  try {
    const url = new URL(request.url), route = url.pathname.split('/').at(-1);
    if (!env.MARKET_DATA) throw Error('MARKET_DATA');
    const plan = () => Response.json({route,search:url.search,worker:'/history-worker.js'},
      {status:202,headers:{'Content-Type':planType,'Vary':'Accept','Cache-Control':'no-store'}});
    if ((request.headers.get('Accept') || '').includes(planType)) return plan();
    // Direct small queries return JSON. Delegate large reads before exhausting an edge request's R2 budget.
    let reads = 0;
    class QueryBudget extends Error {}
    const aggregating = route==='etf-search' || route==='investor-portfolio' ||
      url.searchParams.has('component') || url.searchParams.get('mode')==='history';
    const reader = historyReader(key => {
      if (++reads>30 || key.includes('/views/portfolio-') || (key.endsWith('.parquet') && (aggregating || route==='investor-flows'))) throw new QueryBudget();
      return read(env.MARKET_DATA,key);
    });
    try {
      const result = await query(route,url.searchParams,reader);
      return Response.json(result,{headers:{'Vary':'Accept','Cache-Control':'no-cache'}});
    } catch(error) {
      if (error instanceof QueryBudget) return plan();
      throw error;
    }
  } catch(error) {return failure(error);}
}
