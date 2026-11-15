/* Compact ETF comparisons and lazy constituent histories; no inferred trades. */
window.createETFAnalysis = function(root,requestJSON,state) {
  'use strict';
  const $=id=>root.querySelector(`[data-role="${id}"]`);
  let generation=0;
  const number=(value,digits=2,signed=false)=>{
    if(value==null||!Number.isFinite(Number(value)))return '—';
    const text=digits===0&&/^-?\d+$/.test(String(value))?BigInt(value).toLocaleString('ko-KR'):Number(value).toLocaleString('ko-KR',{maximumFractionDigits:digits});
    return (signed&&Number(value)>0?'+':'')+text;
  };
  const kind=row=>row.kind||(row.change!=='held'?row.change:row.delta_weight!=null&&Number(row.delta_weight)!==0?
    (Number(row.delta_weight)>0?'increased':'decreased'):row.delta_weight==null||row.delta_quantity==null?'unknown':Number(row.delta_quantity)!==0?'quantity':'unchanged');
  const labels={added:'편입',removed:'편출',increased:'비중 증가',decreased:'비중 감소',quantity:'수량 변화',unknown:'변동 확인 불가',unchanged:'유지'};
  function cell(row,text){const td=document.createElement('td');td.textContent=text;row.append(td);return td;}
  function componentKey(item){const code=/^KR7[0-9A-Z]{8}[0-9]$/.test(item.code)?item.code.slice(3,9):item.code;return item.key||(code?['code',code]:['name',item.name]);}
  function renderTrend(container,series) {
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
    svg.classList.add('etf-trend');svg.setAttribute('viewBox','0 0 320 100');svg.setAttribute('role','img');svg.setAttribute('aria-label','기간 중 구성종목 비중 추이. 자료 없음·미편입 구간은 연결하지 않습니다.');
    const usable=series.filter(p=>p.available&&p.present&&p.weight!=null&&Number.isFinite(Number(p.weight)));
    if(usable.length){
      const lo=Math.min(...usable.map(p=>Number(p.weight))),hi=Math.max(...usable.map(p=>Number(p.weight)));
      const first=Date.parse(series[0].date),span=Math.max(1,Date.parse(series.at(-1).date)-first);
      let points=[];
      const flush=()=>{if(points.length>1){const line=document.createElementNS(ns,'polyline');line.setAttribute('points',points.join(' '));line.setAttribute('fill','none');line.setAttribute('stroke','#197565');line.setAttribute('stroke-width','2');svg.append(line);}points=[];};
      for(const p of series){
        if(!p.available||!p.present||p.weight==null){flush();continue;}
        const x=12+(Date.parse(p.date)-first)/span*296,y=82-(Number(p.weight)-lo)/(hi-lo||1)*64;
        points.push(`${x},${y}`);const dot=document.createElementNS(ns,'circle');dot.setAttribute('cx',x);dot.setAttribute('cy',y);dot.setAttribute('r','2.5');dot.setAttribute('fill','#197565');
        const title=document.createElementNS(ns,'title');title.textContent=`${p.date} · ${p.weight}%`;dot.append(title);svg.append(dot);
      }flush();container.append(svg);
      const caption=document.createElement('p');caption.className='helper';caption.textContent=`비중 ${number(lo)}~${number(hi)}% · ${series[0].date} ~ ${series.at(-1).date}`;container.append(caption);
    }
    const wrap=document.createElement('div');wrap.className='etf-trend-table';const table=document.createElement('table');
    const head=document.createElement('thead'),tr=document.createElement('tr');for(const title of ['날짜','상태','비중(%)','수량·1CU']){const th=document.createElement('th');th.textContent=title;tr.append(th);}head.append(tr);table.append(head);
    const body=document.createElement('tbody');for(const p of series){const row=document.createElement('tr');[p.date,!p.available?'자료 없음':!p.present?'미편입':'보유',number(p.weight),number(p.quantity,6)].forEach(text=>cell(row,text));body.append(row);}table.append(body);wrap.append(table);container.append(wrap);
  }
  function detailsCell(tr,item,etf,payload,security,signal,version) {
    const td=document.createElement('td'),details=document.createElement('details'),summary=document.createElement('summary');summary.textContent='수량·비중 추이';details.append(summary);td.append(details);tr.append(td);
    const note=document.createElement('p');note.className='helper';
    note.textContent=etf.mode==='date'?`수량·계약수 ${number(item.quantity,6)} · 평가금액 ${number(item.amount,0)}원 · 1CU 기준`:
      `수량·1CU: ${number(item.before_quantity,6)} → ${number(item.after_quantity,6)} · 증감 ${number(item.delta_quantity,6,true)}`;
    details.append(note);
    const trend=document.createElement('div');details.append(trend);let loaded=false;
    details.addEventListener('toggle',async()=>{
      if(!details.open||loaded)return;loaded=true;
      const dates=(payload.available_dates||[]).filter(date=>!payload.as_of||date<=payload.as_of);
      const start=etf.mode==='date'?dates[Math.max(0,dates.length-21)]:etf.start,end=etf.mode==='date'?payload.as_of:etf.end;
      if(!start||!end){trend.textContent='추이를 표시할 저장 날짜가 없습니다.';return;}
      trend.textContent='비중 추이를 불러오는 중…';
      try {
        const data=await requestJSON('/api/etf-holdings?'+new URLSearchParams({ticker:security.ticker,start,end,component:JSON.stringify(componentKey(item))}),{signal});
        if(version!==generation||!details.isConnected)return;
        trend.replaceChildren();renderTrend(trend,data.series);
        if(data.failed_dates?.length){const warning=document.createElement('p');warning.className='helper';warning.textContent=`재수집 실패 날짜 ${data.failed_dates.length}일은 저장된 이전 성공 자료를 사용합니다.`;trend.append(warning);}
      }catch(error){if(version===generation&&error.name!=='AbortError'){trend.textContent=error.message;loaded=false;}}
    });
  }
  return {render(payload,etf,security,signal) {
    const version=++generation,history=etf.mode==='history',compare=etf.mode==='compare',period=history||compare;
    const dates=payload.available_dates||[];
    $('etf-dates').textContent=dates.length?`저장된 ${dates.length}거래일 · ${dates[0]} ~ ${dates.at(-1)} · 변동 이력·종목 추이는 최대 366일`:'저장된 구성종목 자료가 없습니다.';
    if(compare&&!payload.comparison?.available){state('비교할 시작일 또는 종료일의 구성종목 자료가 없습니다. 수집된 두 거래일을 선택하세요.',true);return;}
    if(!period&&!payload.items?.length){state(payload.requested_date?`${payload.requested_date} 구성종목 자료가 없습니다. 휴장일 또는 미수집 날짜인지 확인하세요.`:'저장된 ETF 구성종목 자료가 없습니다. 구성종목을 수집한 뒤 다시 불러오세요.',true);return;}
    $('flow-state').hidden=true;$('flow-retry').hidden=false;$('flow-retry').textContent='구성종목 다시 불러오기';$('flow-result').hidden=true;$('etf-result').hidden=false;
    $('etf-result').setAttribute('aria-labelledby',$('etf-tab-'+etf.mode).id);
    $('flow-asof').textContent=period?`${etf.start} ↔ ${etf.end}`:'구성 기준 '+payload.as_of;
    $('etf-caption').textContent=history?'연속된 저장 거래일의 변화 · 최근 날짜순 · 비중 변화: %p':compare?'시작·종료 구성 비교 · 비중 변화가 큰 순 · 단위: %p':'구성 비중 내림차순 · 수량·평가금액은 상세 보기';
    const headers=history?['기준일','변화','구성종목','이전 비중','이후 비중','증감(%p)','상세']:compare?['변화','구성종목','시작 비중','종료 비중','증감(%p)','상세']:['구성종목','비중(%)','상세'];
    const header=document.createElement('tr');for(const label of headers){const th=document.createElement('th');th.textContent=label;header.append(th);}$('etf-head').replaceChildren(header);
    const all=history?(payload.history?.items||[]):compare?payload.comparison.items:payload.items;
    let items=[...all];
    if(compare){if(etf.changesOnly)items=items.filter(row=>kind(row)!=='unchanged');if(etf.filter!=='all')items=items.filter(row=>kind(row)===etf.filter);}
    if(!history)items.sort((a,b)=>{const x=compare?a.delta_weight:a.weight,y=compare?b.delta_weight:b.weight;if(x==null)return y==null?0:1;if(y==null)return -1;return compare?Math.abs(Number(y))-Math.abs(Number(x)):Number(y)-Number(x);});
    const body=document.createDocumentFragment();
    for(const item of items){
      const tr=document.createElement('tr');
      if(history){const date=cell(tr,item.date),before=document.createElement('small');before.textContent=item.previous_date+' 대비';date.append(before);}
      if(period)cell(tr,labels[kind(item)]);
      const name=cell(tr,item.name),code=document.createElement('small');code.textContent=item.code||'코드 없음';name.append(code);
      if(period){cell(tr,item.change==='added'?'—':number(item.before_weight));cell(tr,item.change==='removed'?'—':number(item.after_weight));const delta=cell(tr,number(item.delta_weight,2,true));delta.className=Number(item.delta_weight)>0?'flow-up':Number(item.delta_weight)<0?'flow-down':'';}
      else cell(tr,number(item.weight));
      detailsCell(tr,item,{...etf},payload,security,signal,version);body.append(tr);
    }
    if(!items.length){const tr=document.createElement('tr'),td=cell(tr,history?'선택한 조건에서 확인된 변동 이력이 없습니다.':'표시할 변동 항목이 없습니다.');td.colSpan=headers.length;body.append(tr);}
    $('etf-body').replaceChildren(body);
    const counts=history?payload.history.summary:all.reduce((sum,row)=>{const key=kind(row);sum[key]=(sum[key]||0)+1;return sum;},{}),unit=history?'건':'개';
    $('etf-summary').textContent=period?`편입 ${counts.added||0}${unit} · 편출 ${counts.removed||0}${unit} · 비중 증가 ${counts.increased||0}${unit} · 비중 감소 ${counts.decreased||0}${unit} · ${history?'필터 결과 '+payload.history.total+'건':'표시 '+items.length+'개'}`:`구성 ${items.length}개 · 비중 내림차순`;
    $('etf-pagination').hidden=!history;
    if(history){const data=payload.history;$('etf-page').textContent=data.total?`${data.offset+1}–${Math.min(data.offset+items.length,data.total)} / ${data.total}`:'0 / 0';$('etf-prev').disabled=data.offset===0;$('etf-next').disabled=data.offset+data.limit>=data.total;}
    const warnings=[];
    if(history){warnings.push(`${payload.basis} · ${payload.history.compared_intervals}개 인접 구간 비교. 기록이 전혀 없는 날짜는 누락 여부를 판단할 수 없습니다.`);if(payload.missing_dates.length)warnings.push(`자료 없음 ${payload.missing_dates.length}일: ${payload.missing_dates.slice(0,8).join(', ')}${payload.missing_dates.length>8?' 외':''}. 이 날짜 전후는 연결해 변동을 판단하지 않습니다.`);}
    const failed=(payload.failed_dates||[]).filter(day=>history||(compare?[etf.start,etf.end]:[payload.as_of]).includes(day));
    if(failed.length)warnings.push(`재수집 실패 ${failed.length}일은 저장된 이전 성공 자료를 사용합니다.`);
    else if(payload.latest_attempt?.status==='failed')warnings.push(`${payload.latest_attempt.as_of} 수집에 실패했습니다. 저장된 성공 자료를 표시합니다.`);
    if(!period&&payload.items.every(row=>row.weight==null||Number(row.weight)===0))warnings.push('비중이 모두 0 또는 누락입니다. 다른 금액으로 비중을 추정하지 않습니다.');
    if(!period&&security?.as_of&&payload.as_of<security.as_of)warnings.push(`구성 기준일은 가격 수집 기준일(${security.as_of})보다 이전입니다.`);
    $('flow-warning').textContent=warnings.join(' ');$('flow-warning').hidden=!warnings.length;
  }};
};
