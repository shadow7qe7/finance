(() => {
  'use strict';
  const fields={eps:'EPS (원)',per:'PER (배)',pbr:'PBR (배)',bps:'BPS (원)',dps:'DPS (원)',
    dividend_yield_pct:'배당수익률 (%)',ma_gap:'종가의 120주 이평 대비 차이 (%)'};
  const operators={le:'이하',ge:'이상',lt:'미만',gt:'초과',up:'년 연속 증가',down:'년 연속 감소'};
  const trend=op=>op==='up'||op==='down';
  const label=r=>fields[r.field]+' '+r.value+(trend(r.op)?'':' ')+operators[r.op];
  function valid(r){
    return r && Object.hasOwn(fields,r.field) && Object.hasOwn(operators,r.op) && Number.isFinite(r.value) &&
      (!trend(r.op)||(r.field!=='ma_gap' && Number.isInteger(r.value) && r.value>=1 && r.value<=50));
  }
  function numeric(value,field){
    return Number.isFinite(value) && (field!=='per'||value>0) ? value : null;
  }
  function valueOf(stock,field){
    if(field==='ma_gap') return stock.sma120>0 && stock.close>0 ? (stock.close-stock.sma120)*100/stock.sma120 : null;
    return numeric(stock[field],field);
  }
  const columnLabels={name:'종목',market:'시장',market_cap:'시가총액 (원)',...fields};
  const koreanOrder=new Intl.Collator('ko-KR');
  function formatMarketCap(amount,format){
    if(amount===null)return '—';
    if(format==='won')return amount.toLocaleString('ko-KR');
    const parts=[];
    for(const unit of ['', '만', '억', '조', '경']){
      const group=amount%10000n;
      if(group)parts.unshift(group.toLocaleString('ko-KR')+unit);
      amount/=10000n;
      if(!amount)break;
    }
    return (parts.join(' ')||'0')+'원';
  }
  function columnValue(stock,key){
    if(key==='name')return stock.name||stock.ticker;
    if(key==='market')return stock.market;
    if(key==='market_cap')return stock.market_cap==null?null:BigInt(stock.market_cap);
    return valueOf(stock,key);
  }
  function compareStocks(left,right,order){
    for(const {key,descending} of order){
      const a=columnValue(left,key), b=columnValue(right,key);
      if(a===b)continue;
      if(a===null)return 1;
      if(b===null)return -1;
      const delta=typeof a==='string'?koreanOrder.compare(a,b):a<b?-1:1;
      if(delta)return descending?-delta:delta;
    }
    return 0;
  }
  function matches(stock,rule,metrics){
    let current=valueOf(stock,rule.field);
    if(current===null) return null;
    if(trend(rule.op)){
      const column=metrics.indexOf(rule.field);
      for(let i=0;i<rule.value;i++){
        const past=numeric(stock.history[i]?.[column],rule.field);
        if(past===null) return null;
        if(rule.op==='up'?current<=past:current>=past) return false;
        current=past;
      }
      return true;
    }
    switch(rule.op){
      case 'le':return current<=rule.value;
      case 'ge':return current>=rule.value;
      case 'lt':return current<rule.value;
      case 'gt':return current>rule.value;
    }
  }
  function evaluate(stock,rules,combine,metrics){
    if(!stock) return null;
    const values=rules.map(r=>matches(stock,r,metrics));
    const decisive=combine==='any';
    if(values.includes(decisive)) return decisive;
    return values.includes(null)?null:!decisive;
  }
  const stateLabel=v=>v===null?'자료 부족':v?'충족':'미충족';
  const storageKey='orca-stock-alerts-v1';
  window.createScreener=function(request,showTab){
    const $=id=>document.getElementById('sc-'+id);
    const el=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
    const button=(text,fn)=>{const b=el('button',text);b.type='button';b.onclick=fn;return b;};
    const select=options=>{const n=el('select');for(const [v,t] of Object.entries(options))n.add(new Option(t,v));return n;};
    const stockKey=s=>s.market+'/'+s.ticker;
    const title=s=>(s.name||s.ticker)+' · '+s.ticker+' · '+s.market;
    const describe=w=>w.rules.map(label).join(w.combine==='any'?' 또는 ':' 그리고 ');
    let data=null, stocks=new Map(), pending=null, searched=false,page=0,selected=null,watchState,storageOK=true;
    let sortOrder=[];
    const banner=document.getElementById('screen-alert-banner');
    function load(){
      let s;
      try{s=JSON.parse(localStorage.getItem(storageKey));}catch{}
      return {paused:s?.paused===true,desktop:s?.desktop===true,events:Array.isArray(s?.events)?s.events.filter(e=>typeof e==='string').slice(0,100):[],
        watches:Array.isArray(s?.watches)?s.watches.filter(w=>w && typeof w.id==='string' && typeof w.key==='string' &&
          ['all','any'].includes(w.combine) && Array.isArray(w.rules) && w.rules.length && w.rules.every(valid)):[]};
    }
    watchState=load();
    function persist(){
      try{localStorage.setItem(storageKey,JSON.stringify(watchState));}
      catch{storageOK=false;$('feedback').textContent='브라우저 저장소를 사용할 수 없어 이 탭에서만 유지됩니다.';}
      renderWatches();
    }
    function addRule(rule={field:'per',op:'le',value:10}){
      const row=el('div');row.className='bt-controls';
      const field=select(fields),op=select(operators),value=el('input');
      field.value=rule.field;op.value=rule.op;value.type='number';value.value=rule.value;
      const inputLabel=(t,n)=>{const l=el('label',t);l.append(n);return l;};
      const numberLabel=inputLabel('기준값',value);
      function layout(){
        for(const o of op.options)o.disabled=field.value==='ma_gap' && trend(o.value);
        if(op.selectedOptions[0].disabled)op.value='ge';
        const annual=trend(op.value);
        numberLabel.firstChild.textContent=annual?'연속 비교 횟수 (년)':'기준값';
        value.step=annual?'1':'any';value.min=annual?'1':'';value.max=annual?'50':'';
      }
      field.onchange=()=>{if(field.value==='ma_gap'){op.value='ge';value.value=0;}layout();};
      op.onchange=()=>{if(trend(op.value))value.value=3;layout();};
      row.append(inputLabel('지표',field),inputLabel('비교',op),numberLabel,button('조건 삭제',()=>{
        if($('rules').children.length>1)row.remove();
        else $('status').textContent='검색 조건을 하나 이상 남겨 주세요.';
      }));
      $('rules').append(row);layout();
    }
    function readRules(){
      return [...$('rules').children].map(row=>{
        const [field,op]=row.querySelectorAll('select');
        const r={field:field.value,op:op.value,value:row.querySelector('input').valueAsNumber};
        if(!valid(r))throw Error('조건 기준값을 입력하세요. 연속 비교 횟수는 1~50년 정수입니다.');
        return r;
      });
    }
    function renderResults(){
      if(!data || !selected)return;
      const {rules,combine,market}=selected, hits=[];let unknown=0;
      for(const s of data.items){
        if(market!=='all'&&s.market!==market)continue;
        const result=evaluate(s,rules,combine,data.metrics);
        if(result===true)hits.push(s);else if(result===null)unknown++;
      }
      const columns=['name','market','market_cap',...new Set(rules.map(r=>r.field))];
      sortOrder=sortOrder.filter(entry=>columns.includes(entry.key));
      if(sortOrder.length)hits.sort((a,b)=>compareStocks(a,b,sortOrder));
      const perPage=50,last=Math.max(0,Math.ceil(hits.length/perPage)-1);
      page=Math.min(page,last);
      $('status').textContent=describe(selected)+' · 일치 '+hits.length.toLocaleString()+'종목 · 자료 부족 '+unknown.toLocaleString()+'종목';
      const host=$('results');host.replaceChildren();
      $('sort-tools').hidden=false;
      $('sort-reset').disabled=!sortOrder.length;
      const table=el('table'),head=table.createTHead().insertRow(),body=table.createTBody();
      for(const key of columns){
        const rank=sortOrder.findIndex(entry=>entry.key===key);
        const order=sortOrder[rank];
        const heading=el('th');heading.scope='col';
        if(rank===0)heading.setAttribute('aria-sort',order.descending?'descending':'ascending');
        const suffix=order?' · '+(rank+1)+(order.descending?' ↓':' ↑'):'';
        const control=button(columnLabels[key]+suffix,()=>{
          if(order)order.descending=!order.descending;
          else sortOrder.push({key,descending:key==='market_cap'});
          page=0;renderResults();
          host.querySelector('[data-sort="'+key+'"]').focus();
        });
        control.dataset.sort=key;
        control.setAttribute('aria-label',columnLabels[key]+(order?' · '+(rank+1)+'순위 '+(order.descending?'내림차순':'오름차순'):' 정렬'));
        heading.append(control);head.append(heading);
      }
      head.append(el('th','알림 대상'));
      hits.slice(page*perPage,(page+1)*perPage).forEach(s=>{
        const row=body.insertRow();row.insertCell().textContent=(s.name||'')+' · '+s.ticker;row.insertCell().textContent=s.market;
        row.insertCell().textContent=formatMarketCap(columnValue(s,'market_cap'),$('cap-format').value);
        for(const c of columns.slice(3))row.insertCell().textContent=columnValue(s,c)?.toLocaleString('ko-KR',{maximumFractionDigits:2})??'—';
        row.insertCell().append(button('종목 선택',()=>{$('ticker').value=title(s);$('save').focus();}));
      });
      const wrap=el('div');wrap.className='flow-table-wrap';wrap.append(table);host.append(wrap);
      if(last){const nav=el('div');nav.className='bt-controls';
        const prev=button('이전',()=>{page--;renderResults();}),next=button('다음',()=>{page++;renderResults();});
        prev.disabled=!page;next.disabled=page===last;nav.append(prev,el('span',(page+1)+' / '+(last+1)),next);host.append(nav);}
    }
    function renderWatches(){
      $('master').textContent=watchState.paused?'전체 알림 OFF':'전체 알림 ON';
      $('master').setAttribute('aria-pressed',String(!watchState.paused));
      $('desktop').checked=watchState.desktop;
      $('watches').replaceChildren();
      for(const w of watchState.watches){
        const row=el('div');row.className='bt-controls';
        const s=stocks.get(w.key);
        const current=data?stateLabel(evaluate(s,w.rules,w.combine,data.metrics)):'확인 대기';
        row.append(el('strong',w.name),el('span',describe(w)),el('span',current));
        const toggle=button(w.enabled?'알림 ON':'알림 OFF',async()=>{
          if(!w.enabled){try{await refresh();}catch{return;}}
          const item=watchState.watches.find(x=>x.id===w.id);if(!item)return;
          item.enabled=!item.enabled;
          item.last=evaluate(stocks.get(item.key),item.rules,item.combine,data?.metrics||[]);
          persist();
        });
        toggle.setAttribute('aria-pressed',String(w.enabled));
        row.append(toggle,button('삭제',()=>{watchState.watches=watchState.watches.filter(x=>x.id!==w.id);persist();}));
        $('watches').append(row);
      }
      if(!watchState.watches.length)$('watches').textContent='등록된 종목 알림이 없습니다.';
      $('events').replaceChildren(...watchState.events.map(e=>el('li',e)));
    }
    function showBanner(message){
      banner.querySelector('span').textContent='조건 달성 · '+message;
      banner.hidden=false;
    }
    function checkWatches(){
      if(watchState.paused){renderWatches();return;}
      const messages=[];let changed=false;
      for(const w of watchState.watches){
        if(!w.enabled)continue;
        const s=stocks.get(w.key), now=evaluate(s,w.rules,w.combine,data.metrics);
        if(now===null || w.last===now)continue;
        if(now && w.last!==true){
          messages.push(data.markets[s.market][0]+' 기준 · '+w.name+' · '+describe(w));
        }
        w.last=now;changed=true;
      }
      if(messages.length){
        watchState.events=[...messages,...watchState.events].slice(0,100);
        const message=messages.length===1?messages[0]:messages[0]+' 외 '+(messages.length-1)+'건';
        showBanner(message);
        if(watchState.desktop && window.Notification?.permission==='granted'){
          try{new window.Notification('종목 조건 달성',{body:message});}catch{}
        }
      }
      if(changed)persist();else renderWatches();
    }
    function refresh(){
      if(pending)return pending;
      $('refresh').disabled=true;
      pending=(async()=>{
        const next=await request('/api/screener'+(data?'?version='+encodeURIComponent(data.version):''));
        if(!next.unchanged){
          if(!Array.isArray(next.items)||!next.markets||!next.metrics)throw Error('조건검색 자료 형식을 확인하세요.');
          data=next;stocks=new Map(data.items.map(s=>[stockKey(s),s]));
          $('stocks').replaceChildren(...data.items.map(s=>new Option(title(s),title(s))));
        }
        $('source').textContent=Object.entries(data.markets).map(([m,days])=>m+' '+days[0]+' · 전년 비교 '+(days.slice(1).filter(Boolean).join(', ')||'자료 없음')).join(' / ');
        // Multiple open tabs may receive the same revision at the same time.
        if(navigator.locks && storageOK){
          await navigator.locks.request(storageKey,()=>{watchState=load();checkWatches();});
        }else checkWatches();
        if(searched)renderResults();
      })().catch(e=>{$('source').textContent='갱신 실패 · '+e.message;throw e;})
        .finally(()=>{pending=null;$('refresh').disabled=false;});
      return pending;
    }
    const refreshQuietly=()=>refresh().catch(()=>{});
    $('search').onclick=async()=>{try{
      const rules=readRules();if(!data)await refresh();
      selected={rules,combine:$('combine').value,market:$('market').value};page=0;searched=true;renderResults();
    }catch(e){$('status').textContent=e.message;}};
    $('add').onclick=()=>addRule();$('refresh').onclick=refreshQuietly;
    $('sort-reset').onclick=()=>{sortOrder=[];page=0;renderResults();};
    const capFormat=$('cap-format'),formatKey='orca-screener-cap-format';
    try{if(localStorage.getItem(formatKey)==='korean')capFormat.value='korean';}catch{}
    capFormat.onchange=()=>{
      try{localStorage.setItem(formatKey,capFormat.value);}catch{}
      renderResults();
    };
    $('master').onclick=async()=>{
      if(watchState.paused){
        try{await refresh();}catch{return;}
        for(const w of watchState.watches)w.last=evaluate(stocks.get(w.key),w.rules,w.combine,data.metrics);
      }
      watchState.paused=!watchState.paused;persist();
    };
    $('save').onclick=async()=>{try{
      const rules=readRules(),combine=$('combine').value;if(!data)await refresh();
      const q=$('ticker').value.trim().toLowerCase();
      const found=data.items.filter(s=>[s.name,s.ticker,title(s)].some(v=>String(v).toLowerCase()===q));
      if(found.length!==1)throw Error('지켜볼 종목 하나를 목록에서 선택하거나 종목코드를 입력하세요.');
      const s=found[0], key=stockKey(s), last=evaluate(s,rules,combine,data.metrics);
      if(watchState.watches.some(w=>w.key===key&&w.combine===combine&&JSON.stringify(w.rules)===JSON.stringify(rules)))throw Error('이미 등록한 종목과 조건입니다.');
      watchState.watches.push({id:crypto.randomUUID(),key,name:title(s),last,enabled:true,rules,combine});
      $('feedback').textContent='알림 등록 · 현재 '+stateLabel(last);persist();
    }catch(e){$('feedback').textContent=e.message;}};
    $('desktop').onchange=async()=>{
      const enable=$('desktop').checked;
      try{
        if(enable && (!window.Notification || await window.Notification.requestPermission()!=='granted'))throw Error('브라우저 알림 권한이 필요합니다. 화면 알림은 계속 동작합니다.');
        watchState.desktop=enable;persist();
      }catch(e){$('desktop').checked=watchState.desktop=false;$('feedback').textContent=e.message;persist();}
    };
    banner.querySelector('button').onclick=()=>{showTab();banner.hidden=true;$('log').open=true;$('log').scrollIntoView();};
    banner.lastElementChild.onclick=()=>{banner.hidden=true;};
    window.addEventListener('storage',e=>{
      if(e.key!==storageKey)return;
      const previous=watchState.events[0];
      watchState=load();
      if(watchState.events[0] && watchState.events[0]!==previous)showBanner(watchState.events[0]);
      renderWatches();
    });
    const watching=()=>!watchState.paused&&watchState.watches.some(w=>w.enabled);
    const active=()=>!document.getElementById('view-screener').hidden||watching();
    const poll=()=>{if(active())refreshQuietly();};
    window.setInterval(poll,300000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)poll();});
    addRule();renderWatches();if(watching())refreshQuietly();
    return {activate:refreshQuietly};
  };
})();
