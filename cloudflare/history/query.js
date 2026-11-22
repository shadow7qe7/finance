import { flowQuery } from './flows.js';
import { searchQuery } from './search.js';
import { holdingsQuery } from './holdings.js';
import { BadQuery } from './reader.js';

export const planType = 'application/vnd.orca.history-plan+json';
export function query(route,params,reader) {
  switch(route) {
    case 'investor-flows':
    case 'investor-portfolio':
    case 'investor-flow-status': return flowQuery(route,params,reader);
    case 'etf-search': return searchQuery(params,reader);
    case 'etf-holdings': return holdingsQuery(params,reader);
    default: throw new BadQuery('지원하지 않는 조회입니다.');
  }
}
