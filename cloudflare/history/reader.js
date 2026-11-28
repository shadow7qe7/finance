import { parquetReadObjects } from 'hyparquet/src/index.js';
import { decompress } from 'fzstd';

export const FLOW = 'investor-flows/v1/';
export const ETF = 'etf-holdings/v1/';
const compressors = { ZSTD: bytes => decompress(bytes) };

export class BadQuery extends Error {}
export class MissingObject extends Error {}
export function requireValue(valid, message) {
  if (!valid) throw new BadQuery(message);
}
export function day(value) {
  const digits = (value || '').replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  const date = new Date(digits + 'T00:00:00Z');
  requireValue(/^\d{4}-\d\d-\d\d$/.test(digits) && !isNaN(date) &&
    date.toISOString().slice(0, 10) === digits, '올바른 날짜를 입력하세요.');
  return digits;
}
export function ticker(value) {
  requireValue(/^[0-9A-Z]{6}$/.test(value || ''), '유효한 종목 코드를 입력하세요.');
  return value;
}
export function integer(value, fallback, min, max) {
  if (value === null) return fallback;
  const n = Number(value);
  requireValue(/^\d+$/.test(value) && Number.isSafeInteger(n) && n >= min && n <= max, '페이지 범위를 확인하세요.');
  return n;
}
export async function batches(items, callback, width = 4) {
  for (let i = 0; i < items.length; i += width) {
    await Promise.all(items.slice(i, i + width).map(callback));
  }
}

// read() returns a Response; immutable catalogs are shared within one query.
export function historyReader(read) {
  const catalogs = new Map();
  const readJSON = key => read(key).then(response => key.endsWith('.gz')
      ? new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json()
      : response.json());
  const json = (key,{cache=true}={}) => {
    if (!cache) return readJSON(key);
    if (!catalogs.has(key)) catalogs.set(key,readJSON(key));
    return catalogs.get(key);
  };
  async function parquet(key, options = {}) {
    const file = await (await read(key)).arrayBuffer();
    return parquetReadObjects({ file, compressors, ...options });
  }
  return { json, parquet };
}

export async function flowParts(reader, index) {
  if (index.partitions) return index.partitions;
  const parts = { KOSPI: {}, KOSDAQ: {} };
  await batches(Object.entries(index.days), async ([date, key]) => {
    const entries = await reader.json(key);
    for (const [market, part] of Object.entries(entries)) parts[market][date] = part;
  });
  return parts;
}
export async function etfDates(reader, index, code) {
  if (index.ticker_shards) {
    const shard = index.ticker_shards[code.slice(0, 3)];
    return shard ? (await reader.json(shard))[code] || {} : {};
  }
  const dates = {};
  await batches(Object.entries(index.days), async ([date, key]) => {
    const part = (await reader.json(key))[code];
    if (part) dates[date] = part;
  });
  return dates;
}
export async function holdings(reader, part, code) {
  if (!part) return null;
  if (!part.count) return [];
  const rows = await reader.parquet(part.key,{filter:{ticker:code}});
  return extractHoldings(rows, code, part.count);
}
export function extractHoldings(rows, code, count) {
  const selected = rows.filter(row => row.ticker === code);
  if (selected.length !== count) throw new Error('ETF 구성종목 개수와 게시 목록이 다릅니다.');
  return selected.sort((a,b) => Number(a.ordinal) - Number(b.ordinal)).map(row => ({
    code: row.code, name: row.name, quantity: row.quantity, amount: row.amount,
    market_value: row.market_value, weight: row.weight,
  }));
}
