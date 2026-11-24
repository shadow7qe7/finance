import {dataset,interval,run} from './backtest-engine.js';
import {optimize} from './backtest-search.js';

async function load({ticker,market}) {
  const basis=market==='ETF'?'etf_provider':'adjusted';
  const response=await fetch('/api/prices?'+new URLSearchParams({ticker,market,basis,analysis:'1'}));
  if(!response.ok) {
    const detail=await response.json().catch(()=>null);
    throw Error(detail?.error || '저장된 가격 이력을 불러오지 못했습니다.');
  }
  const payload=await response.json();
  if(payload.ticker!==ticker || payload.market!==market || payload.basis!==basis) throw Error('요청한 종목과 가격 자료가 일치하지 않습니다.');
  return dataset(payload);
}

self.onmessage=async ({data:spec})=>{
  const progress=value=>self.postMessage({progress:value});
  try {
    const loaded=new Map(), prepared=[];
    for(const [i,target] of spec.targets.entries()){
      progress({stage:'가격·품질 정보 조회',done:i,total:spec.targets.length});
      const key=target.market+'/'+target.ticker;
      try{
        if(!loaded.has(key)) loaded.set(key,load(target));
        const data=await loaded.get(key);
        const [lo,hi]=interval(data,target.settings.start,target.settings.end);
        prepared.push({target,data,start:data.rows[lo].date,end:data.rows[hi-1].date});
      }catch(error){prepared.push({target,error:error.message});}
    }
    let result;
    if(spec.mode==='optimize'){
      if(prepared[0].error) throw Error(prepared[0].error);
      result=optimize(prepared[0].data,spec,progress);
    }else{
      const valid=prepared.filter(p=>!p.error);
      const first=valid.map(p=>p.start).sort()[0], last=valid.map(p=>p.end).sort().at(-1);
      const items=prepared.map(({target,data,start,end,error},i)=>{
        const row={ticker:target.ticker,market:target.market};
        if(error) row.error=error;
        else if(start!==first || end!==last) row.error='다른 종목과 실제 평가 기간이 다릅니다. 공통 수집 기간을 지정하세요.';
        else {try{row.result=run(data,target.settings);}catch(e){row.error=e.message;}}
        progress({done:i+1,total:prepared.length,stage:'종목 계산'});
        return row;
      });
      result={mode:'backtest',request:spec,items};
    }
    self.postMessage({result});
  }catch(error){self.postMessage({error:error.message});}
};
