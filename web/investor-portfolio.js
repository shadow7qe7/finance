/* Period net buying across every traded stock. Exact amounts stay as BigInt. */
(() => {
  'use strict';
  const institutions={'1000':'금융투자','2000':'보험','3000':'투신','3100':'사모','4000':'은행','5000':'기타금융','6000':'연기금'};
  const defaults=()=>({start:'',end:'',investor:'8000',institutions:Object.keys(institutions),market:'all',unit:'value',sort:'net_desc',filter:'all',search:'',topN:10});
  const validDate=x=>typeof x==='string'&&(x===''||(/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x));
  function validate(value){
    if(value==null)return defaults();
    const s={...defaults(),...value};
    if(!Number.isInteger(s.topN)||s.topN<1||s.topN>100)throw Error('원형 그래프 상위 종목 수는 1~100 사이 정수로 입력하세요.');
    if(!validDate(s.start)||!validDate(s.end)||(s.start&&s.end&&s.start>s.end)||
      !['8000','foreign_total','7050','custom'].includes(s.investor)||!['all','KOSPI','KOSDAQ'].includes(s.market)||
      !['value','volume'].includes(s.unit)||!['net_desc','net_asc','buy_desc','sell_desc','abs_desc','name','ticker'].includes(s.sort)||
      !['all','positive','negative','zero'].includes(s.filter)||typeof s.search!=='string'||s.search.length>100||
      !Array.isArray(s.institutions)||s.institutions.length>7||s.institutions.some(c=>!Object.hasOwn(institutions,c)))throw Error('투자자 포트폴리오 설정을 확인하세요.');
    return {...s,institutions:[...new Set(s.institutions)]};
  }
  window.InvestorPortfolioSettings={defaults,validate};
  window.createInvestorPortfolio=function(requestJSON,openChart){
    const $=id=>document.getElementById('ip-'+id),root=document.getElementById('view-investor-portfolio');
    root.innerHTML=`<h2>투자자 포트폴리오 · 기간 누적 순매수</h2>
      <p class="helper">선택한 투자자가 기간 내 매매한 모든 주식을 조회합니다. 순매수 +는 매수 우위, −는 매도 우위입니다. 기간 이전 보유량을 알 수 없어 실제 보유잔고·공매도 포지션·평가손익을 뜻하지 않습니다. ETF 수급은 포함하지 않습니다.</p>
      <form id="ip-form"><div class="ip-controls"><label>투자자<select id="ip-investor"><option value="8000">개인</option><option value="foreign_total">외국인 (기타외국인 포함)</option><option value="7050">기관 전체</option><option value="custom">기관 상세 · 직접 선택 합산</option></select></label>
      <label>시장<select id="ip-market"><option value="all">KOSPI + KOSDAQ</option><option>KOSPI</option><option>KOSDAQ</option></select></label>
      <label>시작일<input id="ip-start" type="date" required></label><label>종료일<input id="ip-end" type="date" required></label>
      <button id="ip-year" type="button">종료일 기준 최근 1년</button><button id="ip-submit" class="primary" type="submit">전체 종목 조회</button></div>
      <fieldset id="ip-institutions" hidden><legend>합산할 세부 기관</legend></fieldset></form>
      <p id="ip-available" class="helper"></p><p id="ip-status" role="status" aria-live="polite"></p>
      <div id="ip-results" hidden><h3 id="ip-title"></h3><p id="ip-coverage" class="helper"></p><p id="ip-warning" class="ip-warning" hidden></p>
      <div class="ip-controls"><label>표시 기준<select id="ip-unit"><option value="value">금액 (원)</option><option value="volume">수량 (주)</option></select></label>
      <label>정렬<select id="ip-sort"><option value="net_desc">순매수 높은 순</option><option value="net_asc">순매도 높은 순</option><option value="buy_desc">매수 높은 순</option><option value="sell_desc">매도 높은 순</option><option value="abs_desc">순매수 절댓값 높은 순</option><option value="name">종목명순</option><option value="ticker">종목코드순</option></select></label>
      <label>종목 구분<select id="ip-filter"><option value="all">전체 매매 종목</option><option value="positive">순매수 종목</option><option value="negative">순매도 종목</option><option value="zero">순매수 0 종목</option></select></label>
      <label>결과 내 검색<input id="ip-search" type="search" maxlength="100" placeholder="종목명 또는 코드"></label></div>
      <p id="ip-totals"></p><div class="ip-result-layout"><div class="ip-table-column"><div class="flow-table-wrap" role="region" aria-label="투자자별 전체 종목 기간 매매 현황" tabindex="0"><table class="flow-table"><caption id="ip-caption"></caption><thead><tr><th>종목</th><th>시장</th><th>누적 매수</th><th>누적 매도</th><th>기간 순매수 (+/−)</th><th>확인 일수 / 종목 관측일</th><th>차트</th></tr></thead><tbody id="ip-body"></tbody></table></div>
      <div class="ip-controls"><button id="ip-prev" type="button">이전</button><span id="ip-page"></span><button id="ip-next" type="button">다음</button></div></div>
      <aside class="ip-pies" aria-label="전체 종목 순매수·순매도 금액 비중"><label>원형 그래프 상위 종목 수 (N)<input id="ip-topN" type="number" min="1" max="100" step="1"></label><p class="helper">전체 조회 종목의 금액 기준입니다. 표의 검색·필터·페이지·금액/수량 선택과 관계없이 계산합니다. 상위 N개 이외는 기타로 합산합니다.</p><div id="ip-buy-pie"></div><div id="ip-sell-pie"></div></aside></div></div>`;
    for(const [code,label] of Object.entries(institutions)){const l=document.createElement('label'),n=document.createElement('input');n.type='checkbox';n.value=code;l.append(n,document.createTextNode(label));$('institutions').append(l);}
    let state=defaults(),payload=null,controller=null,generation=0,page=0,availability=null,statusLoading=null;
    const node=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
    const norm=x=>String(x).normalize('NFKC').toLowerCase().replace(/\s+/g,'');
    function read(){return validate({...state,...Object.fromEntries(['start','end','investor','market','unit','sort','filter','search'].map(k=>[k,$(k).value])),topN:Number($('topN').value),institutions:[...$('institutions').querySelectorAll('input:checked')].map(n=>n.value)});}
    function sync(){for(const k of ['start','end','investor','market','unit','sort','filter','search','topN'])$(k).value=state[k];$('institutions').querySelectorAll('input').forEach(n=>n.checked=state.institutions.includes(n.value));$('institutions').hidden=state.investor!=='custom';}
    function cancel(){generation++;controller?.abort();controller=null;$('submit').disabled=false;}
    function stale(){cancel();payload=null;$('results').hidden=true;$('status').textContent='조건이 바뀌었습니다. 전체 종목 조회를 눌러 합산하세요.';}
    function year(){if(!$('end').value)return;const d=new Date($('end').value+'T00:00:00Z'),month=d.getUTCMonth();d.setUTCFullYear(d.getUTCFullYear()-1);if(d.getUTCMonth()!==month)d.setUTCDate(0);$('start').value=d.toISOString().slice(0,10);}
    const number=(v,signed=false)=>v==null?'—':(signed&&BigInt(v)>0n?'+':'')+BigInt(v).toLocaleString('ko-KR');
    function renderPie(side){
      const buying=side==='buy',title=buying?'순매수 금액 비중':'순매도 금액 비중',host=$(side+'-pie');host.replaceChildren();host.className='ip-pie-card';
      const rows=payload.items.filter(r=>r.net_value!=null).map(r=>({...r,amount:BigInt(r.net_value)*(buying?1n:-1n)})).filter(r=>r.amount>0n);
      rows.sort((a,b)=>a.amount===b.amount?a.ticker.localeCompare(b.ticker)||a.market.localeCompare(b.market):a.amount>b.amount?-1:1);
      const total=rows.reduce((sum,r)=>sum+r.amount,0n),entries=rows.slice(0,state.topN).map(r=>({label:r.name+' · '+r.ticker,amount:r.amount}));
      const other=total-entries.reduce((sum,r)=>sum+r.amount,0n);
      if(other>0n)entries.push({label:'기타 ('+(rows.length-entries.length)+'종목)',amount:other,other:true});
      host.dataset.total=String(total);host.append(node('h4',title),node('p',`전체 ${rows.length.toLocaleString()}종목 · 합계 ${number(total)}원`));
      const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 240 240');svg.setAttribute('role','img');svg.setAttribute('aria-label',title+' · '+number(total)+'원');
      const circle=(color)=>{const n=document.createElementNS(ns,'circle');for(const [k,v] of Object.entries({cx:120,cy:120,r:85,fill:'none',stroke:color,'stroke-width':42}))n.setAttribute(k,v);return n;};
      svg.append(circle('#e5ebe8'));
      const legend=node('ol','');legend.className='ip-pie-legend';let used=0n;
      const percent=amount=>{const hundredths=(amount*10000n+total/2n)/total;return hundredths===0n&&amount>0n?'<0.01%':`${hundredths/100n}.${String(hundredths%100n).padStart(2,'0')}%`;};
      entries.forEach((entry,i)=>{
        const color=entry.other?'#9ca9a5':`hsl(${(i*137.508+(buying?8:208))%360} 57% 47%)`,pct=percent(entry.amount);
        const arc=circle(color),circumference=2*Math.PI*85,ratio=Number(entry.amount*1000000000n/total)/1e9,offset=Number(used*1000000000n/total)/1e9;
        arc.setAttribute('stroke-dasharray',`${ratio*circumference} ${circumference}`);arc.setAttribute('stroke-dashoffset',-offset*circumference);arc.setAttribute('transform','rotate(-90 120 120)');
        const tip=document.createElementNS(ns,'title');tip.textContent=`${entry.label}: ${number(entry.amount)}원 (${pct})`;arc.append(tip);svg.append(arc);used+=entry.amount;
        const li=node('li',''),swatch=node('span',''),label=node('span',entry.label),value=node('strong',pct),amount=node('small',number(entry.amount)+'원');
        li.dataset.amount=String(entry.amount);li.dataset.other=String(!!entry.other);li.title=tip.textContent;swatch.className='ip-pie-swatch';swatch.style.background=color;label.className='ip-pie-name';li.append(swatch,label,value,amount);legend.append(li);
      });
      const center=document.createElementNS(ns,'text');center.setAttribute('x','120');center.setAttribute('y','125');center.setAttribute('text-anchor','middle');center.setAttribute('fill','#365d50');center.setAttribute('font-size','16');center.textContent=total?'금액 기준':'자료 없음';svg.append(center);host.append(svg);
      if(total)host.append(legend);else host.append(node('p',`해당 기간에 합산 가능한 ${buying?'순매수':'순매도'} 금액이 없습니다.`));
    }
    function render(){
      if(!payload)return;
      renderPie('buy');renderPie('sell');
      const unit=state.unit,suffix=unit==='value'?'원':'주',key='net_'+unit;
      const rows=payload.items.filter(r=>(!state.search||norm(r.name+' '+r.ticker).includes(norm(state.search)))&&
        (state.filter==='all'||(r[key]!=null&&(state.filter==='positive'?BigInt(r[key])>0n:state.filter==='negative'?BigInt(r[key])<0n:BigInt(r[key])===0n))));
      rows.sort((a,b)=>{
        if(state.sort==='name')return a.name.localeCompare(b.name,'ko')||a.ticker.localeCompare(b.ticker);
        if(state.sort==='ticker')return a.ticker.localeCompare(b.ticker)||a.market.localeCompare(b.market);
        const metric=(state.sort==='buy_desc'?'buy_':state.sort==='sell_desc'?'sell_':'net_')+unit;
        if(a[metric]==null||b[metric]==null)return a[metric]==null?(b[metric]==null?0:1):-1;
        let av=BigInt(a[metric]),bv=BigInt(b[metric]);if(state.sort==='abs_desc'){av=av<0n?-av:av;bv=bv<0n?-bv:bv;}
        return (av===bv?0:av>bv?1:-1)*(state.sort==='net_asc'?1:-1)||a.ticker.localeCompare(b.ticker)||a.market.localeCompare(b.market);
      });
      const pages=Math.max(1,Math.ceil(rows.length/100));page=Math.min(page,pages-1);
      $('title').textContent=payload.label+' · '+payload.start+' ~ '+payload.end;
      $('coverage').textContent=payload.coverage.map(c=>`${c.market}: ${c.first||'없음'} ~ ${c.last||'없음'} (${c.days}일 저장)`).join(' / ')+'. 종목별 합산 일수는 상장·상장폐지 또는 자료 누락에 따라 다를 수 있습니다.';
      const warnings=['저장된 자료만 합산합니다. 미수집 날짜·누락 행은 0으로 간주하지 않으며, 수집일 외 거래일의 완전성은 보장하지 않습니다.'];
      for(const c of payload.coverage){if(!c.days)warnings.push(c.market+'은 선택 기간의 자료가 없습니다.');if(c.available_first&&payload.start<c.available_first)warnings.push(c.market+'의 수집 시작일('+c.available_first+')보다 요청 시작일이 빠릅니다.');if(c.available_last&&payload.end>c.available_last)warnings.push(c.market+'의 최신 수집일 이후 기간이 포함됩니다.');if(c.missing_known_dates.length)warnings.push(c.market+'에 다른 시장·수집 기록으로 확인된 '+c.missing_known_dates.length+'일의 자료가 없습니다.');}
      if(payload.unresolved_attempts.length)warnings.push('완료되지 않은 수집·재수집 기록 '+payload.unresolved_attempts.length+'건이 있습니다.');
      if(payload.items.some(r=>r.incomplete_days))warnings.push('일부 자료가 없는 종목은 확인된 거래만 합산했습니다. 표에서 기관별 누락 일수를 확인하세요.');
      $('warning').textContent=warnings.join(' ');$('warning').hidden=false;
      const sums=['buy_','sell_','net_'].map(prefix=>rows.some(r=>r[prefix+unit]!=null)?rows.reduce((total,r)=>total+BigInt(r[prefix+unit]??'0'),0n):null);
      $('totals').textContent=`조회된 매매 종목 ${payload.items.length.toLocaleString()}개 / 현재 필터 ${rows.length.toLocaleString()}개 · 표시 대상 확인 거래 합계: 매수 ${number(sums[0])}${suffix} · 매도 ${number(sums[1])}${suffix} · 순매수 ${number(sums[2],true)}${suffix}`;
      $('caption').textContent=`${unit==='value'?'금액 · 원':'수량 · 주'} · 선택 기간 누적 순매수 (실제 보유잔고 아님)`;
      const body=document.createDocumentFragment();
      for(const r of rows.slice(page*100,(page+1)*100)){
        const tr=document.createElement('tr');tr.append(node('th',r.name+' · '+r.ticker),node('td',r.market));
        for(const prefix of ['buy_','sell_','net_']){const v=r[prefix+unit],td=node('td',v==null?'자료 없음':number(v,prefix==='net_'));if(prefix==='net_'&&v!=null)td.className=BigInt(v)>0n?'flow-up':BigInt(v)<0n?'flow-down':'flow-zero';tr.append(td);}
        const missing=Object.entries(r.missing_by_investor||{}).filter(([,n])=>n>0)
          .map(([c,n])=>(institutions[c]||{'8000':'개인','foreign_total':'외국인','7050':'기관 전체'}[c])+' '+n+'일').join(', ');
        tr.append(node('td',r.summed_days+' / '+r.observed_days+(r.incomplete_days?' · 자료 누락 '+r.incomplete_days+'일'+(missing?' ('+missing+')':''):'')));
        const td=document.createElement('td'),b=node('button','차트');b.type='button';b.onclick=()=>{try{openChart(r);}catch(e){$('status').textContent=e.message;}};td.append(b);tr.append(td);body.append(tr);
      }
      if(!rows.length){const tr=document.createElement('tr'),td=node('td','조건에 맞는 매매 종목이 없습니다.');td.colSpan=7;tr.append(td);body.append(tr);}
      $('body').replaceChildren(body);$('page').textContent=`${page+1} / ${pages}페이지 · 100개씩 표시`;$('prev').disabled=page===0;$('next').disabled=page===pages-1;$('results').hidden=false;
    }
    async function query(){
      let version=null;
      try{state=read();if(!state.start||!state.end)throw Error('시작일·종료일을 입력하세요.');if(state.investor==='custom'&&!state.institutions.length)throw Error('세부 기관을 하나 이상 선택하세요.');
        cancel();version=generation;controller=new AbortController();$('submit').disabled=true;$('results').hidden=true;payload=null;$('status').textContent='전체 매매 종목을 합산하고 있습니다…';
        const params=new URLSearchParams({start:state.start,end:state.end,investor:state.investor,markets:state.market==='all'?'KOSPI,KOSDAQ':state.market,institutions:state.institutions.join(',')});
        const result=await requestJSON('/api/investor-portfolio?'+params,controller.signal);if(version!==generation)return;
        payload=result;page=0;render();$('status').textContent='전체 '+result.items.length.toLocaleString()+'개 매매 종목 조회 완료. 정렬과 검색은 전체 결과에 적용됩니다.';
      }catch(e){if(e.name!=='AbortError'&&(version===null||version===generation))$('status').textContent=e.message;}finally{if(version===generation)$('submit').disabled=false;}
    }
    $('form').onsubmit=e=>{e.preventDefault();query();};
    root.addEventListener('change',e=>{try{state=read();sync();if(e.target.closest('#ip-form'))stale();else{page=0;render();}}catch(e){$('status').textContent=e.message;}});
    $('search').oninput=()=>{state.search=$('search').value;page=0;render();};
    $('year').onclick=()=>{year();$('start').dispatchEvent(new Event('change',{bubbles:true}));};
    $('prev').onclick=()=>{page--;render();};$('next').onclick=()=>{page++;render();};
    sync();
    return {getState(){try{state=read();}catch{}return {...state,institutions:[...state.institutions]};},restore(value){cancel();state=validate(value);payload=null;sync();$('results').hidden=true;$('status').textContent='기간·투자자를 선택하고 전체 종목 조회를 누르세요.';},async activate(){
      if(statusLoading)return statusLoading;
      statusLoading=(async()=>{try{availability=availability||await requestJSON('/api/investor-flow-status');$('available').textContent='저장 범위: '+availability.markets.map(m=>`${m.market} ${m.first_date} ~ ${m.last_date}`).join(' / ');
        if(!state.end){state.end=availability.markets.map(m=>m.last_date).sort().at(-1)||new Date().toISOString().slice(0,10);$('end').value=state.end;if(!state.start){year();state.start=$('start').value;}sync();}
      }catch(e){$('available').textContent=e.message;}finally{statusLoading=null;}})();return statusLoading;
    }};
  };
})();
