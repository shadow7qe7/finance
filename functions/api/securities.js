import { withPriceCatalog, securitiesResponse } from '../../cloudflare/price-catalog.js';

export async function onRequestGet({ env }) {
  try {
    return await withPriceCatalog(env.MARKET_DATA, index => securitiesResponse(env.MARKET_DATA, index));
  } catch {
    return Response.json({ error: 'R2 종목 목록을 읽지 못했습니다.' }, { status: 503 });
  }
}
