import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dataset,run} from '../web/backtest-engine.js';
import {optimize} from '../web/backtest-search.js';

function fixture() {
  const items=[];
  for(let time=Date.UTC(2023,0,2);items.length<420;time+=86400000){
    const d=new Date(time);
    if(d.getUTCDay()%6===0) continue;
    const i=items.length,close=100+Math.sin(i*.12)*20+i*.01;
    items.push({date:d.toISOString().slice(0,10),open:close+.2,close,tradable:true});
  }
  return {ticker:'005930',market:'KOSPI',basis:'adjusted',items,missing_sessions:[],
    analysis:{quality_version:2,sha256:'a'.repeat(64),bad_dates:[]}};
}
const settings={start:'2023-06-01',end:'2024-05-31',initial:1000,
  costs:{slippage:.1,buy_fee:.03,sell_fee:.02,sell_tax:.1},
  strategy:{kind:'ma_cross',timeframe:'daily',method:'ema',fast:5,slow:15,period:7,rsi_period:10,lower:30,upper:70}};
test('품질·상장 구간·종가 신호 다음 시가 체결',()=>{
  const p=fixture();p.missing_sessions.push('2020-02-03');
  assert.throws(()=>dataset(p),/품질/);
  p.current_listing_start='2022-01-01';
  p.items[0].segment='prior_listing';
  const data=dataset(p);assert.equal(data.rows[0].date,p.items[1].date);
  const result=run(data,{...settings,strategy:{...settings.strategy,kind:'hold'}});
  assert.equal(result.trades[0].signal_date,'2023-06-01');
  assert.equal(result.trades[0].date,'2023-06-02');
  assert.ok(result.metrics.total_cost>0);
  assert.equal(result.metrics.open_position,true);
  p.analysis.bad_dates=[result.start];
  assert.throws(()=>run(dataset(p),result.settings),/평가 가격/);
});
test('완료된 주봉만 사용하며 이후 자료를 바꿔도 같은 거래가 나온다',()=>{
  const p=fixture();
  const s={...settings,end:'2023-11-30',strategy:{...settings.strategy,timeframe:'weekly'}};
  const first=run(dataset(p),s);
  assert.ok(first.trades.length);
  assert.ok(first.trades.every(t=>new Date(t.signal_date).getUTCDay()===5));
  for(const row of p.items) if(row.date>s.end) row.close*=2;
  assert.deepEqual(run(dataset(p),s),first);
});
test('자동 탐색은 시드를 재현하며 평가 가격을 순위에 사용하지 않는다',()=>{
  const p=fixture(), spec={mode:'optimize',targets:[{settings}],optimization:{seed:42,trials:50,count:3,min_trades:0,max_mdd:100,
    split:'holdout',cutoff:'2024-01-31',ranges:{fast:[3,8],slow:[12,25],lower:[20,30],upper:[60,80]}}};
  const search=()=>optimize(dataset(p),spec,()=>{});
  const result=search();
  assert.deepEqual(search(),result);assert.ok(result.candidates.length>0);
  for(const row of p.items) if(row.date>'2024-01-31'){row.close*=1.3;row.open*=1.1;}
  const other=search();
  assert.deepEqual(other.candidates.map(c=>c.training),result.candidates.map(c=>c.training));
  assert.notDeepEqual(other.candidates[0].evaluation.metrics,result.candidates[0].evaluation.metrics);
});
test('매수 RSI 수준과 매도 이평 교차는 각각의 분할 설정으로 체결된다',()=>{
  const payload=fixture();
  const closes=[110,105,100,95,90,100,110,105,100];
  payload.items=payload.items.slice(0,closes.length).map((row,i)=>({...row,open:100,close:closes[i]}));
  const data=dataset(payload);
  const rule={op:'le',value:0,split:true,days:2,percent:50,repeat:'interval'};
  const strategy={...settings.strategy,kind:'rsi',trigger:'level',rsi_period:2,lower:30,buyRule:rule,
    sell_kind:'price_ma',sell_period:2,sell_method:'sma',sell_trigger:'cross',sellRule:{...rule,percent:10}};
  const result=run(data,{...settings,initial:1000,costs:{buy_fee:0,sell_fee:0,sell_tax:0,slippage:0},
    start:payload.items[2].date,end:payload.items.at(-1).date,strategy});
  assert.deepEqual(result.trades.map(t=>[t.date,t.side,t.percent,t.units]),[
    [payload.items[4].date,'buy',50,5],[payload.items[8].date,'sell',100,5]]);
  assert.equal(result.benchmark.metrics.trades,1);
});

