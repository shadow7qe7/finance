import assert from 'node:assert/strict';
import {test} from 'node:test';
import {respond,publicKey,dataResponse} from '../cloudflare/history/edge.js';
import {query} from '../cloudflare/history/query.js';
import {FLOW,ETF} from '../cloudflare/history/reader.js';

test('공개 데이터 경로와 조회 계획 응답',async () => {
  const urls=['prices/v1/publisher.json','a/../etf-holdings/v1/index.json','status.json',null];
  for (const key of urls) assert.equal(publicKey(key),false);
  const env={MARKET_DATA:{get(){throw Error('허용되지 않은 R2 조회');}}};
  const invalid=await dataResponse({env,request:new Request('https://example.org/api/history-data?key=status.json')});
  assert.equal(invalid.status,400);
  const request=new Request('https://example.org/api/investor-portfolio?investor=8000',{headers:{Accept:'application/vnd.orca.history-plan+json'}});
  const plan=await respond({request,env});
  assert.equal(plan.status,202);
  assert.deepEqual(await plan.json(),{route:'investor-portfolio',search:'?investor=8000',worker:'/history-worker.js'});
});

test('포트폴리오는 불완전 기관 거래일을 표시하며 원 단위 정밀도를 보존한다',async () => {
  const row=(investor,value)=>({investor,name:'예시',ticker:'005930',buy_value:value,sell_value:0n,net_value:value,
    buy_volume:1n,sell_volume:0n,net_volume:1n});
  const days={'2026-01-02':{key:'a'},'2026-01-05':{key:'b'}};
  const reader={json:async()=>({partitions:{KOSPI:days,KOSDAQ:{}},attempts:[]}),
    parquet:async key=> key==='a' ? [row('1000',9007199254740993n),row('6000',1n)] : [row('6000',4n)]};
  const p=new URLSearchParams({investor:'custom',institutions:'1000,6000',markets:'KOSPI',start:'20260102',end:'20260105'});
  const {items:[result]}=await query('investor-portfolio',p,reader);
  assert.equal(result.net_value,'9007199254740994');
  assert.equal(result.incomplete_days,1);
  assert.equal(result.summed_days,1);
});

test('ETF 구성 이력은 자료가 없는 거래일을 건너 비교하지 않는다',async () => {
  const dates=['2026-01-02','2026-01-05','2026-01-06'];
  const index={days:Object.fromEntries(dates.map(d=>[d,'catalog'])),ticker_shards:{'069':'shard'}};
  const reader={json:async key=>{
    if (key===ETF+'index.json' || key===FLOW+'index.json') return index;
    return {'069500':Object.fromEntries([dates[0],dates[2]].map(d=>[d,{key:'x',count:1}]))};
  },parquet:async()=>[{ticker:'069500',ordinal:0,code:'005930',name:'삼성전자',quantity:'1',weight:'0.10'}]};
  const p=new URLSearchParams({mode:'history',ticker:'069500',start:dates[0],end:dates[2]});
  const result=await query('etf-holdings',p,reader);
  assert.equal(result.history.compared_intervals,0);
  assert.deepEqual(result.missing_dates,[dates[1]]);
});
