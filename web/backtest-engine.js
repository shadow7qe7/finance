import './indicators.js';
import './backtest-conditions.js';
import {Account} from './backtest-account.js';

const {average} = globalThis.MarketIndicators;
const DAY = 86400000;
const warmupError = '시작일 이전 지표 준비 자료가 부족합니다. 시작일을 늦추거나 지표 기간을 줄이세요.';

export function dataset(payload) {
  const {ticker,market,basis,as_of,analysis,current_listing_start:listing} = payload;
  if (!analysis?.sha256 || analysis.quality_version !== 2 || analysis.reference_unavailable ||
      payload.missing_sessions.some(d => !listing || d >= listing)) {
    throw Error('가격 이력·원주가 참조·상장 구간의 품질 정보를 확인하세요.');
  }
  const bad = new Set(analysis.bad_dates);
  const rows = payload.items.filter(r => r.segment !== 'prior_listing').sort((a,b) => a.date.localeCompare(b.date));
  if (!rows.length || rows.length > 20000 || rows.some((r,i) => i && r.date === rows[i-1].date)) {
    throw Error('가격 자료가 비어 있거나 중복 또는 조회 한도 초과입니다.');
  }
  const close = rows.map(r => r.warning || bad.has(r.date) || !(r.close > 0) ? null : r.close);
  return {rows,close,cache:new Map(),metadata:{ticker,market,basis,as_of,sha256:analysis.sha256,
    fetched_at:analysis.fetched_at,path:analysis.path}};
}

export function interval(data,start,end) {
  const rows = data.rows;
  const lo = rows.findIndex(r => r.date >= start);
  let hi = rows.findIndex(r => r.date > end);
  if (hi < 0) hi = rows.length;
  if (lo < 0 || hi-lo < 2) throw Error('선택 기간에 최소 2거래일의 가격이 필요합니다.');
  if (Date.parse(rows[lo].date)-Date.parse(start) > 7*DAY) throw Error('시작일의 가격 자료가 부족합니다.');
  if (Date.parse(end)-Date.parse(rows[hi-1].date) > 7*DAY) throw Error('종료일까지 가격 자료가 없습니다.');
  return [lo,hi];
}

function weekly(data) {
  if (data.weekly) return data.weekly;
  const weeks = [], indices = [];
  let valid = true;
  for (const [i,row] of data.rows.entries()) {
    const time = Date.parse(row.date);
    const friday = time + (5-new Date(time).getUTCDay()+7)%7*DAY;
    if (weeks.at(-1)?.end !== friday) { weeks.push({end:friday,close:null}); valid=true; }
    valid &&= data.close[i] !== null;
    weeks.at(-1).close = valid ? data.close[i] : null;
    indices.push(weeks.length - (friday === time ? 1 : 2));
  }
  data.weekly = {closes:weeks.map(w => w.close),indices};
  return data.weekly;
}

function indicator(data,period,method,timeframe) {
  const key = [period,method,timeframe].join('/');
  if (data.cache.has(key)) return data.cache.get(key);
  let values;
  if (method === 'rsi') {
    const changes = data.close.map((v,i) => i && v !== null && data.close[i-1] !== null ? v-data.close[i-1] : null);
    const gains = average(changes.map(v => v === null ? null : Math.max(v,0)),period,[],'rma');
    const losses = average(changes.map(v => v === null ? null : Math.max(-v,0)),period,[],'rma');
    values = gains.map((v,i) => v === null ? null : losses[i] ? 100-100/(1+v/losses[i]) : v ? 100 : 50);
  } else if (timeframe === 'weekly') {
    const {closes,indices} = weekly(data);
    const line = average(closes,period,[],method);
    values = indices.map(i => line[i] ?? null);
  } else {
    values = average(data.close,period,[],method);
  }
  if (data.cache.size >= 128) data.cache.delete(data.cache.keys().next().value);
  data.cache.set(key,values);
  return values;
}

