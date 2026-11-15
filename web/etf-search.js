window.createETFSearch = function (requestJSON, openChart) {
  'use strict';
  const $=id=>document.getElementById(id);
  let controller=null,request=0,loaded=false,lastQuery=null,offset=0;
  function message(text){$('etf-search-status').textContent=text;}
  function reset(){request++;controller?.abort();loaded=false;lastQuery=null;$('view-etf-search').setAttribute('aria-busy','false');$('etf-search-results').hidden=true;$('etf-search-coverage').textContent='';message('');}
  async function search(page=0,query=$('etf-search-query').value.trim()) {
    if(lastQuery!==null&&query!==lastQuery)$('etf-search-weight-term').value='';
    const sort=$('etf-search-sort').value,weightTerm=$('etf-search-weight-term').value;
    const id=++request;controller?.abort();controller=new AbortController();
    loaded=true;lastQuery=query;offset=page;$('etf-search-results').hidden=true;
    $('etf-search-coverage').textContent='';$('view-etf-search').setAttribute('aria-busy','true');
    message('최신 저장 구성종목에서 ETF를 찾는 중…');
    try {
      const data=await requestJSON('/api/etf-search?'+new URLSearchParams({q:query,offset:String(page),limit:'50',sort,weight_term:weightTerm}),{signal:controller.signal});
      if(id!==request)return;
      const target=$('etf-search-weight-term');
      target.replaceChildren(new Option('일치한 포함 종목 합산',''),...(data.positive_terms||[]).map(term=>new Option(term+' · 일치 종목 비중',term)));
      target.value=weightTerm; if(target.selectedIndex<0)target.value='';
      $('etf-search-weight-title').textContent=weightTerm?`${weightTerm} 비중`:'합산 비중';
      const coverage=[`구성 저장 ETF ${data.searched_etfs}개 검색 · 자료 없는 ETF ${data.missing_etfs}개 제외`];
      if(data.latest_date)coverage.push(`저장 기준일 ${data.oldest_date} ~ ${data.latest_date}`);
      if(data.older_etfs)coverage.push(`가장 최근 저장일보다 오래된 ETF ${data.older_etfs}개 포함 · 각 결과의 날짜를 확인하세요`);
      if(data.failed_etfs)coverage.push(`최근 수집 실패 ETF ${data.failed_etfs}개는 이전 성공 자료로 검색`);
      $('etf-search-coverage').textContent=coverage.join(' / ');
      if(!data.searched_etfs){message('검색할 구성종목 자료가 없습니다. ETF 구성종목을 먼저 수집하세요.');return;}
      message(`검색식: ${query||'전체'} · 일치하는 ETF ${data.total}개`);
      const body=document.createDocumentFragment();
      for(const item of data.items) {
        const row=document.createElement('tr'),name=document.createElement('td'),date=document.createElement('td'),matches=document.createElement('td'),action=document.createElement('td');
        const title=document.createElement('strong'),code=document.createElement('small');title.textContent=item.name;code.textContent=item.ticker;name.append(title,code);
        date.textContent=item.as_of;
        if(item.as_of!==data.latest_date){const note=document.createElement('small');note.textContent='이전 기준일';date.append(note);}
        if(item.latest_attempt_failed){const note=document.createElement('small');note.textContent='최근 수집 실패';date.append(note);}
        for(const holding of item.matched_holdings) {
          const badge=document.createElement('span');badge.className='etf-match';
          const weight=holding.weight===null?'비중 미제공':Number(holding.weight).toLocaleString('ko-KR',{maximumFractionDigits:2})+'%';
          badge.textContent=`${holding.name}${holding.code?' · '+holding.code:''} · ${weight}`;matches.append(badge);
        }
        if(item.matched_count>item.matched_holdings.length){const more=document.createElement('span');more.textContent=`외 ${item.matched_count-item.matched_holdings.length}개`;matches.append(more);}
        if(!item.matched_count)matches.textContent=query?'제외 조건 충족':`전체 구성 ${item.holdings_count}개`;
        const button=document.createElement('button');button.type='button';button.textContent='차트 열기';button.dataset.openEtf=item.ticker;
        button.addEventListener('click',()=>{try {openChart(item.ticker);}catch(error){message(error.message);}});
        const weightCell=document.createElement('td');weightCell.className='etf-sort-weight';
        weightCell.textContent=item.sort_weight==null?'—':Number(item.sort_weight).toLocaleString('ko-KR',{maximumFractionDigits:6})+'%';
        weightCell.title=item.sort_weight==null?((data.positive_terms||[]).length?'비중 미제공 항목 포함':'포함 조건 없음'):`${item.sort_weight}%`;
        action.append(button);row.append(name,date,matches,weightCell,action);body.append(row);
      }
      if(!data.items.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=5;cell.textContent='조건에 맞는 ETF가 없습니다. 검색어·조건식 또는 수집 범위를 확인하세요.';row.append(cell);body.append(row);}
      $('etf-search-body').replaceChildren(body);$('etf-search-results').hidden=false;
      $('etf-search-page').textContent=data.total?`${page+1}–${Math.min(page+data.items.length,data.total)} / ${data.total}`:'0 / 0';
      $('etf-search-prev').disabled=page===0;$('etf-search-next').disabled=page+data.limit>=data.total;
    } catch(error) {if(id===request&&error.name!=='AbortError'){loaded=false;message(error.message);}}
    finally {if(id===request)$('view-etf-search').setAttribute('aria-busy','false');}
  }
  $('etf-search-form').addEventListener('submit',event=>{event.preventDefault();search();});
  $('etf-search-query').addEventListener('input',()=>{$('etf-search-weight-term').value='';});
  for(const id of ['etf-search-sort','etf-search-weight-term'])$(id).addEventListener('change',()=>search(0,lastQuery??$('etf-search-query').value.trim()));
  $('etf-search-prev').addEventListener('click',()=>search(Math.max(0,offset-50),lastQuery));
  $('etf-search-next').addEventListener('click',()=>search(offset+50,lastQuery));
  document.querySelectorAll('[data-search-token]').forEach(button=>button.addEventListener('click',()=>{
    const input=$('etf-search-query'),start=input.selectionStart??input.value.length,end=input.selectionEnd??start;
    if(input.value.length-(end-start)+button.dataset.searchToken.length>500)return;
    input.setRangeText(button.dataset.searchToken,start,end,'end');input.focus();input.dispatchEvent(new Event('input',{bubbles:true}));
  }));
  document.querySelectorAll('[data-search-example]').forEach(button=>button.addEventListener('click',()=>{
    $('etf-search-query').value=button.dataset.searchExample;$('etf-search-query').dispatchEvent(new Event('input',{bubbles:true}));search();
  }));
  return {activate(){if(!loaded)search();},reset,
    getWeightTerm(){return lastQuery===null||lastQuery===$('etf-search-query').value.trim()?$('etf-search-weight-term').value:'';}};
};
