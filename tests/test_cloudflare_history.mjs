import assert from 'node:assert/strict';
import {test} from 'node:test';
import {respond,publicKey,dataResponse} from '../cloudflare/history/edge.js';
import {query} from '../cloudflare/history/query.js';
import {FLOW,ETF} from '../cloudflare/history/reader.js';
import {onRequestGet as screener} from '../functions/api/screener.js';

test('조건검색 API는 버전이 바뀔 때만 게시 자료를 읽는다',async()=>{
  const version='a'.repeat(64), key='screener/v1/'+version+'.json', reads=[];
  const files=new Map([['screener/v1/index.json',{version,key}],[key,{items:[{ticker:'005930'}]}]]);
  const env={MARKET_DATA:{async get(k){reads.push(k);return files.has(k)?{json:async()=>files.get(k)}:null;}}};
  const get=search=>screener({env,request:new Request('https://example.org/api/screener'+search)});
  assert.equal((await (await get('')).json()).items[0].ticker,'005930');
  reads.length=0;
  assert.deepEqual(await (await get('?version='+version)).json(),{unchanged:true});
  assert.deepEqual(reads,['screener/v1/index.json']);
  files.delete(key);
  assert.equal((await get('')).status,503);
  files.clear();
  assert.equal((await get('')).status,404);
});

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
  assert.equal(result.net_value,'9007199254740998');
  assert.equal(result.incomplete_days,1);
  assert.equal(result.summed_days,2);
  assert.deepEqual(result.missing_by_investor,{'1000':1,'6000':0});
});

test('경계일과 월합계가 일별 원본과 일치하고 미확인·0·기관별 중복 누락을 구분한다',async()=>{
  const metrics=['buy_volume','sell_volume','net_volume','buy_value','sell_value','net_value'];
  const codes=['2000','4000'];
  const row=(ticker,investor,value)=>({ticker,investor,name:ticker,
    ...Object.fromEntries(metrics.map(m=>[m,m.startsWith('sell')?0:value]))});
  const data={
    '2026-08-31':[row('A','2000',2),row('A','4000',0)],
    '2026-09-01':[row('A','2000',1000000000),row('B','8000',1),row('C','2000',0)],
    '2026-09-02':[row('A','2000',300000000),row('A','4000',200000000)],
    '2026-10-01':[row('A','4000',3)],
  };
  const parts=Object.fromEntries(Object.keys(data).map(d=>[d,{key:d}]));
  const group=(mask,v)=>[mask,...metrics.map(m=>m.startsWith('sell')?'0':String(v))];
  const pack={version:1,month:'2026-09',metrics,codes,stocks:[
    ['KOSPI','A','A',3,[group(3,1300000000),group(2,200000000)]],
    ['KOSPI','B','B',1,[null,null]],['KOSPI','C','C',1,[group(1,0),null]]
  ]};
  const p=new URLSearchParams({start:'2026-08-31',end:'2026-10-01',markets:'KOSPI',investor:'custom',institutions:codes.join(',')});
  const reads=[];
  const index={partitions:{KOSPI:parts,KOSDAQ:{}},attempts:[{date:'2026-09-03',market:'KOSPI',status:'failed'}]};
  const reader={json:async key=>{reads.push(key);return key==='month'?pack:index;},
    parquet:async key=>{reads.push(key);return data[key];}};
  const daily=await query('investor-portfolio',p,reader);
  index.portfolio_months={'2026-09':'month'};reads.length=0;
  const result=await query('investor-portfolio',p,reader);
  assert.deepEqual(result,daily);
  assert.deepEqual(reads.sort(),[FLOW+'index.json','2026-08-31','month','2026-10-01'].sort());
  assert.deepEqual(result.coverage[0].missing_known_dates,['2026-09-03']);
  const [a,b,c]=result.items;
  assert.equal(a.net_value,'1500000005');assert.equal(a.incomplete_days,2);
  assert.equal(b.net_value,null);assert.equal(b.incomplete_days,1);assert.deepEqual(b.missing_by_investor,{'2000':1,'4000':1});
  assert.equal(c.net_value,'0');assert.equal(c.summed_days,1);
  p.set('start','2026-09-01');p.set('end','2026-09-30');
  assert.equal((await query('investor-portfolio',p,reader)).items[0].net_value,'1500000000');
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
