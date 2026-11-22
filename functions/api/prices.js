import { parquetReadObjects } from 'hyparquet/src/index.js';
import { withPriceCatalog, lookupSeries, priceObject } from '../../cloudflare/price-catalog.js';

const columns = ['date', 'open', 'high', 'low', 'close', 'volume'];

export async function onRequestGet({ request, env }) {
  const params = new URL(request.url).searchParams;
  const ticker = params.get('ticker') || '';
  const market = params.get('market');
  const basis = params.get('basis');
  if (!/^[0-9A-Z]{6}$/.test(ticker) || !['ETF','KOSDAQ','KOSPI'].includes(market) ||
      !(market === 'ETF' ? ['etf_provider'] : ['raw','adjusted']).includes(basis)) {
    return Response.json({ error: '배포된 가격 이력이 없습니다.' }, { status: 404 });
  }
  if (!env.MARKET_DATA) {
    return Response.json({ error: 'MARKET_DATA 바인딩을 확인하세요.' }, { status: 503 });
  }

  try {
    return await withPriceCatalog(env.MARKET_DATA, async index => {
      const series = await lookupSeries(env.MARKET_DATA, index, ticker, market, basis);
      if (!series) return Response.json({ error: '배포된 가격 이력이 없습니다.' }, { status: 404 });
      return readPrices(env.MARKET_DATA, ticker, market, basis, series);
    });
  } catch {
    return Response.json({ error: 'R2 가격 데이터를 읽지 못했습니다.' }, { status: 503 });
  }
}

async function readPrices(bucket, ticker, market, basis, series) {
  const file = await priceObject(bucket, series.key);
  const rows = await parquetReadObjects({ file: await file.arrayBuffer(), columns });
  const items = rows.map(row => {
    const date = row.date.toISOString().slice(0, 10);
    const [open, high, low, close, volume] = [row.open, row.high, row.low, row.close, row.volume].map(Number);
    const traded = volume > 0 && close > 0;
    const warning = traded && open === 0 && high === 0 && low === 0;
    let segment = 'observed_history';
    if (series.current_listing_start) segment = date < series.current_listing_start ? 'prior_listing' : 'current_listing';
    return { date, open, high, low, close, volume, warning, tradable: traded && !warning, segment };
  });
  return Response.json({
    ticker, market, basis, as_of: series.as_of,
    missing_sessions: series.missing_sessions, items,
  }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