function sideSignal(data,s,side,rule,lo) {
  if (s.kind === 'hold') return i => side==='buy' && i===lo;
  if (s.trigger==='level' || s.kind==='price_level') return levelSignal(data,s,side,rule,lo);
  let values;
  const rsi = s.kind==='rsi';
  if (rsi) values=indicator(data,s.rsi_period,'rsi','daily');
  else {
    const cross=s.kind==='ma_cross';
    const a=cross ? indicator(data,s.fast,s.method,s.timeframe) : data.close;
    const b=indicator(data,cross ? s.slow : s.period,s.method,s.timeframe);
    values=a.map((v,i) => v===null || b[i]===null ? null : v-b[i]);
  }
  if (!Number.isFinite(values[lo]) || !Number.isFinite(values[lo-1])) throw Error(warmupError);
  const limit=rsi ? (side==='buy' ? s.lower : s.upper) : 0;
  return i => {
    const v=values[i], prev=values[i-1];
    if (!Number.isFinite(v) || !Number.isFinite(prev)) return null;
    return side==='buy' ? v>limit && prev<=limit : v<limit && prev>=limit;
  };
}

function levelSignal(data,s,side,rule,lo) {
  let values;
  if(s.kind==='price_level') values=data.close;
  else if(s.kind==='rsi') values=indicator(data,s.rsi_period,'rsi','daily');
  else {
    const cross=s.kind==='ma_cross';
    const a=cross ? indicator(data,s.fast,s.method,s.timeframe) : data.close;
    const b=indicator(data,cross?s.slow:s.period,s.method,s.timeframe);
    values=a.map((v,i)=>v==null || !b[i] ? null : (v/b[i]-1)*100);
  }
  if (!Number.isFinite(values[lo])) throw Error(warmupError);
  let streak=0;
  return i=>{
    const limit=s.kind==='rsi' ? (side==='buy'?s.lower:s.upper) : rule.value;
    const direction=rule.op==='auto' ? ((s.kind==='rsi' || s.kind==='price_level')===(side==='buy')?'le':'ge') : rule.op;
    const v=values[i];
    // Percentage conversion can put an exact MA boundary a few ulps above or below its input.
    const rounding=['ma_cross','price_ma'].includes(s.kind) ? Number.EPSILON*4*Math.max(100,Math.abs(limit)) : 0;
    const matches=Number.isFinite(v) && (direction==='le'?v<=limit+rounding:v>=limit-rounding);
    streak=matches ? streak+1 : 0;
    if(!rule.split) return streak===1;
    return streak>=rule.days && (rule.repeat==='daily' || streak%rule.days===0);
  };
}

