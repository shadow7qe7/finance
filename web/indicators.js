/* Full-history indicators; null values mean insufficient or discontinuous history. */
(function (host) {
  'use strict';
  const extraSpecs = [
    {id:'bb',name:'볼린저 밴드',fields:[['bbPeriod','기간',20,2,500,1],['bbStd','표준편차 배수',2,.1,10,.1]]},
    {id:'macd',name:'MACD',fields:[['macdFast','단기 EMA',12,1,500,1],['macdSlow','장기 EMA',26,2,500,1],['macdSignal','시그널 EMA',9,1,500,1]]},
    {id:'stoch',name:'스토캐스틱',fields:[['stochPeriod','%K 기간',14,2,500,1],['stochSmooth','%K 평활',3,1,100,1],['stochSignal','%D 기간',3,1,100,1]]},
    {id:'atr',name:'ATR',fields:[['atrPeriod','기간',14,1,500,1]]},
    {id:'obv',name:'OBV',fields:[]}
  ];
  const defaults = {maEnabled:true,maMethod:'sma',maPeriods:[5,20,60,120],weeklyMaEnabled:true,weeklyMaMethod:'sma',weeklyMaPeriods:[120],rsiEnabled:true,rsiPeriod:14,volumeEnabled:true};
  for (const spec of extraSpecs) {
    defaults[spec.id+'Enabled'] = false;
    for (const [key,,value] of spec.fields) defaults[key] = value;
  }
  function parsePeriods(value, label='일간 이평') {
    const parts = String(value).trim().split(/[,\s]+/);
    if (!parts.length || parts.length > 4 || parts.some(p => !/^\d+$/.test(p) || Number(p) < 1 || Number(p) > 2000)) {
      throw Error(`${label} 기간은 1~2000 사이 정수를 쉼표로 구분해 최대 4개 입력하세요.`);
    }
    return [...new Set(parts.map(Number))].sort((a,b) => a-b);
  }
  function parseRSIPeriod(value) {
    if (!/^\d+$/.test(String(value)) || Number(value) < 2 || Number(value) > 100) {
      throw Error('RSI 기간은 2~100 사이 정수로 입력하세요.');
    }
    return Number(value);
  }
  function normalize(settings) {
    const out = {...defaults,...settings};
    out.maPeriods = parsePeriods(out.maPeriods.join(','));
    out.weeklyMaPeriods = parsePeriods(out.weeklyMaPeriods.join(','),'주간 이평');
    out.rsiPeriod = parseRSIPeriod(out.rsiPeriod);
    if (!['sma','ema'].includes(out.maMethod)) throw Error('이동평균 방식은 SMA 또는 EMA를 선택하세요.');
    if (!['sma','ema'].includes(out.weeklyMaMethod)) throw Error('주간 이동평균 방식은 SMA 또는 EMA를 선택하세요.');
    for (const spec of extraSpecs) for (const [key,label,,min,max,step] of spec.fields) {
      const value = Number(out[key]);
      if (String(out[key]).trim()==='' || !Number.isFinite(value) || value<min || value>max || (step===1 && !Number.isInteger(value))) {
        throw Error(`${spec.name} ${label}: ${min}~${max}${step===1?' 사이 정수':' 사이 숫자'}를 입력하세요.`);
      }
      out[key] = value;
    }
    if (out.macdFast >= out.macdSlow) throw Error('MACD 단기 기간은 장기 기간보다 작아야 합니다.');
    return out;
  }
  // EMA and Wilder RMA use an initial SMA seed and require a full warm-up window.
  function average(values,n,breaks,method='sma') {
    let sum=0,count=0,mean=null;
    const alpha=method==='rma'?1/n:2/(n+1);
    return values.map((value,i)=>{
      if (breaks[i] || !Number.isFinite(value)) {sum=0;count=0;mean=null;}
      if (!Number.isFinite(value)) return null;
      count++;
      if (method==='sma') {sum+=value;if(count>n)sum-=values[i-n];return count>=n?sum/n:null;}
      if (count<=n) {sum+=value;if(count===n)mean=sum/n;}
      else mean=alpha*value+(1-alpha)*mean;
      return mean;
    });
  }
  // Monday-based weeks. Each daily point uses completed weekly closes plus that
  // day's provisional weekly close, never a later close from the same week.
  function weeklyAverage(rows, close, breaks, n, method) {
    let week=null, history=[], sum=0, previousClose=null, previousValue=null, previousMean=null;
    return rows.map((row,i)=>{
      const date=new Date(row.date+'T00:00:00Z');
      date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
      const key=date.toISOString().slice(0,10);
      if(breaks[i]) {week=null;history=[];sum=0;previousClose=null;previousValue=null;previousMean=null;}
      if(close[i]===null)return null;
      if(week!==null && key!==week) {
        history.push(previousClose);sum+=previousClose;previousMean=previousValue;
        if(history.length>n-1)sum-=history[history.length-n];
      }
      week=key;
      const value=history.length<n-1?null:method==='ema'&&previousMean!==null
        ?2/(n+1)*close[i]+(1-2/(n+1))*previousMean:(sum+close[i])/n;
      previousClose=close[i];previousValue=value;
      return value;
    });
  }
  function calculate(rows, settings, missingDates = []) {
    const s=normalize(settings),blank=()=>Array(rows.length).fill(null),breaks=Array(rows.length).fill(false);
    const gaps=[...missingDates].sort();let gapIndex=0;
    const close=rows.map((r,i)=>Number.isFinite(r.close)&&r.close>0&&!r.warning?r.close:null);
    rows.forEach((r,i)=>{
      breaks[i]=i===0||close[i]===null||close[i-1]===null||r.segment!==rows[i-1]?.segment;
      while(gapIndex<gaps.length&&gaps[gapIndex]<=r.date){if(i&&gaps[gapIndex]>rows[i-1].date)breaks[i]=true;gapIndex++;}
    });
    const ma=Object.fromEntries(s.maPeriods.map(n=>[n,average(close,n,breaks,s.maMethod)]));
    const weeklyMa=Object.fromEntries(s.weeklyMaPeriods.map(n=>[n,weeklyAverage(rows,close,breaks,n,s.weeklyMaMethod)]));
    const changes=close.map((v,i)=>!breaks[i]&&v!==null&&close[i-1]!==null?v-close[i-1]:null);
    const gains=average(changes.map(v=>v===null?null:Math.max(0,v)),s.rsiPeriod,breaks,'rma');
    const losses=average(changes.map(v=>v===null?null:Math.max(0,-v)),s.rsiPeriod,breaks,'rma');
    const rsi=gains.map((g,i)=>g===null?null:g===0&&losses[i]===0?50:losses[i]===0?100:100-100/(1+g/losses[i]));
    const result={ma,weeklyMa,rsi,breaks,bbMid:blank(),bbUpper:blank(),bbLower:blank(),macd:blank(),macdSignal:blank(),macdHist:blank(),stochK:blank(),stochD:blank(),atr:blank(),obv:blank()};
    if(s.bbEnabled) {
      result.bbMid=average(close,s.bbPeriod,breaks);
      result.bbMid.forEach((mean,i)=>{
        if(mean===null)return;
        let variance=0;for(let j=i-s.bbPeriod+1;j<=i;j++)variance+=(close[j]-mean)**2;
        const band=s.bbStd*Math.sqrt(variance/s.bbPeriod);
        result.bbUpper[i]=mean+band;result.bbLower[i]=mean-band;
      });
    }
    if(s.macdEnabled) {
      const fast=average(close,s.macdFast,breaks,'ema'),slow=average(close,s.macdSlow,breaks,'ema');
      result.macd=fast.map((f,i)=>f===null||slow[i]===null?null:f-slow[i]);
      result.macdSignal=average(result.macd,s.macdSignal,breaks,'ema');
      result.macdHist=result.macd.map((v,i)=>v===null||result.macdSignal[i]===null?null:v-result.macdSignal[i]);
    }
    const hlValid=rows.map((r,i)=>close[i]!==null&&Number.isFinite(r.high)&&Number.isFinite(r.low)&&r.low>0&&r.high>=r.low&&r.close>=r.low&&r.close<=r.high);
    const hlBreaks=breaks.map((b,i)=>b||!hlValid[i]||(i>0&&!hlValid[i-1]));
    if(s.stochEnabled) {
      let count=0;const raw=rows.map((r,i)=>{
        if(hlBreaks[i])count=0;if(!hlValid[i])return null;count++;
        if(count<s.stochPeriod)return null;
        let low=Infinity,high=-Infinity;for(let j=i-s.stochPeriod+1;j<=i;j++){low=Math.min(low,rows[j].low);high=Math.max(high,rows[j].high);}
        return high===low?50:100*(r.close-low)/(high-low);
      });
      result.stochK=average(raw,s.stochSmooth,hlBreaks);result.stochD=average(result.stochK,s.stochSignal,hlBreaks);
    }
    if(s.atrEnabled) {
      const tr=rows.map((r,i)=>!hlValid[i]?null:hlBreaks[i]?r.high-r.low:Math.max(r.high-r.low,Math.abs(r.high-close[i-1]),Math.abs(r.low-close[i-1])));
      result.atr=average(tr,s.atrPeriod,hlBreaks,'rma');
    }
    if(s.obvEnabled) {
      let total=0,previous=null;
      result.obv=rows.map((r,i)=>{
        if(breaks[i]){total=0;previous=null;}
        if(close[i]===null||!Number.isFinite(r.volume)||r.volume<0){total=0;previous=null;return null;}
        if(previous!==null)total+=Math.sign(r.close-previous)*r.volume;
        previous=r.close;return total;
      });
    }
    return result;
  }
  function buildExtraControls(container, bulk=false) {
    const doc=container.ownerDocument;
    for(const spec of extraSpecs) {
      const group=doc.createElement('fieldset'),legend=doc.createElement('legend');legend.textContent=spec.name;group.append(legend);
      const label=doc.createElement('label'),toggle=doc.createElement(bulk?'select':'input');
      toggle.dataset.indicatorKey=spec.id+'Enabled';
      if(bulk)for(const [value,text] of [['','변경 안 함'],['on','표시'],['off','숨기기']]){const option=doc.createElement('option');option.value=value;option.textContent=text;toggle.append(option);}
      else {toggle.type='checkbox';label.className='indicator-toggle';}
      label.append(toggle,doc.createTextNode(bulk?'':'표시'));group.append(label);
      for(const [key,name,value,min,max,step] of spec.fields) {
        const label=doc.createElement('label'),input=doc.createElement('input');
        label.append(doc.createTextNode(name));input.type='number';input.min=min;input.max=max;input.step=step;input.dataset.indicatorKey=key;
        if(bulk)input.placeholder='기본 '+value;else input.value=value;
        label.append(input);group.append(label);
      }
      if(!spec.fields.length){const note=doc.createElement('span');note.className='helper';note.textContent='저장된 연속 이력의 시작을 0으로 누적';group.append(note);}
      container.append(group);
    }
  }
  function readExtraControls(container,bulk=false) {
    const patch={};
    for(const spec of extraSpecs) {
      const toggle=container.querySelector(`[data-indicator-key="${spec.id}Enabled"]`);
      if(!bulk||toggle.value!=='')patch[spec.id+'Enabled']=bulk?toggle.value==='on':toggle.checked;
      for(const [key,label,,min,max,step] of spec.fields) {
        const input=container.querySelector(`[data-indicator-key="${key}"]`);
        if(bulk&&input.value===''&&!input.validity.badInput)continue;
        const value=Number(input.value);
        if(input.value===''||!Number.isFinite(value)||value<min||value>max||(step===1&&!Number.isInteger(value)))throw Error(`${spec.name} ${label}: ${min}~${max} 범위의 ${step===1?'정수':'숫자'}를 입력하세요.`);
        patch[key]=value;
      }
    }
    return patch;
  }
  const api = {defaults, extraSpecs, normalize, parsePeriods, parseRSIPeriod, average, calculate, buildExtraControls, readExtraControls};
  host.MarketIndicators = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
