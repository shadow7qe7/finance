import { publishedPrices } from '../../cloudflare/price-catalog.js';

export function onRequestGet() {
  const items = publishedPrices.map(({ series, ...security }) => security);
  const asOf = items.map(item => item.as_of).sort().at(-1);
  return Response.json({ as_of: asOf, items });
}
