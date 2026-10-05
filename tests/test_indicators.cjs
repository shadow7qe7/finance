const {test}=require('node:test');
const assert=require('node:assert/strict');
const I=require('../web/indicators.js');
const rows=values=>values.map((close,i)=>({date:new Date(Date.UTC(2026,0,i+1)).toISOString().slice(0,10),close,high:close+1,low:close-1,volume:(i+1)*10,segment:1,warning:false}));
const near=(a,b)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<1e-9,`${a} != ${b}`);

test('SMA and SMA-seeded EMA warm up correctly',()=>{
  const data=rows([1,2,4,8]);
  const sma=I.calculate(data,{maPeriods:[3]}).ma[3];assert.deepEqual(sma.slice(0,2),[null,null]);near(sma[2],7/3);near(sma[3],14/3);
  const ema=I.calculate(data,{maPeriods:[3],maMethod:'ema'}).ma[3];near(ema[2],7/3);near(ema[3],31/6);
});
test('Wilder RSI initial average, recursive update and edge cases',()=>{
  const rsi=I.calculate(rows([10,12,11,14,13]),{rsiPeriod:2}).rsi;
  assert.deepEqual(rsi.slice(0,2),[null,null]);near(rsi[2],100*2/3);near(rsi[3],100*8/9);near(rsi[4],100*8/13);
  assert.equal(I.calculate(rows([1,2,3]),{rsiPeriod:2}).rsi[2],100);
  assert.equal(I.calculate(rows([3,2,1]),{rsiPeriod:2}).rsi[2],0);
  assert.equal(I.calculate(rows([3,3,3]),{rsiPeriod:2}).rsi[2],50);
});
test('Bollinger bands use population standard deviation and configured multiplier',()=>{
  const r=I.calculate(rows([2,3,4,5]),{bbEnabled:true,bbPeriod:3,bbStd:2});
  assert.equal(r.bbUpper[1],null);near(r.bbMid[2],3);near(r.bbUpper[2],3+2*Math.sqrt(2/3));near(r.bbLower[3],4-2*Math.sqrt(2/3));
});
test('MACD has separate EMA signal warm-up and correct histogram',()=>{
  const r=I.calculate(rows([1,2,4,8,16]),{macdEnabled:true,macdFast:2,macdSlow:3,macdSignal:2});
  assert.equal(r.macd[1],null);near(r.macd[2],5/6);assert.equal(r.macdSignal[2],null);near(r.macdSignal[3],37/36);near(r.macdHist[4],32/81);
});
test('smoothed stochastic, ATR true ranges and signed OBV accumulation',()=>{
  const stoch=I.calculate(rows([2,3,4,5,6]),{stochEnabled:true,stochPeriod:3,stochSmooth:2,stochSignal:2});
  assert.equal(stoch.stochK[2],null);near(stoch.stochK[3],75);assert.equal(stoch.stochD[3],null);near(stoch.stochD[4],75);
  const r=I.calculate(rows([2,3,6,5]),{atrEnabled:true,atrPeriod:2,obvEnabled:true});
  assert.deepEqual(r.atr,[null,2,3,2.5]);assert.deepEqual(r.obv,[0,20,50,10]);
});
test('missing prices and listing boundaries reset warm-up rather than bridge gaps',()=>{
  const data=rows([2,3,4,5,6]);data[3].segment=2;data[4].segment=2;
  assert.deepEqual(I.calculate(data,{maPeriods:[2]}).ma[2],[null,2.5,3.5,null,5.5]);
  data[2].warning=true;assert.deepEqual(I.calculate(data,{maPeriods:[2]}).ma[2],[null,2.5,null,null,5.5]);
  const gapRows=rows([2,3,4,5,6]);gapRows.forEach((r,i)=>{if(i>=2)r.date=new Date(Date.UTC(2026,0,i+3)).toISOString().slice(0,10);});
  const result=I.calculate(gapRows,{maPeriods:[2],rsiPeriod:2},['2026-01-03']);
  assert.deepEqual(result.ma[2],[null,2.5,null,4.5,5.5]);assert.equal(result.rsi[3],null);assert.equal(result.rsi[4],100);
  assert.equal(result.breaks.length,gapRows.length);
});
test('indicators never use future values; invalid OHLC/volume are not fabricated',()=>{
  const options={maPeriods:[2],rsiPeriod:2,bbEnabled:true,bbPeriod:2,macdEnabled:true,macdFast:2,macdSlow:3,macdSignal:2,stochEnabled:true,stochPeriod:2,stochSmooth:1,stochSignal:1,atrEnabled:true,atrPeriod:2,obvEnabled:true};
  const data=rows([2,4,3,6,9,5,10,12]),full=I.calculate(data,options),prefix=I.calculate(data.slice(0,6),options);
  for(const key of Object.keys(full).filter(k=>!['ma','weeklyMa'].includes(k)))assert.deepEqual(full[key].slice(0,6),prefix[key]);
  data[3].high=0;data[4].volume=null;
  const bad=I.calculate(data,options);assert.equal(bad.atr[3],null);assert.equal(bad.stochK[3],null);assert.equal(bad.obv[4],null);assert.equal(bad.obv[5],0);
  assert.equal(I.calculate([{...data[0],close:0}],options).breaks.length,1);
});
test('parameters reject invalid ranges and MACD ordering',()=>{
  assert.deepEqual(I.parsePeriods('5, 20 60,120'),[5,20,60,120]);
  assert.deepEqual(I.parsePeriods('501,600,1200,2000'),[501,600,1200,2000]);
  for(const value of ['', '0','1.5','2001','5,10,20,60,120'])assert.throws(()=>I.parsePeriods(value));
  for(const value of ['','1','101','2.5'])assert.throws(()=>I.parseRSIPeriod(value));
  assert.throws(()=>I.normalize({macdFast:26,macdSlow:12}));assert.throws(()=>I.normalize({bbStd:0}));assert.throws(()=>I.normalize({stochSmooth:1.5}));
  assert.throws(()=>I.normalize({weeklyMaPeriods:[2001]}));assert.throws(()=>I.normalize({weeklyMaMethod:'invalid'}));
});

