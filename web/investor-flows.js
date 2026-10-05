/* Price-viewer flow panel. Keep monetary arithmetic in BigInt until display. */
window.createInvestorFlows = function (root, requestJSON) {
  'use strict';
  const $ = id => root.querySelector(`[data-role="${id}"]`);
  const checkboxes = [...root.querySelectorAll('.flow-filters input[type="checkbox"]')];
  const labels = Object.fromEntries(checkboxes.map(input => [input.value, input.parentElement.textContent.trim()]));
  const institutionCodes = ['1000', '2000', '3000', '3100', '4000', '5000', '6000'];
  const presets = {basic: ['8000', 'foreign_total', '7050'], mixed: ['8000', 'foreign_total', ...institutionCodes], institutions: institutionCodes};
  let security = null, payload = null, days = 5, request = 0, controller = null;

  function state(message, retry = false) {
    $('flow-state').textContent = message;
    $('flow-state').hidden = false;
    $('flow-result').hidden = true;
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
    if (!['KOSPI', 'KOSDAQ'].includes(security.market)) {
      state('ETF의 투자자별 매매현황은 현재 수집 대상에 포함되지 않습니다.');
      $('investor-flows').setAttribute('aria-busy', 'false'); return;
    }
    state('투자자별 매매 데이터를 불러오는 중…');
    try {
      // One fetch for the maximum window; 5/10/15/20 day switches then render locally.
      const result = await requestJSON('/api/investor-flows?' + new URLSearchParams({ticker: security.ticker, market: security.market, sessions: '20'}), {signal: controller.signal});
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
  return {
    setSecurity(value) {security = value; load();},
    applySettings(settings) {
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