test('매수 시점이 고정되어도 매도 조건만 자동 탐색할 수 있다',()=>{
  const strategy={...settings.strategy,kind:'hold',sell_kind:'price_ma',sell_period:11};
  const spec={targets:[{settings:{...settings,strategy}}],optimization:{seed:1,trials:50,count:3,
    min_trades:0,max_mdd:100,split:'full',ranges:{sell_period:[2,4]}}};
  const result=optimize(dataset(fixture()),spec,()=>{});
  assert.ok(result.candidates.length>0);
  for(const {settings:{strategy:s}} of result.candidates){
    assert.equal(s.kind,'hold');assert.equal(s.period,strategy.period);
    assert.ok(s.sell_period>=2 && s.sell_period<=4);
  }
  assert.equal(result.benchmarks.training.metrics.trades,1);
});

function levelExample(prices,account='signal',changes={}) {
  const payload=fixture();
  payload.items=payload.items.slice(0,prices.length).map((r,i)=>({...r,close:prices[i],open:100}));
  const data=dataset(payload);
  const rule={op:'auto',value:100,split:false,days:2,percent:50,repeat:'interval'};
  const strategy={...settings.strategy,kind:'price_level',account,trigger:'level',
    buyRule:{...rule,...changes.buy},sellRule:{...rule,value:120,...changes.sell}};
  return run(data,{strategy,start:data.rows[0].date,end:data.rows.at(-1).date,initial:1050,
    costs:{buy_fee:0,sell_fee:0,sell_tax:0,slippage:0}});
}
test('기준과 같은 날을 포함하고 분할 일수를 독립적으로 다시 센다',()=>{
  const p=[100,100,100,100,110,100,100,110];
  const periodic=levelExample(p,'signal',{buy:{split:true}});
  assert.deepEqual(periodic.trades.map(x=>x.units),[5.25,2.625,1.3125]);
  const daily=levelExample(p,'signal',{buy:{split:true,repeat:'daily'}});
  assert.deepEqual(daily.trades.map(x=>x.units),[5.25,2.625,1.3125,.65625]);
  assert.deepEqual(levelExample(p).trades.map(x=>x.units),[10.5]);
});
test('무보유 신호·현물 거절·가상 공매도 및 숏 상환을 구분한다',()=>{
  const p=[120,110,100,100,130];
  const signal=levelExample(p),spot=levelExample(p,'spot'),short=levelExample(p,'short');
  assert.equal(signal.orders[0].status,'signal');assert.equal(spot.orders[0].status,'rejected');
  assert.equal(signal.trades[0].units,10.5);assert.equal(spot.trades[0].units,10);
  assert.equal(spot.position.cash,50);
  assert.deepEqual(short.trades.map(t=>t.action),['short','cover']);
  assert.equal(short.position.units,0);assert.equal(short.closed[0].direction,'short');
  const bust=levelExample([120,320,100,100],'short');
  assert.equal(bust.metrics.final,-1260);
  assert.ok(bust.assumptions.some(t=>t.includes('평가를 종료')));
});
test('현물 분할 매도는 잔여 보유량에서 내림하고 무보유 숏으로 반전하지 않는다',()=>{
  const stock=levelExample([100,120,120,120,120,120,110],'spot',{sell:{split:true,days:1}});
  assert.deepEqual(stock.trades.map(x=>x.units),[10,5,2,1,1]);
  assert.equal(stock.position.units,1);
  assert.ok(stock.orders.some(o=>o.status==='rejected'));
  assert.equal(stock.metrics.closed_trades,0);
  const both=levelExample([100,100,110],'short',{sell:{value:100}});
  assert.equal(both.orders[0].status,'conflict');assert.equal(both.trades.length,0);
});
