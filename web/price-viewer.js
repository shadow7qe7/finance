/* Dashboard: shared catalog and explicit, partial bulk updates. */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  MarketIndicators.buildExtraControls($('global-extra-indicators'), true);
  const panels = new Map(), limit = 10;
  let nextId = 0, catalog = null, catalogError = '';
  let etfSearch = null, backtest = null, portfolio = null, activeTab = 'charts';
  function activateTab(name) {
    activeTab=name;
    for(const tab of ['charts','etf-search','backtest','investor-portfolio']) {
      const on=tab===name;$('view-'+tab).hidden=!on;
      $('tab-'+tab).setAttribute('aria-selected',String(on));$('tab-'+tab).tabIndex=on?0:-1;
    }
    if(name==='charts')for(const panel of panels.values())panel.redraw();
    else if(name==='etf-search')etfSearch?.activate();
    else if(name==='backtest')backtest?.activate();
    else portfolio?.activate();
  }
  $('tab-charts').addEventListener('click',()=>activateTab('charts'));
  $('tab-etf-search').addEventListener('click',()=>activateTab('etf-search'));
  $('tab-backtest').addEventListener('click',()=>activateTab('backtest'));
  $('tab-investor-portfolio').addEventListener('click',()=>activateTab('investor-portfolio'));
  for(const id of ['tab-charts','tab-etf-search','tab-backtest','tab-investor-portfolio'])$(id).addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();const tabs=['tab-charts','tab-etf-search','tab-backtest','tab-investor-portfolio'];const target=event.key==='Home'?tabs[0]:event.key==='End'?tabs.at(-1):tabs[(tabs.indexOf(id)+(event.key==='ArrowRight'?1:tabs.length-1))%tabs.length];
    $(target).click();$(target).focus();
  });
  const waiting = [];
  let activeRequests = 0;
  const historyPlan = 'application/vnd.orca.history-plan+json';
  function runHistory(plan, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      const worker = new Worker('/history-worker.js');
      function finish(callback, value) {
        signal?.removeEventListener('abort', abort);
        worker.terminate();
        callback(value);
      }
      const abort = () => finish(reject, new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', abort, {once: true});
      worker.onerror = () => finish(reject, Error('분석 도구를 불러오지 못했습니다. 페이지를 새로고침하세요.'));
      worker.onmessage = ({data}) => data.error ? finish(reject, Error(data.error)) : finish(resolve, data.result);
      worker.postMessage(plan);
    });
  }
  // A ten-panel update can need twenty responses. Bound disk reads and connections.
  function drainRequests() {
    while (activeRequests < 4 && waiting.length) {
      const job = waiting.shift();
      job.signal?.removeEventListener('abort', job.cancel);
      if (job.signal?.aborted) {job.reject(new DOMException('Aborted', 'AbortError')); continue;}
      activeRequests++;
      (async () => {
        try {
          const response = await fetch(job.url, {signal: job.signal, headers: {Accept: historyPlan + ', application/json'}});
          const result = await response.json();
          if (!response.ok) throw Error(result.error || '데이터 조회 실패');
          job.resolve(response.headers?.get?.('Content-Type')?.includes(historyPlan)
            ? await runHistory(result, job.signal) : result);
        } catch (error) {job.reject(error);}
        finally {activeRequests--; drainRequests();}
      })();
    }
  }
  function requestJSON(url, options = {}) {
    const signal = options && 'aborted' in options ? options : options?.signal;
    return new Promise((resolve, reject) => {
      const job = {url, signal, resolve, reject};
      job.cancel = () => {
        const index = waiting.indexOf(job);
        if (index >= 0) waiting.splice(index, 1);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal?.aborted) {job.cancel(); return;}
      signal?.addEventListener('abort', job.cancel, {once: true});
      waiting.push(job); drainRequests();
    });
  }
  const institutionCodes = ['1000', '2000', '3000', '3100', '4000', '5000', '6000'];
  const presets = {
    basic: ['8000', 'foreign_total', '7050'],
    mixed: ['8000', 'foreign_total', ...institutionCodes],
    institutions: institutionCodes
  };
  const status = message => {$('workspace-status').textContent = message;};
  let draggedPanel = null;
  function clearDrag() {
    for (const root of $('panels').children) root.classList.remove('dragging', 'drop-target');
    draggedPanel = null;
  }
  function announcePosition(root) {
    const index = [...$('panels').children].indexOf(root);
    status(`${root.querySelector('[data-panel-title]').textContent} 차트를 ${index + 1}번째로 옮겼습니다.`);
  }
  $('panels').addEventListener('dragover', event => {
    if (!draggedPanel) return;
    const target = event.target.closest('.price-panel');
    for (const root of $('panels').children) root.classList.remove('drop-target');
    if (!target || target === draggedPanel) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    target.classList.add('drop-target');
  });
  $('panels').addEventListener('drop', event => {
    if (!draggedPanel) return;
    const target = event.target.closest('.price-panel');
    if (target && target !== draggedPanel) {
      event.preventDefault();
      const root = draggedPanel;
      // Swap the existing nodes so all intervening panels and per-panel state stay intact.
      const marker = document.createComment('panel-swap');
      root.replaceWith(marker);
      target.replaceWith(root);
      marker.replaceWith(target);
      status(`${root.querySelector('[data-panel-title]').textContent} 차트와 ${target.querySelector('[data-panel-title]').textContent} 차트의 위치를 맞바꿨습니다.`);
    }
    clearDrag();
  });
  document.addEventListener('dragend', clearDrag);
  document.addEventListener('keydown', event => {if (event.key === 'Escape') clearDrag();});

  function updateCount() {
    $('panel-count').textContent = `${panels.size} / ${limit}`;
    $('panels').dataset.count = String(panels.size);
    $('add-panel').disabled = panels.size >= limit;
    $('apply-all').disabled = panels.size === 0;
    $('no-panels').hidden = panels.size !== 0;
  }

  function addPanel(focus = true) {
    if (panels.size >= limit) {status('차트는 최대 10개까지 열 수 있습니다. 사용하지 않는 차트를 닫아주세요.'); return;}
    const root = $('panel-template').content.firstElementChild.cloneNode(true);
    const id = 'panel-' + (++nextId);
    root.id = id;
    // Unique DOM IDs for labels and accessibility, stable roles for panel-local queries.
    for (const node of root.querySelectorAll('[id]')) {
      node.dataset.role = node.id; node.id = id + '-' + node.id;
    }
    for (const attr of ['for', 'aria-controls', 'aria-labelledby', 'aria-describedby']) {
      for (const node of root.querySelectorAll(`[${attr}]`)) {
        node.setAttribute(attr, node.getAttribute(attr).split(/\s+/).map(value => id + '-' + value).join(' '));
      }
    }
    const title = root.querySelector('[data-panel-title]');
    title.id = id + '-title'; title.textContent = '차트 ' + nextId;
    root.setAttribute('aria-labelledby', title.id);
    $('panels').append(root);
    const panel = window.createPricePanel(root, requestJSON);
    panels.set(id, panel);
    const backtestButton=document.createElement('button');backtestButton.type='button';backtestButton.textContent='백테스트';backtestButton.dataset.backtestPanel='';
    backtestButton.addEventListener('click',()=>{const state=panel.getState();if(!state.security){status('먼저 종목을 선택하세요.');return;}activateTab('backtest');backtest.fromPanel(state);});
    root.querySelector('.panel-actions').prepend(backtestButton);
    const bar = root.querySelector('.panel-bar');
    bar.addEventListener('dragstart', event => {
      if (!event.target.matches('[data-drag-panel], [data-panel-title]')) {event.preventDefault(); return;}
      clearDrag(); draggedPanel = root; root.classList.add('dragging');
      if (event.dataTransfer) {event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', id);}
    });
    root.querySelector('[data-drag-panel]').addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      clearDrag();
      const order = [...$('panels').children], index = order.indexOf(root);
      const destination = event.key === 'Home' ? 0 : event.key === 'End' ? order.length - 1 : index + (event.key === 'ArrowLeft' ? -1 : 1);
      if (destination < 0 || destination >= order.length || destination === index) return;
      const target = order[destination];
      $('panels').insertBefore(root, destination > index ? target.nextSibling : target);
      root.querySelector('[data-drag-panel]').focus();
      announcePosition(root);
    });
    if (catalog) panel.setCatalog(catalog);
    else if (catalogError) panel.catalogError(catalogError);
    root.querySelector('[data-remove-panel]').addEventListener('click', () => {
      clearDrag();
      panel.destroy(); panels.delete(id); root.remove(); updateCount();
      status(`차트를 닫았습니다. 현재 ${panels.size}개가 열려 있습니다.`);
      $('add-panel').focus();
    });
    updateCount();
    if (focus) {
      status(panels.size === limit ? '최대 10개 차트가 열려 있습니다.' : `새 차트를 추가했습니다. 현재 ${panels.size}개가 열려 있습니다.`);
      root.querySelector('[data-role="search"]').focus();
      root.scrollIntoView({block: 'start', behavior: 'smooth'});
    }
    return panel;
  }

  function bulkSettings() {
    const settings = {};
    for (const [id, key] of [['global-basis','basis'], ['global-mode','chartMode'], ['global-flow-side','flowSide'], ['global-flow-unit','flowUnit']]) {
      if ($(id).value) settings[key] = $(id).value;
    }
    if ($('global-flow-days').value) settings.flowDays = Number($('global-flow-days').value);
    if ($('global-detail-position').value) settings.detailLayout = {position:$('global-detail-position').value};
    const period = $('global-period').value;
    if (period === 'custom') {
      const start = $('global-from').value, end = $('global-to').value;
      if (!start || !end || start > end || !$('global-from').checkValidity() || !$('global-to').checkValidity()) {
        throw Error('공통 시작일과 종료일을 올바르게 입력하세요. 설정은 적용되지 않았습니다.');
      }
      settings.period = {start, end};
    } else if (period !== '') settings.period = {months: Number(period)};
    const investors = $('global-investors').value;
    if (investors === 'custom') {
      settings.investors = [...$('global-investor-codes').querySelectorAll('input:checked')].map(input => input.value);
      if (!settings.investors.length) throw Error('공통으로 표시할 투자자를 하나 이상 선택하세요. 설정은 적용되지 않았습니다.');
    } else if (investors) settings.investors = [...presets[investors]];
    const indicators = {};
    Object.assign(indicators, MarketIndicators.readExtraControls($('global-extra-indicators'),true));
    if ($('global-ma-method').value) indicators.maMethod = $('global-ma-method').value;
    if ($('global-weekly-ma-method').value) indicators.weeklyMaMethod = $('global-weekly-ma-method').value;
    if ($('global-weekly-ma').value) indicators.weeklyMaEnabled = $('global-weekly-ma').value === 'on';
    if ($('global-weekly-ma-periods').value.trim()) indicators.weeklyMaPeriods = MarketIndicators.parsePeriods($('global-weekly-ma-periods').value,'주간 이평');
    for (const [id,key] of [['global-ma','maEnabled'],['global-rsi','rsiEnabled'],['global-volume','volumeEnabled']]) {
      if ($(id).value) indicators[key] = $(id).value === 'on';
    }
    if ($('global-ma-periods').value.trim()) indicators.maPeriods = MarketIndicators.parsePeriods($('global-ma-periods').value);
    if ($('global-rsi-period').value !== '' || $('global-rsi-period').validity.badInput) indicators.rsiPeriod = MarketIndicators.parseRSIPeriod($('global-rsi-period').value);
    if (Object.keys(indicators).length) settings.indicators = indicators;
    return settings;
  }

  $('add-panel').addEventListener('click', () => addPanel());
  $('layout').addEventListener('change', () => {
    const value = $('layout').value;
    if (value !== 'auto' && (!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > limit)) return;
    $('panels').dataset.layout = value;
    $('panels').style.setProperty('--panel-columns', value === 'auto' ? '2' : value);
  });
  $('global-period').addEventListener('change', () => {$('global-dates').hidden = $('global-period').value !== 'custom';});
  $('global-investors').addEventListener('change', () => {$('global-investor-codes').hidden = $('global-investors').value !== 'custom';});
  $('apply-all').addEventListener('click', () => {
    try {
      const settings = bulkSettings();
      if (!Object.keys(settings).length) {status('전체에 적용할 설정을 하나 이상 선택하세요.'); return;}
      for (const panel of panels.values()) panel.validateSettings(settings);
      for (const panel of panels.values()) panel.applySettings(settings);
      status(`${panels.size}개 차트에 공통 설정을 적용했습니다. 종목별 조회 결과는 각 차트에서 확인하세요.`);
    } catch (error) {status(error.message);}
  });

  async function loadCatalog() {
    $('catalog-retry').hidden = true;
    try {
      const result = await requestJSON('/api/securities');
      catalog = result; catalogError = '';
      if(activeTab==='backtest')backtest?.activate();
      for (const panel of panels.values()) panel.setCatalog(result);
      status('각 차트에서 종목을 검색하세요. 차트 추가로 최대 10개까지 비교할 수 있습니다.');
    } catch (error) {
      catalogError = location.protocol === 'file:' ? '로컬 서버를 실행한 뒤 http://127.0.0.1:8765로 접속하세요.' : error.message;
      for (const panel of panels.values()) panel.catalogError(catalogError);
      status(catalogError); $('catalog-retry').hidden = false;
    }
  }
  $('catalog-retry').addEventListener('click', loadCatalog);
  backtest=window.createBacktest({getCatalog:()=>catalog,getOpened:()=>[...panels.values()].map(p=>p.getState()),openChart:(identity,strategy)=>{
    const security=catalog?.items.find(s=>s.ticker===identity.ticker&&s.market===identity.market);if(!security)throw Error('수집 종목 목록에서 찾을 수 없습니다.');
    let panel=[...panels.values()].find(p=>!p.getState().security);if(!panel&&panels.size>=limit)throw Error('차트가 10개입니다. 하나를 닫은 뒤 확인하세요.');
    panel=panel||addPanel(false);panel.openSecurity(security);const indicators={};if(strategy.kind==='rsi')Object.assign(indicators,{rsiEnabled:true,rsiPeriod:strategy.rsi_period});else if(['ma_cross','price_ma'].includes(strategy.kind)){const weekly=strategy.timeframe==='weekly';indicators[weekly?'weeklyMaEnabled':'maEnabled']=true;indicators[weekly?'weeklyMaMethod':'maMethod']=strategy.method;indicators[weekly?'weeklyMaPeriods':'maPeriods']=strategy.kind==='ma_cross'?[strategy.fast,strategy.slow]:[strategy.period];}panel.applySettings({indicators});activateTab('charts');
  }});
  portfolio=window.createInvestorPortfolio(requestJSON,identity=>{
    const security=catalog?.items.find(s=>s.ticker===identity.ticker&&s.market===identity.market);
    if(!security)throw Error('? ??? ?? ??? ????. ??? ??? ? ???? ?????.');
    let panel=[...panels.values()].find(p=>{const s=p.getState().security;return s?.ticker===identity.ticker&&s.market===identity.market;});
    panel=panel||[...panels.values()].find(p=>!p.getState().security);
    if(!panel&&panels.size>=limit)throw Error('??? 10????. ??? ?? ? ?????.');
    panel=panel||addPanel(false);panel.openSecurity(security);activateTab('charts');preferences.save();
  });
  addPanel(false);
  const preferences=window.createViewerProfiles({
    capture() {
      return {layout:$('layout').value,activeTab,portfolio:portfolio.getState(),backtest:backtest.getState(),etfQuery:$('etf-search-query').value,
        etfSort:$('etf-search-sort').value,etfWeightTerm:etfSearch?.getWeightTerm()??$('etf-search-weight-term').value,
        panels:[...$('panels').children].map(root=>panels.get(root.id).getState())};
    },
    restore(state) {
      clearDrag();
      backtest.restore(state.backtest);
      portfolio.restore(state.portfolio);
      etfSearch?.reset();$('etf-search-query').value=state.etfQuery;
      $('etf-search-sort').value=state.etfSort;
      $('etf-search-weight-term').replaceChildren(new Option('일치한 포함 종목 합산',''));
      if(state.etfWeightTerm)$('etf-search-weight-term').add(new Option(state.etfWeightTerm+' · 일치 종목 비중',state.etfWeightTerm));
      $('etf-search-weight-term').value=state.etfWeightTerm;
      for(const panel of panels.values())panel.destroy();
      panels.clear();$('panels').replaceChildren();
      $('layout').value=state.layout;$('panels').dataset.layout=state.layout;
      $('panels').style.setProperty('--panel-columns',state.layout==='auto'?'2':state.layout);
      for(const saved of state.panels)addPanel(false).restoreState(saved);
      updateCount();
      activateTab(state.activeTab);
    }
  });
  etfSearch=window.createETFSearch(requestJSON,ticker=>{
    const security=catalog?.items.find(item=>item.market==='ETF'&&item.ticker===ticker);
    if(!security)throw Error(catalog?'이 ETF의 가격 자료가 없습니다. 가격 수집 후 차트에서 조회하세요.':'차트 종목 목록을 불러오는 중입니다. 잠시 후 다시 시도하세요.');
    let panel=[...panels.values()].find(panel=>{const s=panel.getState().security;return s?.market==='ETF'&&s.ticker===ticker;});
    if(!panel)panel=[...panels.values()].find(panel=>!panel.getState().security);
    if(!panel&&panels.size>=limit)throw Error('차트가 이미 10개 열려 있습니다. 차트 탭에서 하나를 닫은 뒤 다시 여세요.');
    activateTab('charts');panel=panel||addPanel(false);panel.openSecurity(security);
    panel.root.scrollIntoView({block:'start',behavior:'smooth'});panel.root.querySelector('[data-role="search"]').focus();
    preferences.save();
  });
  if(activeTab==='etf-search')etfSearch.activate();
  loadCatalog();
})();