export function simulate(data,settings,detail=true) {
  const [lo,hi]=interval(data,settings.start,settings.end);
  const strategy=settings.strategy;
  const conditions={buy:strategy,sell:BacktestConditions.sell(strategy)};
  const buyDue=sideSignal(data,conditions.buy,'buy',strategy.buyRule,lo);
  const sellDue=sideSignal(data,conditions.sell,'sell',strategy.sellRule,lo);
  const {initial,costs}=settings;
  const account=new Account(initial,settings.strategy.account || 'signal',costs);
  let equity=initial,peak=initial,mdd=0,exposure=0,totalCost=0,wins=0,exits=0;
  let pending=null,month='',monthStart=initial,last=lo,insolvent=false;
  const curve=[], trades=[], orders=[], closed=[], monthly=new Map(), fills=[];
  for (let i=lo;i<hi;i++) {
    last=i;
    const {date,open,tradable}=data.rows[i], close=data.close[i];
    if (close===null) throw Error(date+'에 유효한 평가 가격이 없습니다.');
    if (pending) {
      const side=pending, signal_date=data.rows[i-1].date, rule=settings.strategy[side+'Rule'];
      const condition=conditions[side], hold=condition.kind==='hold';
      const level=!hold && (condition.trigger==='level' || condition.kind==='price_level');
      const percent=level && rule.split ? rule.percent : 100;
      const fill=tradable && open>0 ? account.execute(side,percent,open,date) :
        {status:'cancelled',reason:'체결 가능한 시가·거래량 없음'};
      if(fill.status==='filled') {
        if(fill.closed) {
          exits++;
          if(fill.closed.pnl>0) wins++;
          if(detail) closed.push(fill.closed);
        }
        totalCost+=fill.fee+fill.slippage;
        fills.push(date+':'+side);
        if(detail) trades.push({date,signal_date,side,action:fill.action,price:fill.price,open,units:fill.units,
          balance:account.units,percent,fee:fill.fee,slippage:fill.slippage,reason:hold?'단순 보유':level?'조건 충족':'설정 조건 교차'});
      } else if(detail) orders.push({date,signal_date,side,status:fill.status,reason:fill.reason});
    }
    if (month !== date.slice(0,7)) {month=date.slice(0,7);monthStart=equity;}
    equity=account.cash+account.units*close;
    if (!Number.isFinite(equity)) throw Error(date+'에 자산 계산 범위를 벗어났습니다.');
    peak=Math.max(peak,equity);
    const drawdown=(equity/peak-1)*100;
    mdd=Math.max(mdd,-drawdown);
    if (account.units!==0) exposure++;
    if (detail) {curve.push({date,equity,drawdown,close});monthly.set(month,(equity/monthStart-1)*100);}
    if(equity<=0) {insolvent=true;pending=null;break;}
    const buy=buyDue(i), sell=sellDue(i);
    pending=buy && sell ? 'conflict' : buy ? 'buy' : sell ? 'sell' : null;
    if(pending==='conflict') {
      if(detail) orders.push({date,signal_date:date,side:'both',status:'conflict',reason:'매수·매도 동시 주문 조건 충족'});
      pending=null;
    } else if(pending==='sell' && !account.units && account.mode==='signal') {
      if(detail) orders.push({date,signal_date:date,side:'sell',status:'signal',reason:'무보유 매도 신호'});
      pending=null;
    } else if(pending==='buy' && account.units>=0 && account.cash<=0) pending=null;
  }
  const start=data.rows[lo].date,end=data.rows[last].date;
  if (pending && detail) orders.push({date:end,signal_date:end,side:pending,status:'unfilled',reason:'기간 종료: 다음 거래일 없음'});
  const days=(Date.parse(end)-Date.parse(start))/DAY, annual=Math.log(equity/initial)*365.25/days;
  const metrics={initial,final:equity,return_pct:(equity/initial-1)*100,cagr_pct:days>=365 && equity>0 && annual<700 ? Math.expm1(annual)*100 : null,
    mdd_pct:mdd,trades:fills.length,closed_trades:exits,win_rate_pct:exits ? 100*wins/exits : null,
    exposure_pct:exposure/(last-lo+1)*100,total_cost:totalCost,open_position:account.units!==0};
  const result={version:'1.0',settings,data:data.metadata,start,end,metrics,fingerprint:fills.join('|'),
    assumptions:[account.mode==='spot'?'저장 가격 기준·정수 주':'저장 가격 기준·가상 소수 보유량','종가 신호 → 다음 거래일 시가','배당·분배금 별도 가산 없음','현재 수집 종목 기준·회고적 수정주가','완료된 주간 지표 사용',
      Object.values(costs).some(Boolean) ? '사용자 입력 비용 적용' : '비용 미반영']};
  if(insolvent) result.assumptions.push('순자산이 0원 이하가 되어 해당 종가에서 평가를 종료했습니다.');
  if(account.mode==='short') result.assumptions.push('가상 공매도 · 신규 주문 시 순자산 1배 한도 · 대차료·담보 반대매매 미반영');
  if(account.mode==='spot') result.assumptions.push('현물 모의 · 정수 주 단위 · 보유 수량 안에서 매도');
  if (detail) Object.assign(result,{curve,trades,orders,closed,monthly:[...monthly].map(([month,return_pct])=>({month,return_pct})),position:{cash:account.cash,units:account.units,entry:account.entry}});
  return result;
}
export function run(data,settings) {
  const result=simulate(data,settings);
  const {metrics,curve}=simulate(data,{...settings,end:result.end,strategy:{...settings.strategy,kind:'hold',sell_kind:'hold'}});
  result.benchmark={metrics,curve};
  return result;
}
