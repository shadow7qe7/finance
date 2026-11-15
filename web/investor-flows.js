/* Price-viewer flow panel. Keep monetary arithmetic in BigInt until display. */
window.createInvestorFlows = function (root, requestJSON) {
  'use strict';
  const $ = id => root.querySelector(`[data-role="${id}"]`);
  const checkboxes = [...root.querySelectorAll('.flow-filters input[type="checkbox"]')];
  const labels = Object.fromEntries(checkboxes.map(input => [input.value, input.parentElement.textContent.trim()]));
  const institutionCodes = ['1000', '2000', '3000', '3100', '4000', '5000', '6000'];
  const presets = {basic: ['8000', 'foreign_total', '7050'], mixed: ['8000', 'foreign_total', ...institutionCodes], institutions: institutionCodes};
  let security = null, payload = null, days = 5, request = 0, controller = null;
  const stockNotes=$('flow-notes').textContent;
  let etf={mode:'date',date:'',start:'',end:'',changesOnly:true,filter:'all'},historyOffset=0;
  $('etf-controls-slot').append($('etf-settings'));
  const analysis=window.createETFAnalysis(root,requestJSON,state);
  const isETF=()=>security?.market==='ETF';
  function syncETFControls() {
    $('etf-mode').value=etf.mode;$('etf-date').value=etf.date;
    $('etf-start').value=etf.start;$('etf-end').value=etf.end;
    $('etf-changes-only').checked=etf.changesOnly;
    $('etf-filter').value=etf.filter;
    syncETFMode();
  }
  function renderETF() {if(payload)analysis.render(payload,etf,security,controller?.signal);}

  function state(message, retry = false) {
    $('flow-state').textContent = message;
    $('flow-state').hidden = false;
    $('flow-result').hidden = true;
    $('etf-result').hidden = true;
    $('flow-retry').hidden = !retry;
  }

  function syncPresets() {
    const selected = checkboxes.filter(c => c.checked).map(c => c.value);
    root.querySelectorAll('[data-flow-preset]').forEach(button => {
      const preset = presets[button.dataset.flowPreset];
      button.setAttribute('aria-pressed', String(selected.length === preset.length && preset.every(c => selected.includes(c))));
    });
  }

  function number(value, unit, signed) {
    const n = BigInt(value), abs = n < 0n ? -n : n;
    let text;
    if (unit === 'value') {
      // Round to 0.01 million won without losing precision on large integer strings.
      const hundredths = (abs + 5000n) / 10000n;
      text = (hundredths / 100n).toLocaleString('ko-KR') + '.' + String(hundredths % 100n).padStart(2, '0');
      if (abs > 0n && hundredths === 0n) text = '<0.01';
    } else text = abs.toLocaleString('ko-KR');
    return (n < 0n ? '−' : signed && n > 0n ? '+' : '') + text;
  }

  function numericCell(value, row, unit, signed, suffix = '') {
    const td = document.createElement('td');
    if (value === null) {
      td.textContent = '—'; td.className = 'flow-absent'; td.title = '미수집 또는 일부 날짜 누락';
      return td;
    }
    const n = BigInt(value);
    td.textContent = number(n, unit, signed);
    if (signed) td.className = n > 0n ? 'flow-up' : n < 0n ? 'flow-down' : 'flow-zero';
    td.title = n.toLocaleString('ko-KR') + (unit === 'value' ? '원' : '주') + suffix;
    if (row?.is_derived) td.title += ' · 합계 계산 또는 무거래 확인으로 보완된 값';
    return td;
  }

  function render() {
    if(isETF()){renderETF();return;}
    syncPresets();
    if (!payload) return;
    const codes = checkboxes.filter(c => c.checked).map(c => c.value);
    $('flow-warning').hidden = true;
    if (!codes.length) {state('표시할 투자자를 하나 이상 선택하세요.'); return;}
    const dates = [...payload.stored_dates].sort().slice(-days).reverse();
    if (!dates.length) {state('이 종목이 속한 시장의 투자자별 매매 데이터가 아직 없습니다.'); return;}
    const byDate = new Map(dates.map(date => [date, new Map()]));
    for (const row of payload.items) if (byDate.has(row.date)) byDate.get(row.date).set(row.investor, row);
    if (!dates.some(date => byDate.get(date).size)) {state('최근 ' + dates.length + '거래일에 이 종목의 투자자별 매매 데이터가 없습니다.'); return;}
    const unit = $('flow-unit').value, side = $('flow-side').value, signed = side === 'net';
    const metric = side + '_' + unit, sideLabel = $('flow-side').selectedOptions[0].text;
    const label = `${sideLabel} ${unit === 'value' ? '금액 · 단위: 백만원' : '수량 · 단위: 주'}`;
    $('flow-caption').textContent = label + (unit === 'value' ? ' · 소수 둘째 자리 반올림' : '');
    $('flow-range').textContent = `${dates.at(-1)} ~ ${dates[0]} · 최근 ${dates.length}거래일`;
    $('flow-asof').textContent = payload.as_of ? '수급 기준 ' + payload.as_of : '';
    $('flow-legend').hidden = !signed;
    const head = document.createElement('tr'), first = document.createElement('th');
    first.textContent = '날짜'; first.scope = 'col'; head.append(first);
    for (const code of codes) {const th = document.createElement('th'); th.textContent = labels[code]; th.scope = 'col'; head.append(th);}
    $('flow-head').replaceChildren(head);
    const body = document.createDocumentFragment();
    const sums = new Map(codes.map(c => [c, 0n])), complete = new Map(codes.map(c => [c, true]));
    let absent = false;
    for (const date of dates) {
      const tr = document.createElement('tr'), dateCell = document.createElement('th');
      dateCell.scope = 'row'; dateCell.textContent = date; tr.append(dateCell);
      for (const code of codes) {
        const row = byDate.get(date).get(code), value = row?.[metric] ?? null;
        if (value === null) {complete.set(code, false); absent = true;}
        else sums.set(code, sums.get(code) + BigInt(value));
        tr.append(numericCell(value, row, unit, signed));
      }
      body.append(tr);
    }
    const total = document.createElement('tr'), totalLabel = document.createElement('th');
    total.className = 'flow-total'; totalLabel.scope = 'row'; totalLabel.textContent = `${dates.length}일 합계`; total.append(totalLabel);
    for (const code of codes) total.append(numericCell(complete.get(code) ? sums.get(code) : null, null, unit, signed, ' · 반올림 전 원본 합계'));
    body.append(total); $('flow-body').replaceChildren(body);
    $('flow-state').hidden = true; $('flow-retry').hidden = true; $('flow-result').hidden = false;
    const warnings = [];
    if (dates.length < days) warnings.push(`요청한 ${days}거래일 중 저장된 ${dates.length}거래일만 표시합니다.`);
    if (absent) warnings.push('일부 투자자 값이 없어 해당 날짜와 기간 합계를 —로 표시했습니다.');
    const unresolved = (payload.unresolved_attempts || []).filter(r => r.date >= dates.at(-1));
    if (unresolved.length) warnings.push('최근 수집에 실패하거나 중단된 날짜가 있습니다. 일부 값은 이전 저장본일 수 있습니다.');
    if (security?.as_of && payload.as_of && payload.as_of < security.as_of) warnings.push(`수급 데이터는 종목 목록 기준일(${security.as_of})보다 이전 자료입니다.`);
    $('flow-warning').textContent = warnings.join(' '); $('flow-warning').hidden = !warnings.length;
  }

  async function load() {
    const id = ++request;
    controller?.abort(); controller = new AbortController(); payload = null;
    $('investor-flows').hidden = false;
    $('investor-flows').setAttribute('aria-busy', 'true');
    $('flow-security').textContent = `${security.name} · ${security.ticker} · ${security.market}`;
    $('flow-asof').textContent = ''; $('flow-warning').hidden = true;
    const etfSelected=isETF();
    $('local-flow-title').hidden=etfSelected;$('local-flow-settings').hidden=etfSelected;$('etf-settings').hidden=!etfSelected;
    $('flow-title').textContent=etfSelected?'ETF 구성종목':'투자자별 매매현황';$('flow-kicker').textContent=etfSelected?'ETF HOLDINGS':'INVESTOR FLOWS';
    $('flow-notes').textContent=etfSelected?'KRX PDF(납부자산구성내역) 기준입니다. 수량은 1CU 기준이며 ETF 1주당 수량이 아닙니다. 비중 변화는 가격 변동으로도 발생하고, 수량은 설정단위 변경·기업행사의 영향을 받을 수 있어 매수·매도로 단정하지 않습니다. —는 미제공 또는 미편입입니다. 시작·종료 비교는 두 시점의 차이이며, 변동 이력은 연속된 저장 거래일을 비교합니다.':stockNotes;
    $('flow-retry').textContent='다시 불러오기';
    state(etfSelected?'ETF 구성종목을 불러오는 중…':'투자자별 매매 데이터를 불러오는 중…');
    try {
      // One fetch for the maximum window; 5/10/15/20 day switches then render locally.
      const query=new URLSearchParams({ticker:security.ticker});
      if(etfSelected){if(etf.mode!=='date'){if(!etf.start||!etf.end){state('비교할 시작일과 종료일을 지정하세요.');return;}query.set('start',etf.start);query.set('end',etf.end);if(etf.mode==='history'){query.set('mode','history');query.set('filter',etf.filter);query.set('offset',String(historyOffset));query.set('limit','50');}}else if(etf.date)query.set('date',etf.date);}
      else {query.set('market',security.market);query.set('sessions','20');}
      const result = await requestJSON((etfSelected?'/api/etf-holdings?':'/api/investor-flows?') + query, {signal: controller.signal});
      if (id !== request) return;
      payload = result; render();
    } catch (error) {
      if (id === request && error.name !== 'AbortError') state(error.message, true);
    } finally {if (id === request) $('investor-flows').setAttribute('aria-busy', 'false');}
  }

  root.querySelectorAll('[data-flow-days]').forEach(button => button.addEventListener('click', () => {
    days = Number(button.dataset.flowDays);
    root.querySelectorAll('[data-flow-days]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.flowDays) === days)));
    render();
  }));
  root.querySelectorAll('[data-flow-preset]').forEach(button => button.addEventListener('click', () => {
    for (const input of checkboxes) input.checked = presets[button.dataset.flowPreset].includes(input.value);
    render();
  }));
  checkboxes.forEach(input => input.addEventListener('change', render));
  $('flow-side').addEventListener('change', render); $('flow-unit').addEventListener('change', render);
  $('flow-retry').addEventListener('click', load);
  function syncETFMode() {
    const mode=$('etf-mode').value,period=mode!=='date';
    $('etf-date-field').hidden=period;$('etf-compare-fields').hidden=!period;$('etf-filter-controls').hidden=!period;$('etf-changes-field').hidden=mode!=='compare';
    root.querySelectorAll('[data-etf-mode]').forEach(button=>{const active=button.dataset.etfMode===mode;button.setAttribute('aria-selected',String(active));button.tabIndex=active?0:-1;});
  }
  $('etf-mode').addEventListener('change',()=>{
    const period=$('etf-mode').value!=='date';syncETFMode();
    const dates=payload?.available_dates || [];
    if(period&&dates.length){if(!$('etf-end').value)$('etf-end').value=dates.at(-1);if(!$('etf-start').value)$('etf-start').value=dates[Math.max(0,dates.length-21)];}
  });
  root.querySelectorAll('[data-etf-mode]').forEach(button=>{
    button.addEventListener('click',()=>{$('etf-mode').value=button.dataset.etfMode;$('etf-mode').dispatchEvent(new Event('change',{bubbles:true}));$('etf-apply').click();});
    button.addEventListener('keydown',event=>{const buttons=[...root.querySelectorAll('[data-etf-mode]')],index=buttons.indexOf(button);if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?2:(index+(event.key==='ArrowRight'?1:2))%3;buttons[next].focus();buttons[next].click();});
  });
  $('etf-apply').addEventListener('click',()=>{
    const mode=$('etf-mode').value,date=$('etf-date').value,start=$('etf-start').value,end=$('etf-end').value;
    if(mode!=='date'&&(!start||!end||start>end)){$('etf-settings-error').hidden=false;$('etf-settings-error').textContent='올바른 시작일·종료일을 입력하세요.';return;}
    if(mode==='history'&&Date.parse(end)-Date.parse(start)>366*86400000){$('etf-settings-error').hidden=false;$('etf-settings-error').textContent='변동 이력은 최대 366일 범위로 조회하세요.';return;}
    if(['etf-date','etf-start','etf-end'].some(id=>!$(id).checkValidity()))return;
    etf={mode,date,start,end,changesOnly:$('etf-changes-only').checked,filter:$('etf-filter').value};historyOffset=0;$('etf-settings-error').hidden=true;if(isETF())load();
  });
  $('etf-latest').addEventListener('click',()=>{etf={...etf,mode:'date',date:''};syncETFControls();$('etf-settings-error').hidden=true;if(isETF())load();});
  $('etf-changes-only').addEventListener('change',()=>{etf.changesOnly=$('etf-changes-only').checked;if(isETF())render();});
  $('etf-filter').addEventListener('change',()=>{etf.filter=$('etf-filter').value;historyOffset=0;if(isETF()){if(etf.mode==='history')load();else render();}});
  $('etf-prev').addEventListener('click',()=>{historyOffset=Math.max(0,historyOffset-50);load();});
  $('etf-next').addEventListener('click',()=>{historyOffset+=50;load();});
  return {
    getSettings() {
      return {flowDays:days,flowSide:$('flow-side').value,flowUnit:$('flow-unit').value,
        investors:checkboxes.filter(input=>input.checked).map(input=>input.value),etf:{...etf}};
    },
    setSecurity(value) {security = value;historyOffset=0; load();},
    applySettings(settings) {
      if(settings.etf){etf={filter:'all',...settings.etf};historyOffset=0;syncETFControls();}
      if (settings.flowDays !== undefined) days = settings.flowDays;
      if (settings.flowSide !== undefined) $('flow-side').value = settings.flowSide;
      if (settings.flowUnit !== undefined) $('flow-unit').value = settings.flowUnit;
      if (settings.investors !== undefined) {
        for (const input of checkboxes) input.checked = settings.investors.includes(input.value);
      }
      root.querySelectorAll('[data-flow-days]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.flowDays) === days)));
      render();
    },
    destroy() {request++; controller?.abort(); payload = null;}
  };
};
