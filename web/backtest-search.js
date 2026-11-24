import {interval,run,simulate} from './backtest-engine.js';

function seeded(seed) {
  return () => {
    seed=(seed+0x6d2b79f5)>>>0;
    let x=Math.imul(seed^(seed>>>15),seed|1);
    x^=x+Math.imul(x^(x>>>7),x|61);
    return ((x^(x>>>14))>>>0)/4294967296;
  };
}

// Discrete Parzen estimates on the permitted integer grid, with a uniform prior.
function density(trials,field,lo,size) {
  const counts=new Float64Array(size), weights=new Float64Array(size);
  for (const t of trials) counts[t.strategy[field]-lo]++;
  const bandwidth=Math.max(1,size/Math.sqrt(trials.length+1)/2);
  const decay=Math.exp(-1/bandwidth);
  let carry=0;
  for(let i=0;i<size;i++){carry=counts[i]+carry*decay;weights[i]=carry;}
  carry=0;
  for(let i=size-1;i>=0;i--){weights[i]+=carry*decay;carry=counts[i]+carry*decay;}
  const sum=weights.reduce((a,b)=>a+b,0);
  for(let i=0;i<size;i++) weights[i]=(weights[i]/(sum || 1)*trials.length+1/size)/(trials.length+1);
  return weights;
}
function propose(base,fields,opt,accepted,random) {
  const strategy={...base};
  const ordered=accepted.length>=10 && random()>=0.2 ? [...accepted].sort((a,b)=>b.score-a.score) : null;
  for(const field of fields) {
    const [lo,hi]=opt.ranges[field] ?? opt.ranges[field.replace(/^sell_/,'')],size=hi-lo+1;
    if(!ordered || size===1){strategy[field]=lo+Math.floor(random()*size);continue;}
    const cut=Math.max(1,Math.ceil(ordered.length*.15));
    const good=density(ordered.slice(0,cut),field,lo,size), other=density(ordered.slice(cut),field,lo,size);
    let best=0,score=-Infinity;
    for(let attempt=0;attempt<24;attempt++) {
      let p=random(),i=0;
      while(i<size-1 && p>good[i]) p-=good[i++];
      const ratio=good[i]/other[i];
      if(ratio>score){best=i;score=ratio;}
    }
    strategy[field]=lo+best;
  }
  return strategy;
}
const attempt = fn => {try{return fn();}catch(error){return {error:error.message};}};
function similar(a,b) {
  let overlap=0;
  for(const fill of a) if(b.has(fill)) overlap++;
  return overlap/Math.max(1,a.size+b.size-overlap)>=.95;
}
export function optimize(data,spec,progress) {
  const base=spec.targets[0].settings,opt=spec.optimization;
  const fields=BacktestConditions.parameters(base.strategy);
  if(!fields.length) throw Error('선택한 조건에 자동 탐색할 지표 기간이 없습니다.');
  for(const prefix of ['', 'sell_']) {
    if(!fields.includes(prefix+'fast')) continue;
    const fast=opt.ranges[prefix+'fast'] ?? opt.ranges.fast, slow=opt.ranges[prefix+'slow'] ?? opt.ranges.slow;
    if(fast[1]>=slow[0]) throw Error('단기·장기 이평 탐색 범위를 겹치지 않게 지정하세요.');
  }
  if(!base.strategy.sell_kind && fields.includes('upper') && opt.ranges.lower[1]>=opt.ranges.upper[0]) throw Error('RSI 하단·상단 탐색 범위를 확인하세요.');
  if(opt.cutoff && !(base.start<opt.cutoff && opt.cutoff<base.end)) throw Error('탐색 종료일은 전체 시작일과 종료일 사이여야 합니다.');
  const [lo,hi]=interval(data,base.start,base.end),train={...base};
  let cut=hi, test=null;
  if(opt.split==='holdout') {
    cut=lo+Math.floor((hi-lo)*.7);
    if(opt.cutoff){cut=lo;while(cut<hi && data.rows[cut].date<=opt.cutoff) cut++;}
    if(cut-lo<2 || hi-cut<2) throw Error('탐색·평가 구간에 각각 최소 2거래일이 필요합니다.');
    train.end=data.rows[cut-1].date;test={...base,start:data.rows[cut].date};
  }
  const random=seeded(opt.seed), pool=[], failures={}, cache=new Map();
  const diagnostics={simulated:0,unique_settings:0,zero_trade_trials:0,closed_trades_min:null,closed_trades_max:null,
    training_sessions:cut-lo,evaluation_sessions:hi-cut};
  let best=null;
  for(let i=0;i<opt.trials;i++) {
    const strategy=propose(base.strategy,fields,opt,pool,random);
    const key=fields.map(f=>strategy[f]).join('/');
    if(!cache.has(key)) cache.set(key,attempt(()=>simulate(data,{...train,strategy},false)));
    const result=cache.get(key), m=result.metrics;
    let reason=result.error;
    if(m){
      diagnostics.simulated++;
      if(!m.trades) diagnostics.zero_trade_trials++;
      diagnostics.closed_trades_min=Math.min(diagnostics.closed_trades_min ?? Infinity,m.closed_trades);
      diagnostics.closed_trades_max=Math.max(diagnostics.closed_trades_max ?? 0,m.closed_trades);
      if(m.closed_trades<opt.min_trades) reason='최소 청산 거래 수 미달';
      else if(m.mdd_pct>opt.max_mdd) reason='최대 낙폭 한도 초과';
    }
    if(reason) failures[reason]=(failures[reason] || 0)+1;
    else {
      const item={strategy,score:m.return_pct,fingerprint:result.fingerprint};
      pool.push(item);
      if(!best || item.score>best.score) best=item;
    }
    if(i%5===0 || i+1===opt.trials) progress({stage:'과거 맞춤 탐색',done:i+1,total:opt.trials,preview:best?[{score:best.score}]:[]});
  }
  diagnostics.unique_settings=cache.size;
  const selected=[], fingerprints=new Set(),sets=[];
  for (const item of pool.sort((a,b)=>b.score-a.score)) {
    if(fingerprints.has(item.fingerprint)) continue;
    fingerprints.add(item.fingerprint);
    const fills=new Set(item.fingerprint.split('|').filter(Boolean));
    if(sets.some(other=>similar(fills,other))) continue;
    selected.push(item);sets.push(fills);
    if(selected.length===opt.count) break;
  }
  const candidates=selected.map(({strategy},i)=>{
    const settings={...base,strategy};
    const training=run(data,{...train,strategy}), evaluation=test && attempt(()=>run(data,{...test,strategy}));
    const sensitivity=[], parameter=fields[0];
    for(const delta of [-1,1]){
      const value=strategy[parameter]+delta;
      const key=parameter.replace(/^sell_/,''), prefix=parameter.slice(0,parameter.length-key.length);
      if(value<(key==='rsi_period'?2:1) || value>(key==='rsi_period'?100:2000) || (key==='fast' && value>=strategy[prefix+'slow'])) continue;
      const {metrics}=attempt(()=>simulate(data,{...train,strategy:{...strategy,[parameter]:value}},false));
      if(metrics) sensitivity.push({parameter,value,metrics});
    }
    progress({stage:'선정 후보 평가',done:i+1,total:selected.length});
    return {rank:i+1,settings,training,evaluation,sensitivity};
  });
  const hold=settings=>settings && attempt(()=>simulate(data,{...settings,strategy:{...settings.strategy,kind:'hold',sell_kind:'hold'}},false));
  return {version:'1.0',mode:'optimize',optimizer:'Browser discrete TPE 1.0',request:spec,data:data.metadata,
    split:{training:[train.start,train.end],evaluation:test && [test.start,test.end]},trials:opt.trials,accepted:pool.length,failures,candidates,
    default_training:attempt(()=>run(data,train)),default_evaluation:test && attempt(()=>run(data,test)),
    benchmarks:{training:hold(train),evaluation:hold(test)},diagnostics,
    note:test?'탐색 구간 수익률로 후보를 선정한 뒤 미사용 구간에서 평가했습니다.':'전체 기간 적합 실험입니다. 별도 미사용 구간이 없습니다.'};
}