test('주간 SMA와 EMA는 주별 종가를 사용하고 주중에는 해당 날짜까지만 계산한다',()=>{
  const data=rows([100,200,300,400,800,1000,1200]);
  const dates=['2025-12-29','2025-12-31','2026-01-05','2026-01-08','2026-01-12','2026-01-13','2026-01-16'];
  data.forEach((r,i)=>r.date=dates[i]);
  const settings={maPeriods:[2],weeklyMaPeriods:[1,2]};
  const full=I.calculate(data,settings);
  assert.deepEqual(full.weeklyMa[1],data.map(r=>r.close));
  assert.deepEqual(full.weeklyMa[2],[null,null,250,300,600,700,800]);
  assert.notEqual(full.ma[2][3],full.weeklyMa[2][3]);
  for(const method of ['sma','ema']) {
    const options={...settings,weeklyMaMethod:method},result=I.calculate(data,options);
    for(let end=1;end<=data.length;end++) {
      const prefix=I.calculate(data.slice(0,end),options);
      for(const n of settings.weeklyMaPeriods)assert.deepEqual(result.weeklyMa[n].slice(0,end),prefix.weeklyMa[n]);
    }
  }
  const ema=I.calculate(data,{...settings,weeklyMaMethod:'ema'}).weeklyMa[2];
  near(ema[3],300);near(ema[4],1900/3);near(ema[5],2300/3);near(ema[6],900);
});

test('120주 이평선의 준비 기간과 누락·상장 구간 경계 초기화',()=>{
  const data=rows(Array.from({length:121},(_,i)=>i+1));
  data.forEach((r,i)=>r.date=new Date(Date.UTC(2023,0,2+7*i)).toISOString().slice(0,10));
  const settings={weeklyMaPeriods:[120]},result=I.calculate(data,settings);
  assert.ok(result.weeklyMa[120].slice(0,119).every(v=>v===null));
  near(result.weeklyMa[120][119],60.5);near(result.weeklyMa[120][120],61.5);
  for(const method of ['sma','ema']) {
    const options={...settings,weeklyMaMethod:method};
    const gapDate=new Date(Date.parse(data[118].date)+86400000).toISOString().slice(0,10);
    assert.equal(I.calculate(data,options,[gapDate]).weeklyMa[120][120],null);
    const warned=data.map(r=>({...r}));warned[119].warning=true;
    assert.equal(I.calculate(warned,options).weeklyMa[120][120],null);
    const segments=data.map((r,i)=>({...r,segment:i>=119?2:1}));
    assert.equal(I.calculate(segments,options).weeklyMa[120][120],null);
  }
});
