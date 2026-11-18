import { parquetReadObjects } from 'hyparquet/src/index.js';
import { publishedPrices } from '../../cloudflare/price-catalog.js';

const columns = ['date', 'open', 'high', 'low', 'close', 'volume',
  'missing_ohl_with_volume', 'tradable', 'listing_segment'];

export async function onRequestGet({ request, env }) {
  const params = new URL(request.url).searchParams;
  const security = publishedPrices.find(item =>
    item.ticker === params.get('ticker') && item.market === params.get('market'));
  const basis = params.get('basis');
  if (!security || !Object.hasOwn(security.series, basis)) {
    return Response.json({ error: '배포된 가격 이력이 없습니다.' }, { status: 404 });
  }
  if (!env.MARKET_DATA) {
    return Response.json({ error: 'MARKET_DATA 바인딩을 확인하세요.' }, { status: 503 });
  }

  const series = security.series[basis];
  const file = await env.MARKET_DATA.get(series.key);
  if (!file) {
    return Response.json({ error: 'R2에서 해당 가격 파일을 찾을 수 없습니다.' }, { status: 404 });
  }
  const rows = await parquetReadObjects({ file: await file.arrayBuffer(), columns });
  const items = rows.map(row => ({
    date: row.date.toISOString().slice(0, 10),
    open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume,
    warning: row.missing_ohl_with_volume, tradable: row.tradable, segment: row.listing_segment,
  }));
  return Response.json({
    ticker: security.ticker, market: security.market, basis, as_of: security.as_of,
    missing_sessions: series.missing_sessions, items,
  }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
