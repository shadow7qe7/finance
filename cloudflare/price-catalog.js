// Keep the initial chart available until the first full publication.
const initialSecurity = {
  ticker: '005930',
  market: 'KOSPI',
  name: '삼성전자',
  active: true,
  first: '2010-01-04',
  last: '2026-10-13',
  as_of: '2026-10-13',
  series: {
    raw: { key: '005930/raw/89c444086b004763b715bdcd3c9dbc23.parquet', missing_sessions: [] },
    adjusted: { key: '005930/adjusted/a4d5e9a132394f42a33082f3404e99cb.parquet', missing_sessions: [] },
  },
};

async function loadIndex(bucket) {
  const file = await bucket.get('prices/v1/index.json');
  return file ? file.json() : null;
}

class MissingPriceObject extends Error {}

export async function priceObject(bucket, key) {
  const file = await bucket.get(key);
  if (!file) throw new MissingPriceObject('R2에서 게시한 가격 자료를 찾을 수 없습니다.');
  return file;
}

// A request may have read the old index just before the writer switched it.
export async function withPriceCatalog(bucket, read) {
  try {
    return await read(await loadIndex(bucket));
  } catch (error) {
    if (!(error instanceof MissingPriceObject)) throw error;
    return read(await loadIndex(bucket));
  }
}

export async function securitiesResponse(bucket, index) {
  if (!index) {
    const { series, ...item } = initialSecurity;
    return Response.json({ as_of: item.as_of, items: [item] });
  }
  const catalog = await priceObject(bucket, index.securities);
  return new Response(catalog.body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

export async function lookupSeries(bucket, index, ticker, market, basis) {
  if (!index) {
    if (ticker !== initialSecurity.ticker || market !== initialSecurity.market) return null;
    return { ...initialSecurity.series[basis], as_of: initialSecurity.as_of };
  }
  const key = index.shards[ticker.slice(0, 2)];
  if (!key) return null;
  const file = await priceObject(bucket, key);
  const entries = await file.json();
  return entries[`${market}/${ticker}`]?.[basis];
}
