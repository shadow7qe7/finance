/* Each panel owns its search, price range, canvas and investor controls. */
window.createPricePanel = function (root, requestJSON) {
  'use strict';
  const $ = id => root.querySelector(`[data-role="${id}"]`);
  const fmt = n => Number(n).toLocaleString('ko-KR', {maximumFractionDigits: 2});
  const flows = window.createInvestorFlows(root, requestJSON);
  let panelVisible = true;
  function setSettingsOpen(open) {
    $('panel-settings').hidden = !open;
    $('panel-settings-toggle').setAttribute('aria-expanded', String(open));
    $('panel-settings-toggle').textContent = open ? '설정 닫기' : '개별 설정';
    if (open) root.querySelector('.indicator-settings').open = true;
  }
  function setPanelVisibility(visible) {
    if(!visible)finishDetailDrag();
    panelVisible = visible;
    $('panel-body').hidden = !visible;
    $('panel-visibility-toggle').setAttribute('aria-pressed',String(visible));
    $('panel-visibility-toggle').textContent = visible ? '차트 ON' : '차트 OFF';
    if(visible && data.length) applyPeriod();
    else if(!visible) {setSettingsOpen(false);hideTooltips();}
  }
  $('panel-visibility-toggle').addEventListener('click', () => setPanelVisibility(!panelVisible));
  // Reuse the same controls and event handlers in an explicit per-panel settings area.
  $('local-price-settings').append($('basis').parentElement, root.querySelector('.chart-modes').parentElement, root.querySelector('.controls'));
  $('local-indicator-settings').append(root.querySelector('.indicator-settings'));
  $('local-flow-settings').append($('investor-flows').querySelector(':scope > .flow-controls'), $('investor-flows').querySelector(':scope > .flow-filters'));
  $('panel-settings-toggle').addEventListener('click', () => {
    const open = !panelVisible || $('panel-settings').hidden;
    if(open) setPanelVisibility(true);
    setSettingsOpen(open);
  });
  $('panel-settings').addEventListener('keydown', event => {
    if(event.key==='Escape') {
      setSettingsOpen(false);$('panel-settings-toggle').focus();
    }
  });
  let catalog = [], matches = [], highlight = -1, selected = null;
  let catalogResult = null, pendingSecurity = null;
  let data = [], missing = new Set(), range = [0, 0], shown = [], loadId = 0, drag = null;
  let controller = null, destroyed = false, basisPreference = 'raw';
  const defaultDetailLayout={position:'bottom',bottomSize:35,rightSize:40,height:1100};
  let detailLayout={...defaultDetailLayout},detailDrag=null;
  let period = {months: 12};
  const ok = r => !r.warning && r.close > 0;
  let indicatorSettings = MarketIndicators.normalize({});
  let indicators = {ma:{}, rsi:[], breaks:[]};
  const maColors = ['#c47a19','#397bbb','#a259a5','#628c35'];
  const weeklyMaColors = ['#d04b80','#695bc3','#158994','#86603c'];
  const toggleSpecs = [['maEnabled','일간 이평선'],['weeklyMaEnabled','주간 이평선'],['volumeEnabled','거래량'],['rsiEnabled','RSI'],...MarketIndicators.extraSpecs.map(spec=>[spec.id+'Enabled',spec.name])];
  function syncIndicatorButtons() {
    for(const [key,label] of toggleSpecs) {
      const button=$('indicator-toggles').querySelector(`[data-toggle-indicator="${key}"]`);
      const on=indicatorSettings[key];button.setAttribute('aria-pressed',String(on));button.textContent=label+(on?' ON':' OFF');
    }
  }
  for(const [key] of toggleSpecs) {
    const button=document.createElement('button');button.type='button';button.dataset.toggleIndicator=key;
    button.addEventListener('click',()=>setIndicators({[key]:!indicatorSettings[key]}));
    $('indicator-toggles').append(button);
  }
  syncIndicatorButtons();
  MarketIndicators.buildExtraControls($('extra-indicators'));
  const extraPanes = MarketIndicators.extraSpecs.filter(spec=>spec.id!=='bb');
  for(const spec of extraPanes) {
    const pane=document.createElement('section');pane.className='indicator-pane';pane.dataset.role=spec.id+'-pane';pane.hidden=true;pane.setAttribute('aria-label',spec.name+' 보조지표');
    const heading=document.createElement('div');heading.className='indicator-heading';
    const title=document.createElement('b');title.dataset.role=spec.id+'-title';const value=document.createElement('span');value.dataset.role=spec.id+'-value';heading.append(title,value);
    const plot=document.createElement('div');plot.className='indicator-chart';const canvas=document.createElement('canvas');canvas.dataset.role=spec.id+'-chart';canvas.id=root.id+'-'+spec.id+'-chart';canvas.setAttribute('aria-label',spec.name+' 차트');
    const tooltip=document.createElement('div');tooltip.className='indicator-tooltip';tooltip.dataset.role=spec.id+'-tooltip';tooltip.hidden=true;plot.append(canvas,tooltip);pane.append(heading,plot);$('extra-indicator-panes').append(pane);
  }
  function calculateIndicators() {indicators = MarketIndicators.calculate(data, indicatorSettings, missing);}
  function setIndicators(settings) {
    indicatorSettings = MarketIndicators.normalize({...indicatorSettings, ...settings});
    if ('maMethod' in settings) $('ma-method').value = indicatorSettings.maMethod;
    for(const input of $('extra-indicators').querySelectorAll('[data-indicator-key]')) {
      const key=input.dataset.indicatorKey,value=indicatorSettings[key];
      if(input.type==='checkbox')input.checked=value;else if(key in settings)input.value=value;
    }
    $('ma-enabled').checked = indicatorSettings.maEnabled;
    if ('maPeriods' in settings) $('ma-periods').value = indicatorSettings.maPeriods.join(',');
    $('weekly-ma-enabled').checked = indicatorSettings.weeklyMaEnabled;
    if ('weeklyMaMethod' in settings) $('weekly-ma-method').value = indicatorSettings.weeklyMaMethod;
    if ('weeklyMaPeriods' in settings) $('weekly-ma-periods').value = indicatorSettings.weeklyMaPeriods.join(',');
    $('rsi-enabled').checked = indicatorSettings.rsiEnabled;
    if ('rsiPeriod' in settings) $('rsi-period').value = String(indicatorSettings.rsiPeriod);
    $('volume-enabled').checked = indicatorSettings.volumeEnabled;
    $('indicator-error').hidden = true;
    syncIndicatorButtons();
    calculateIndicators();
    syncIndicatorDisplay();
    if (shown.length) render();
  }
  function applyLocalIndicators() {
    try {
      setIndicators({
        ...MarketIndicators.readExtraControls($('extra-indicators')),maMethod:$('ma-method').value,
        maEnabled:$('ma-enabled').checked, maPeriods:MarketIndicators.parsePeriods($('ma-periods').value),
        weeklyMaEnabled:$('weekly-ma-enabled').checked,weeklyMaMethod:$('weekly-ma-method').value,
        weeklyMaPeriods:MarketIndicators.parsePeriods($('weekly-ma-periods').value,'주간 이평'),
        rsiEnabled:$('rsi-enabled').checked, rsiPeriod:MarketIndicators.parseRSIPeriod($('rsi-period').value),
        volumeEnabled:$('volume-enabled').checked
      });
    } catch (error) {
      $('indicator-error').textContent = error.message + ' 지표 설정은 적용되지 않았습니다.';
      $('indicator-error').hidden = false;
    }
  }
  $('apply-indicators').addEventListener('click', applyLocalIndicators);
  for (const id of ['ma-enabled','weekly-ma-enabled','rsi-enabled','volume-enabled']) $(id).addEventListener('change', applyLocalIndicators);
  $('ma-method').addEventListener('change', applyLocalIndicators);
  $('weekly-ma-method').addEventListener('change', applyLocalIndicators);
  for(const input of $('extra-indicators').querySelectorAll('input[type="checkbox"]'))input.addEventListener('change',applyLocalIndicators);
  $('extra-indicators').addEventListener('keydown',e=>{if(e.key==='Enter')applyLocalIndicators();});
  for (const id of ['ma-periods','weekly-ma-periods','rsi-period']) $(id).addEventListener('keydown', e => {if(e.key === 'Enter') applyLocalIndicators();});

  function closeSearch() {
    $('results').hidden = true;
    $('search').setAttribute('aria-expanded', 'false');
    $('search').removeAttribute('aria-activedescendant');
  }
  function syncDetailLayout() {
    const right=detailLayout.position==='right',size=detailLayout[right?'rightSize':'bottomSize'];
    const display=$('panel-display'),divider=$('detail-divider');
    display.dataset.detailPosition=detailLayout.position;
    display.style.setProperty('--detail-size',size+'fr');display.style.setProperty('--price-size',(100-size)+'fr');
    display.style.setProperty('--display-height',detailLayout.height+'px');
    $('detail-position').value=detailLayout.position;$('detail-size').value=size;
    $('detail-size-label').value=size+'%';$('detail-size').setAttribute('aria-valuetext',(right?'표 너비 ':'표 높이 ')+size+'%');
    $('display-height').value=detailLayout.height;$('display-height-label').value=detailLayout.height+'px';
    divider.setAttribute('aria-orientation',right?'vertical':'horizontal');divider.setAttribute('aria-valuenow',String(size));
    divider.setAttribute('aria-valuetext',(right?'표 너비 ':'표 높이 ')+size+'%');
    divider.title=right?'좌우 드래그 또는 ← → 키로 표 너비 조절':'위아래 드래그 또는 ↑ ↓ 키로 표 높이 조절';
    draw();
  }
  function setDetailSize(value) {
    detailLayout[detailLayout.position==='right'?'rightSize':'bottomSize']=Math.max(20,Math.min(70,Math.round(value)));
    syncDetailLayout();
  }
  function finishDetailDrag() {
    const pointerId=detailDrag?.pointerId;detailDrag=null;$('detail-divider').classList.remove('resizing');
    if(pointerId!==undefined&&$('detail-divider').hasPointerCapture?.(pointerId))$('detail-divider').releasePointerCapture(pointerId);
  }
  $('detail-position').addEventListener('change',()=>{finishDetailDrag();detailLayout.position=$('detail-position').value;syncDetailLayout();});
  $('detail-size').addEventListener('input',()=>setDetailSize(Number($('detail-size').value)));
  $('display-height').addEventListener('input',()=>{finishDetailDrag();detailLayout.height=Number($('display-height').value);syncDetailLayout();});
  $('detail-layout-reset').addEventListener('click',()=>{finishDetailDrag();detailLayout={...defaultDetailLayout};syncDetailLayout();});
  $('detail-divider').addEventListener('pointerdown',event=>{
    if(event.button!==0||detailDrag)return;
    const right=detailLayout.position==='right',rect=$('panel-display').getBoundingClientRect();
    const extent=(right?rect.width:rect.height)-12;
    if(extent<=0)return;
    detailDrag={pointerId:event.pointerId,right,start:right?event.clientX:event.clientY,extent,size:detailLayout[right?'rightSize':'bottomSize']};
    $('detail-divider').setPointerCapture(event.pointerId);$('detail-divider').classList.add('resizing');$('detail-divider').focus();event.preventDefault();
  });
  $('detail-divider').addEventListener('pointermove',event=>{
    if(!detailDrag||event.pointerId!==detailDrag.pointerId)return;
    setDetailSize(detailDrag.size-((detailDrag.right?event.clientX:event.clientY)-detailDrag.start)/detailDrag.extent*100);
  });
  for(const type of ['pointerup','pointercancel','lostpointercapture'])$('detail-divider').addEventListener(type,event=>{
    if(detailDrag&&event.pointerId===detailDrag.pointerId){finishDetailDrag();$('detail-divider').dispatchEvent(new Event('change',{bubbles:true}));}
  });
  $('detail-divider').addEventListener('keydown',event=>{
    const right=detailLayout.position==='right',increase=right?'ArrowLeft':'ArrowUp',decrease=right?'ArrowRight':'ArrowDown';
    if(![increase,decrease,'Home','End'].includes(event.key))return;
    event.preventDefault();finishDetailDrag();
    const value=Number($('detail-size').value);
    setDetailSize(event.key==='Home'?20:event.key==='End'?70:value+(event.key===increase?2:-2));
  });
  function search() {
    const key = value => String(value??'').normalize('NFKC').toLowerCase().replace(/\s+/g,'');
    const q = key($('search').value);
    matches = catalog.filter(x => !q || key(x.name).includes(q) || key(x.ticker).includes(q))
      .sort((a,b) => Number(key(b.name).startsWith(q)) - Number(key(a.name).startsWith(q))).slice(0,40);
    highlight = -1;
    $('results').replaceChildren();
    for (const [i, x] of matches.entries()) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'option'; b.id = root.id + '-option-' + i; b.role = 'option';
      const label = document.createElement('span'), meta = document.createElement('small');
      label.textContent = x.name;
      meta.textContent = `${x.ticker} · ${x.market}${x.active ? '' : ' · 이전 목록'}`;
      b.append(label, meta); b.addEventListener('click', () => choose(x)); $('results').append(b);
    }
    if (!matches.length) {
      const p = document.createElement('p'); p.textContent = '일치하는 종목이 없습니다.';
      p.style.padding = '0 14px'; $('results').append(p);
    }
    $('results').hidden = false; $('search').setAttribute('aria-expanded', 'true');
  }
  $('search').addEventListener('input', search);
  $('search').addEventListener('focus', search);
  $('search').addEventListener('keydown', e => {
    if (e.key === 'Escape') closeSearch();
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault(); if ($('results').hidden) search();
      highlight = Math.max(0, Math.min(matches.length - 1, highlight + (e.key === 'ArrowDown' ? 1 : -1)));
      [...$('results').children].forEach((b,i) => {b.classList.toggle('active', i === highlight); b.setAttribute('aria-selected', String(i === highlight));});
      if (matches[highlight]) {
        const option = $('results').children[highlight];
        $('search').setAttribute('aria-activedescendant', option.id); option.scrollIntoView({block: 'nearest'});
      }
    }
    if (e.key === 'Enter' && !$('results').hidden && matches[highlight]) {e.preventDefault(); choose(matches[highlight]);}
  });
  const outsideClick = e => {if (!root.querySelector('.search').contains(e.target)) closeSearch();};
  document.addEventListener('click', outsideClick);

  function choose(x) {
    selected = x; $('search').value = x.name + ' · ' + x.ticker; closeSearch();
    $('panel-display').classList.add('has-security');$('detail-divider').hidden=false;
    root.querySelector('[data-panel-title]').textContent = x.name + ' · ' + x.ticker;
    $('basis').replaceChildren();
    const options = x.market === 'ETF' ? [['etf_provider', 'ETF 제공 가격']] : [['raw', '원주가'], ['adjusted', '수정주가']];
    for (const [value, text] of options) $('basis').add(new Option(text, value));
    $('basis').value = x.market === 'ETF' ? 'etf_provider' : basisPreference;
    flows.setSecurity(x); load();
  }

  async function load() {
    if (!selected || destroyed) return;
    const id = ++loadId;
    controller?.abort(); controller = new AbortController();
    data = []; shown = []; drag = null; chartGeometry = null;
    indicators = {ma:{},rsi:[],breaks:[]}; hideTooltips();
    $('tooltip').hidden = true; $('price-retry').hidden = true;
    $('status').textContent = '가격 데이터를 불러오는 중…';
    $('content').hidden = true; $('empty').hidden = true;
    try {
      const res = await requestJSON('/api/prices?' + new URLSearchParams({ticker: selected.ticker, market: selected.market, basis: $('basis').value}), {signal: controller.signal});
      if (id !== loadId || destroyed) return;
      if (!res.items.length) throw Error('저장된 가격이 없습니다.');
      data = res.items; missing = new Set(res.missing_sessions || []);
      calculateIndicators();
      $('name').textContent = selected.name;
      $('subtitle').textContent = `${selected.ticker} · ${selected.market} · ${$('basis').selectedOptions[0].text}`;
      $('asof').textContent = '수집 기준 ' + res.as_of;
      $('earliest').textContent = data[0].date; $('latest').textContent = data.at(-1).date;
      for (const key of ['from', 'to']) {$(key).min = data[0].date; $(key).max = data.at(-1).date;}
      applyPeriod();
    } catch (error) {
      if (id === loadId && !destroyed && error.name !== 'AbortError') {
        $('status').textContent = error.message; $('price-retry').hidden = false;
      }
    }
  }

  // Keep the chosen period when changing basis or receiving an in-flight response.
  function applyPeriod() {
    if (!data.length) return;
    let low = 0, high = data.length - 1;
    if ('months' in period) {
      if (period.months) {
        const d = new Date(data.at(-1).date + 'T00:00:00Z');
        d.setUTCMonth(d.getUTCMonth() - period.months);
        low = Math.max(0, data.findIndex(r => r.date >= d.toISOString().slice(0,10)));
      }
    } else {
      low = data.findIndex(r => r.date >= period.start);
      high = data.findLastIndex(r => r.date <= period.end);
    }
    // Leave controls available even when this stock has no observations in the requested interval.
    $('content').hidden = false;
    if (low < 0 || high < low) {
      shown = []; chartGeometry = null;
      range = [0, data.length - 1];
      $('from').value = period.start || ''; $('to').value = period.end || '';
      $('status').textContent = '선택한 기간에 저장된 가격이 없습니다. 기간을 변경하세요.';
      for (const key of ['last', 'high', 'low', 'change']) $(key).textContent = '—';
      $('rows').replaceChildren(); $('tooltip').hidden = true; $('notice').textContent = '';
      syncIndicatorDisplay();
      if (panelVisible && !root.closest('[hidden]')) {
        surface('chart'); drawOverview();
        surface('volume-chart'); surface('rsi-chart');
        for(const spec of extraPanes)surface(spec.id+'-chart');
      }
      hideTooltips(); return;
    }
    range = [low, high]; $('status').textContent = ''; render();
  }
  function setDates() {
    const a = $('from').value, b = $('to').value;
    if (!a || !b || a > b) {$('status').textContent = '시작일과 종료일을 올바르게 입력하세요.'; return;}
    period = {start: a, end: b}; applyPeriod();
  }
  $('basis').addEventListener('change', () => {
    if ($('basis').value !== 'etf_provider') basisPreference = $('basis').value;
    load();
  });
  $('price-retry').addEventListener('click', load);
  $('apply').addEventListener('click', setDates);
  for (const id of ['from', 'to']) $(id).addEventListener('keydown', e => {if (e.key === 'Enter') setDates();});
  root.querySelectorAll('[data-months]').forEach(b => b.addEventListener('click', () => {period = {months: Number(b.dataset.months)}; applyPeriod();}));
  function setMode(value) {
    chartMode = value;
    root.querySelectorAll('[data-chart-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.chartMode === chartMode)));
    $('chart').setAttribute('aria-label', chartMode === 'candle' ? '선택 기간 일봉 캔들 차트' : '선택 기간 종가 차트');
    if (shown.length && !$('content').hidden) render();
  }

  const indicatorNumber = value => Number.isFinite(value) ? fmt(value) : '—';
  function syncIndicatorDisplay(index = shown.length ? range[1] : -1) {
    $('volume-pane').hidden = !indicatorSettings.volumeEnabled;
    $('rsi-pane').hidden = !indicatorSettings.rsiEnabled;
    $('ma-legend').hidden = !indicatorSettings.maEnabled && !indicatorSettings.weeklyMaEnabled && !indicatorSettings.bbEnabled;
    $('ma-legend').replaceChildren();
    if (indicatorSettings.maEnabled) indicatorSettings.maPeriods.forEach((n,k) => {
      const span = document.createElement('span'); span.style.color = maColors[k];
      span.textContent = `일간 ${indicatorSettings.maMethod.toUpperCase()} ${n}일 · ${indicatorNumber(indicators.ma[n]?.[index])}`;
      $('ma-legend').append(span);
    });
    if (indicatorSettings.weeklyMaEnabled) indicatorSettings.weeklyMaPeriods.forEach((n,k) => {
      const span=document.createElement('span');span.style.color=weeklyMaColors[k];
      span.textContent=`주간 ${indicatorSettings.weeklyMaMethod.toUpperCase()} ${n}주 · ${indicatorNumber(indicators.weeklyMa?.[n]?.[index])} · 점선`;
      $('ma-legend').append(span);
    });
    if(indicatorSettings.bbEnabled) {
      const span=document.createElement('span');span.style.color='#709a9d';
      span.textContent=`BB (${indicatorSettings.bbPeriod}, ${indicatorSettings.bbStd}σ) · 상 ${indicatorNumber(indicators.bbUpper?.[index])} / 중 ${indicatorNumber(indicators.bbMid?.[index])} / 하 ${indicatorNumber(indicators.bbLower?.[index])}`;
      $('ma-legend').append(span);
    }
    const date = index >= 0 ? data[index]?.date : '';
    $('rsi-title').textContent = `RSI (${indicatorSettings.rsiPeriod}) · 기준선 30 / 70`;
    $('rsi-value').textContent = `${date || ''} · ${indicatorNumber(indicators.rsi[index])}`;
    $('volume-value').textContent = `${date || ''} · ${indicatorNumber(data[index]?.volume)} 주`;
    for(const spec of extraPanes) {
      $(spec.id+'-pane').hidden=!indicatorSettings[spec.id+'Enabled'];
      $(spec.id+'-title').textContent=extraTitle(spec);
      $(spec.id+'-value').replaceChildren();
      for(const line of extraLines(spec.id)) {
        const span=document.createElement('span');span.style.color=line.color;
        span.textContent=`${line.label} ${indicatorNumber(indicators[line.key]?.[index])} `;
        $(spec.id+'-value').append(span);
      }
    }
  }
  function hideTooltips() {for (const id of ['tooltip','volume-tooltip','rsi-tooltip',...extraPanes.map(s=>s.id+'-tooltip')]) $(id).hidden = true;}
  function extraTitle(spec) {
    const values=spec.fields.map(([key])=>indicatorSettings[key]);
    return spec.name+(values.length?' ('+values.join(', ')+')':' · 누적 주');
  }
  function extraLines(id) {
    return {
      macd:[{key:'macd',label:'MACD',color:'#397bbb'},{key:'macdSignal',label:'Signal',color:'#c47a19'},{key:'macdHist',label:'Hist',color:'#78847f'}],
      stoch:[{key:'stochK',label:'%K',color:'#397bbb'},{key:'stochD',label:'%D',color:'#c47a19'}],
      atr:[{key:'atr',label:'ATR',color:'#a259a5'}],obv:[{key:'obv',label:'OBV',color:'#628c35'}]
    }[id];
  }
  function indicatorLine(ctx, series, x, y) {
    ctx.beginPath(); let connected = false;
    shown.forEach((row,i) => {
      const index = range[0]+i, value = series[index];
      if (!Number.isFinite(value)) {connected = false; return;}
      if (!connected || indicators.breaks[index]) ctx.moveTo(x(i),y(value));
      else ctx.lineTo(x(i),y(value));
      connected = true;
    });
    ctx.stroke();
    if (shown.length === 1 && Number.isFinite(series[range[0]])) {
      ctx.beginPath();ctx.arc(x(0),y(series[range[0]]),3,0,Math.PI*2);ctx.fillStyle=ctx.strokeStyle;ctx.fill();
    }
  }
  function drawAuxiliary() {
    if (indicatorSettings.volumeEnabled) {
      const {ctx,w,h} = surface('volume-chart'), left=70, right=18, top=12, bottom=24;
      const max = Math.max(1,...shown.map(r=>Number.isFinite(r.volume)&&r.volume>=0?r.volume:0));
      const x = i=>left+i/Math.max(1,shown.length-1)*(w-left-right), y = v=>top+(1-v/max)*(h-top-bottom);
      ctx.font='10px system-ui';ctx.fillStyle='#819389';ctx.textAlign='right';
      ctx.fillText(fmt(max),left-10,top+5);ctx.fillText('0',left-10,h-bottom);
      ctx.strokeStyle='#e3ebe5';ctx.beginPath();ctx.moveTo(left,h-bottom);ctx.lineTo(w-right,h-bottom);ctx.stroke();
      const width=Math.max(.35,Math.min(12,(w-left-right)/Math.max(1,shown.length-1)*.65));
      shown.forEach((r,i)=>{
        if (!Number.isFinite(r.volume)||r.volume<0) return;
        ctx.fillStyle=!candleOK(r)?'#9aa9a0':r.close>r.open?'#d4535088':r.close<r.open?'#397ccc88':'#78847f88';
        if (r.volume>0) ctx.fillRect(x(i)-width/2,y(r.volume),width,h-bottom-y(r.volume));
      });
    }
    if (indicatorSettings.rsiEnabled) {
      const {ctx,w,h} = surface('rsi-chart'), left=70, right=18, top=12, bottom=24;
      const x=i=>left+i/Math.max(1,shown.length-1)*(w-left-right),y=v=>top+(100-v)/100*(h-top-bottom);
      ctx.fillStyle='#8661a70a';ctx.fillRect(left,y(70),w-left-right,y(30)-y(70));
      ctx.font='10px system-ui';ctx.textAlign='right';
      for (const value of [0,30,70,100]) {
        ctx.fillStyle='#819389';ctx.fillText(String(value),left-10,y(value)+3);
        ctx.strokeStyle='#dbe3dd';ctx.setLineDash(value===30||value===70?[4,4]:[]);
        ctx.beginPath();ctx.moveTo(left,y(value));ctx.lineTo(w-right,y(value));ctx.stroke();
      }
      ctx.setLineDash([]);ctx.strokeStyle='#8661a7';ctx.lineWidth=1.6;
      indicatorLine(ctx,indicators.rsi,x,y);
      if (!indicators.rsi.slice(range[0],range[1]+1).some(Number.isFinite)) {
        ctx.fillStyle='#819389';ctx.textAlign='center';ctx.fillText('RSI 계산에 필요한 연속 이력이 부족합니다.',w/2,h/2);
      }
    }
    for(const spec of extraPanes)if(indicatorSettings[spec.id+'Enabled'])drawExtraPane(spec);
  }
  function drawExtraPane(spec) {
    const {ctx,w,h}=surface(spec.id+'-chart'),left=70,right=18,top=12,bottom=24;
    const lines=extraLines(spec.id),values=lines.flatMap(line=>indicators[line.key].slice(range[0],range[1]+1).filter(Number.isFinite));
    let low=values.reduce((a,b)=>Math.min(a,b),Infinity),high=values.reduce((a,b)=>Math.max(a,b),-Infinity);
    if(!values.length){low=0;high=1;}
    if(spec.id==='stoch'){low=0;high=100;}
    else {if(spec.id==='macd'||spec.id==='atr'){low=Math.min(0,low);high=Math.max(0,high);}const pad=(high-low)*.1||Math.abs(high)*.05||1;low-=pad;high+=pad;}
    const x=i=>left+i/Math.max(1,shown.length-1)*(w-left-right),y=v=>top+(high-v)/(high-low)*(h-top-bottom);
    ctx.font='10px system-ui';ctx.textAlign='right';
    const levels=spec.id==='stoch'?[0,20,80,100]:[low,(low+high)/2,high];
    for(const v of levels){ctx.fillStyle='#819389';ctx.fillText(fmt(v),left-10,y(v)+3);ctx.strokeStyle='#e3ebe5';ctx.beginPath();ctx.moveTo(left,y(v));ctx.lineTo(w-right,y(v));ctx.stroke();}
    if(spec.id==='macd') {
      ctx.strokeStyle='#b6c7bc';ctx.beginPath();ctx.moveTo(left,y(0));ctx.lineTo(w-right,y(0));ctx.stroke();
      const width=Math.max(.35,Math.min(12,(w-left-right)/Math.max(1,shown.length-1)*.65));
      shown.forEach((row,i)=>{const value=indicators.macdHist[range[0]+i];if(!Number.isFinite(value))return;ctx.fillStyle=value>=0?'#d4535088':'#397ccc88';ctx.fillRect(x(i)-width/2,Math.min(y(0),y(value)),width,Math.abs(y(value)-y(0)));});
    }
    for(const line of lines)if(line.key!=='macdHist'){ctx.strokeStyle=line.color;ctx.lineWidth=1.5;indicatorLine(ctx,indicators[line.key],x,y);}
    if(!values.length){ctx.fillStyle='#819389';ctx.textAlign='center';ctx.fillText('계산에 필요한 연속 이력이 부족합니다.',w/2,h/2);}
  }

function surface(id){const c=$(id),r=c.getBoundingClientRect(),d=devicePixelRatio||1;c.width=Math.round(r.width*d);c.height=Math.round(r.height*d);const ctx=c.getContext('2d');ctx.scale(d,d);return {ctx,w:r.width,h:r.height}}
function line(ctx,arr,x,y){ctx.beginPath();let previous=null;for(let i=0;i<arr.length;i++){let r=arr[i];if(!ok(r)){previous=null;continue}if(!previous||r.segment!==previous.segment||Date.parse(r.date)-Date.parse(previous.date)>7*86400000)ctx.moveTo(x(i),y(r.close));else ctx.lineTo(x(i),y(r.close));previous=r}ctx.stroke()}
let chartGeometry=null,chartMode='line';
const candleOK=r=>ok(r)&&[r.open,r.high,r.low,r.close].every(v=>Number.isFinite(v)&&v>0);
root.querySelectorAll('[data-chart-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.chartMode)));
function candles(ctx,arr,x,y,plotWidth){
  const step=plotWidth/Math.max(1,arr.length-1),width=Math.max(.35,Math.min(12,step*.65));
  ctx.lineWidth=Math.min(1,width);
  arr.forEach((r,i)=>{
    if(!candleOK(r))return;
    const xx=x(i),open=y(r.open),close=y(r.close),color=r.close>r.open?'#d45350':r.close<r.open?'#397ccc':'#78847f';
    ctx.strokeStyle=color;ctx.fillStyle=color;
    ctx.beginPath();ctx.moveTo(xx,y(r.high));ctx.lineTo(xx,y(r.low));ctx.stroke();
    ctx.fillRect(xx-width/2,Math.min(open,close),width,Math.max(1,Math.abs(open-close)));
  });
}
function draw() {
  if (!shown.length || $('content').hidden || !panelVisible || root.closest('[hidden]') || destroyed) return;
  const {ctx,w,h} = surface('chart'), left=70, right=18, top=20, bottom=34;
  const values = chartMode==='candle' ? shown.filter(candleOK).flatMap(r=>[r.low,r.high,r.open,r.close]) : shown.filter(ok).map(r=>r.close);
  if (indicatorSettings.maEnabled) for (const n of indicatorSettings.maPeriods) {
    values.push(...indicators.ma[n].slice(range[0],range[1]+1).filter(Number.isFinite));
  }
  if (indicatorSettings.weeklyMaEnabled) for (const n of indicatorSettings.weeklyMaPeriods) {
    values.push(...indicators.weeklyMa[n].slice(range[0],range[1]+1).filter(Number.isFinite));
  }
  if(indicatorSettings.bbEnabled)for(const key of ['bbUpper','bbLower'])values.push(...indicators[key].slice(range[0],range[1]+1).filter(Number.isFinite));
  let min=values.length?values.reduce((a,b)=>Math.min(a,b),Infinity):0, max=values.length?values.reduce((a,b)=>Math.max(a,b),-Infinity):1;
  const pad=(max-min)*.12||max*.05||1;min-=pad;max+=pad;
  const x=i=>left+i/Math.max(1,shown.length-1)*(w-left-right), y=v=>top+(max-v)/(max-min)*(h-top-bottom);
  chartGeometry={x,y,left,right,w,h};ctx.font='11px system-ui';
  for(let i=0;i<5;i++) {
    const yy=top+i*(h-top-bottom)/4;ctx.strokeStyle='#eaf0ec';ctx.beginPath();ctx.moveTo(left,yy);ctx.lineTo(w-right,yy);ctx.stroke();
    ctx.fillStyle='#819389';ctx.textAlign='right';ctx.fillText(fmt(max-(max-min)*i/4),left-10,yy+4);
  }
  ctx.textAlign='center';
  for(let i=0;i<=4;i++) {const index=Math.round(i*(shown.length-1)/4);ctx.fillText(shown[index]?.date||'',x(index),h-9);}
  if(chartMode==='candle') candles(ctx,shown,x,y,w-left-right);
  else {ctx.strokeStyle='#197f69';ctx.lineWidth=2;line(ctx,shown,x,y);}
  if(chartMode==='line'&&shown.length===1&&ok(shown[0])) {
    ctx.beginPath();ctx.arc(x(0),y(shown[0].close),4,0,Math.PI*2);ctx.fillStyle='#197f69';ctx.fill();
  }
  if(indicatorSettings.maEnabled) indicatorSettings.maPeriods.forEach((n,k)=>{
    ctx.strokeStyle=maColors[k];ctx.lineWidth=1.3;indicatorLine(ctx,indicators.ma[n],x,y);
  });
  if(indicatorSettings.weeklyMaEnabled) indicatorSettings.weeklyMaPeriods.forEach((n,k)=>{
    ctx.strokeStyle=weeklyMaColors[k];ctx.lineWidth=1.6;ctx.setLineDash([6,4]);
    indicatorLine(ctx,indicators.weeklyMa[n],x,y);
  });
  ctx.setLineDash([]);
  if(indicatorSettings.bbEnabled)for(const key of ['bbUpper','bbMid','bbLower']){
    ctx.strokeStyle=key==='bbMid'?'#90aaaa':'#709a9d';ctx.lineWidth=1;ctx.setLineDash(key==='bbMid'?[3,3]:[]);indicatorLine(ctx,indicators[key],x,y);
  }
  ctx.setLineDash([]);
  if(!values.length) {ctx.textAlign='center';ctx.fillText('이 기간에는 차트에 표시할 유효한 가격이 없습니다.',w/2,h/2);}
  drawOverview();drawAuxiliary();
}

function drawOverview(){const {ctx,w,h}=surface('overview');const vals=data.filter(ok).map(r=>r.close),lo=Math.min(...vals),hi=Math.max(...vals),x=i=>8+i/Math.max(1,data.length-1)*(w-16),y=v=>8+(hi-v)/(hi-lo||1)*(h-16);ctx.fillStyle='#f3f7f4';ctx.fillRect(0,0,w,h);ctx.strokeStyle='#abc6b8';ctx.lineWidth=1;line(ctx,data,x,y);const a=x(range[0]),b=x(range[1]);ctx.fillStyle='#1c806918';ctx.fillRect(a,0,Math.max(2,b-a),h);ctx.strokeStyle='#278572';ctx.strokeRect(a+.5,1,Math.max(2,b-a),h-2);for(const xx of [a,b]){ctx.fillStyle='#23806b';ctx.fillRect(xx-4,h/2-13,8,26);ctx.strokeStyle='white';ctx.beginPath();ctx.moveTo(xx,h/2-5);ctx.lineTo(xx,h/2+5);ctx.stroke()}}
function render(){if(!data.length)return;shown=data.slice(range[0],range[1]+1);$('from').value=shown[0].date;$('to').value=shown.at(-1).date;const valid=shown.filter(ok),first=shown[0],last=shown.at(-1);$('last').textContent=ok(last)?fmt(last.close)+' 원':'확인 필요';$('high').textContent=valid.length?fmt(Math.max(...valid.map(r=>r.close)))+' 원':'—';$('low').textContent=valid.length?fmt(Math.min(...valid.map(r=>r.close)))+' 원':'—';const continuous=shown.every(ok)&&new Set(shown.map(r=>r.segment)).size===1&&![...missing].some(d=>d>=first.date&&d<=last.date);$('change').textContent=continuous?((last.close/first.close-1)*100).toFixed(2)+'%':'계산 보류';$('change').style.color=continuous&&last.close>=first.close?'#bd5f49':'#2873a1';const warnings=shown.filter(r=>r.warning).length;$('notice').textContent=`${shown.length.toLocaleString()}개 일봉 · 종가 기준 차트. 불완전 가격 ${warnings}건은 선을 끊고, 상장 구간 경계도 연결하지 않습니다. 원주가의 분할·병합 및 수정주가의 조정 영향을 구분해서 확인하세요.`;if($('daily').open)fillTable();hideTooltips();syncIndicatorDisplay();draw()}
function fillTable(){$('rows').replaceChildren();for(const r of [...shown].reverse()){const tr=document.createElement('tr');for(const v of [r.date,...['open','high','low','close','volume'].map(k=>fmt(r[k]))]){const td=document.createElement('td');td.textContent=v;tr.append(td)}if(r.warning){tr.style.color='#b77732';tr.title='불완전 OHLC · 원본 값 표시'}$('rows').append(tr)}}
$('daily').addEventListener('toggle',()=>{if($('daily').open)fillTable()});
for (const [canvasId,tipId] of [['chart','tooltip'],['volume-chart','volume-tooltip'],['rsi-chart','rsi-tooltip'],...extraPanes.map(spec=>[spec.id+'-chart',spec.id+'-tooltip'])]) {
  $(canvasId).addEventListener('pointermove', e => {
    if (!chartGeometry || !shown.length) return;
    const rect=$(canvasId).getBoundingClientRect(), g=chartGeometry;
    const i=Math.max(0,Math.min(shown.length-1,Math.round((e.clientX-rect.left-g.left)/(rect.width-g.left-g.right)*(shown.length-1))));
    const index=range[0]+i,v=shown[i],tip=$(tipId);
    const lines=[v.date];
    if(canvasId==='chart') {
      lines.push(`종가 ${fmt(v.close)}원`,`시가 ${fmt(v.open)} · 고가 ${fmt(v.high)} · 저가 ${fmt(v.low)}`,`거래량 ${indicatorNumber(v.volume)} 주${v.warning?' · 불완전 가격':''}`);
      if(indicatorSettings.maEnabled)for(const n of indicatorSettings.maPeriods)lines.push(`일간 ${indicatorSettings.maMethod.toUpperCase()} ${n}일 · ${indicatorNumber(indicators.ma[n][index])}`);
      if(indicatorSettings.weeklyMaEnabled)for(const n of indicatorSettings.weeklyMaPeriods)lines.push(`주간 ${indicatorSettings.weeklyMaMethod.toUpperCase()} ${n}주 · ${indicatorNumber(indicators.weeklyMa[n][index])} · 해당 일자 기준`);
      if(indicatorSettings.bbEnabled)lines.push(`BB 상 ${indicatorNumber(indicators.bbUpper[index])} · 중 ${indicatorNumber(indicators.bbMid[index])} · 하 ${indicatorNumber(indicators.bbLower[index])}`);
      if(indicatorSettings.rsiEnabled)lines.push(`RSI ${indicatorSettings.rsiPeriod} · ${indicatorNumber(indicators.rsi[index])}`);
    } else if(canvasId==='volume-chart')lines.push(`거래량 ${indicatorNumber(v.volume)} 주`);
    else if(canvasId==='rsi-chart')lines.push(`RSI ${indicatorSettings.rsiPeriod} · ${indicatorNumber(indicators.rsi[index])}`);
    else for(const line of extraLines(canvasId.replace('-chart','')))lines.push(`${line.label} · ${indicatorNumber(indicators[line.key][index])}`);
    hideTooltips();tip.replaceChildren();
    for(const text of lines) {const node=document.createElement('div');node.textContent=text;tip.append(node);}
    tip.hidden=false;tip.style.left=Math.max(0,Math.min(rect.width-tip.offsetWidth-4,e.clientX-rect.left+14))+'px';tip.style.top='8px';
    syncIndicatorDisplay(index);
  });
  $(canvasId).addEventListener('pointerleave',()=>{hideTooltips();syncIndicatorDisplay();});
}

function navIndex(e){const r=$('overview').getBoundingClientRect();return Math.max(0,Math.min(data.length-1,Math.round((e.clientX-r.left-8)/(r.width-16)*(data.length-1))))}
$('navigator').addEventListener('pointerdown',e=>{if(!data.length)return;const i=navIndex(e),r=$('overview').getBoundingClientRect(),t=14/(r.width-16)*data.length;let mode=Math.abs(i-range[0])<=t?'left':Math.abs(i-range[1])<=t?'right':i>range[0]&&i<range[1]?'move':Math.abs(i-range[0])<Math.abs(i-range[1])?'left':'right';drag={mode,index:i,start:[...range]};$('navigator').setPointerCapture(e.pointerId);e.preventDefault()});$('navigator').addEventListener('pointermove',e=>{if(!drag)return;let i=navIndex(e);if(drag.mode==='left')range[0]=Math.min(i,range[1]);else if(drag.mode==='right')range[1]=Math.max(i,range[0]);else{const width=drag.start[1]-drag.start[0],a=Math.max(0,Math.min(data.length-1-width,drag.start[0]+i-drag.index));range=[a,a+width]}period={start:data[range[0]].date,end:data[range[1]].date};render()});for(const ev of ['pointerup','pointercancel','lostpointercapture'])$('navigator').addEventListener(ev,()=>drag=null);const resizeObserver = new ResizeObserver(draw); resizeObserver.observe($('chart'));

  return {
    root,
    redraw() {if(data.length)applyPeriod();},
    openSecurity(value) {setPanelVisibility(true);if(selected?.ticker!==value.ticker||selected?.market!==value.market)choose(value);},
    getState() {
      const security=selected || pendingSecurity;
      return {security:security?{ticker:security.ticker,market:security.market}:null,
        settings:{basis:basisPreference,chartMode,period:{...period},indicators:{...indicatorSettings},detailLayout:{...detailLayout},...flows.getSettings()},
        visible:panelVisible,settingsOpen:!$('panel-settings').hidden,dailyOpen:$('daily').open};
    },
    restoreState(state) {
      this.applySettings(state.settings);
      setPanelVisibility(state.visible);setSettingsOpen(state.visible && state.settingsOpen);
      $('daily').open=state.dailyOpen;
      pendingSecurity=state.security;
      if(catalogResult)this.setCatalog(catalogResult);
    },
    setCatalog(result) {
      catalog = result.items;
      catalogResult = result;
      $('search').disabled = false;
      $('catalog').textContent = `저장된 ${catalog.length.toLocaleString()}종목 · 최신 목록 ${result.as_of} · ↑↓ / Enter로 선택`;
      if(pendingSecurity) {
        const identity=pendingSecurity;pendingSecurity=null;
        const security=catalog.find(item=>item.ticker===identity.ticker && item.market===identity.market);
        if(security)choose(security);
        else {
          selected={...identity,name:identity.ticker};
          root.querySelector('[data-panel-title]').textContent=identity.ticker+' · '+identity.market;
          $('search').value=identity.ticker;
          $('status').textContent='저장된 설정의 종목이 현재 목록에 없습니다. 다른 종목을 선택하세요.';
        }
      }
    },
    catalogError(message) {$('catalog').textContent = message;},
    validateSettings(settings) {
      if(settings.indicators)MarketIndicators.normalize({...indicatorSettings,...settings.indicators});
      if(settings.detailLayout&&!['bottom','right'].includes(settings.detailLayout.position))throw Error('매매현황·구성종목 위치가 올바르지 않습니다.');
    },
    applySettings(settings) {
      if(settings.detailLayout){finishDetailDrag();detailLayout={...detailLayout,...settings.detailLayout};syncDetailLayout();}
      if (settings.period) period = {...settings.period};
      if (settings.chartMode) setMode(settings.chartMode);
      flows.applySettings(settings);
      if (settings.indicators) setIndicators(settings.indicators);
      let reload = false;
      if (settings.basis) {
        basisPreference = settings.basis;
        if (selected?.market !== 'ETF' && $('basis').value !== settings.basis) {
          $('basis').value = settings.basis; reload = !!selected;
        }
      }
      if (reload) load();
      else if (settings.period) applyPeriod();
    },
    destroy() {
      finishDetailDrag();
      destroyed = true; loadId++; controller?.abort(); flows.destroy();
      resizeObserver.disconnect(); document.removeEventListener('click', outsideClick);
      data = []; shown = []; catalog = []; matches = []; drag = null;
    }
  };
};
