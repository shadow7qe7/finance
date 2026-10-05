// Run: node --test tests/test_price_viewer.cjs
// Test-only dependency: npm install --prefix .test-tmp/viewer-dom --no-save --ignore-scripts jsdom
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {JSDOM} = require('../.test-tmp/viewer-dom/node_modules/jsdom');
const root = path.resolve(__dirname, '..');
const codes = ['8000','foreign_total','7050','1000','2000','3000','3100','4000','5000','6000'];
const securities = Array.from({length:10}, (_,i) => ({ticker:String(i+1).padStart(6,'0'),name:'Stock '+i,market:i===9?'ETF':i===8?'KOSDAQ':'KOSPI',active:true}));
const dates = [];
for (let d = new Date('2025-01-01T00:00:00Z'); dates.length < 400; d.setUTCDate(d.getUTCDate()+1)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.push(d.toISOString().slice(0,10));
}
const pricePayload = ticker => ({as_of:dates.at(-1),missing_sessions:[],items:dates.map((date,i)=>({date,open:100+i,close:102+i+Number(ticker),high:120+i,low:99+i,volume:1000+i,segment:1,warning:false}))});
const flowPayload = ticker => ({as_of:dates.at(-1),stored_dates:dates.slice(-20),unresolved_attempts:[],items:dates.slice(-20).flatMap(date=>codes.map(investor=>({date,investor,net_value:'9007199254740993',buy_value:'9007199254740998',sell_value:'5',net_volume:String(Number(ticker)),buy_volume:'10',sell_volume:'1'})))});
const flush = async () => {await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));};

async function harness({deferred=false,fetchImpl=null}={}) {
  const dom = new JSDOM(fs.readFileSync(path.join(root,'web/price-viewer.html'),'utf8'),{url:'http://127.0.0.1:8770',runScripts:'outside-only'});
  const w = dom.window, errors = [], requests = [], pending = [], observers = [], draws = [];
  // Native fetch requires its own AbortSignal implementation for the optional live test.
  w.AbortController = globalThis.AbortController;
  w.addEventListener('error', e=>errors.push(e.error));
  w.HTMLElement.prototype.scrollIntoView = function(){};
  w.HTMLElement.prototype.setPointerCapture = function(){};
  w.HTMLElement.prototype.getBoundingClientRect = function(){return {width:700,height:this.dataset.role==='overview'?75:340,left:0,top:0};};
  w.HTMLCanvasElement.prototype.getContext = function(){return new Proxy({}, {get:(_,key)=>(...args)=>{assert.ok(args.every(x=>typeof x!=='number'||Number.isFinite(x)),key+' finite coordinates');draws.push({canvas:this.id,key});},set:()=>true});};
  w.ResizeObserver = class {constructor(fn){this.fn=fn;observers.push(this);}observe(){}disconnect(){this.disconnected=true;}};
  w.fetch = async (url, options={}) => {
    const parsed = new URL(url,w.location.href), ticker = parsed.searchParams.get('ticker');
    requests.push({url:parsed,signal:options.signal});
    if (fetchImpl) return fetchImpl(parsed.href,options);
    const payload = parsed.pathname==='/api/securities'?{as_of:dates.at(-1),items:securities}:parsed.pathname==='/api/prices'?pricePayload(ticker):flowPayload(ticker);
    if (deferred && parsed.pathname!=='/api/securities') return new Promise(resolve=>pending.push({url:parsed,signal:options.signal,resolve:(value=payload)=>resolve({ok:true,json:async()=>value})}));
    return {ok:true,json:async()=>payload};
  };
  for (const file of ['investor-flows.js','indicators.js','price-panel.js','price-viewer.js']) w.eval(fs.readFileSync(path.join(root,'web',file),'utf8'));
  await flush();
  const $ = id=>w.document.getElementById(id);
  const panels = ()=>[...w.document.querySelectorAll('.price-panel')];
  const role = (panel,key)=>panel.querySelector(`[data-role="${key}"]`);
  const change = (node,value)=>{node.value=value;node.dispatchEvent(new w.Event('change',{bubbles:true}));};
  const choose = (panel,ticker)=>{const s=role(panel,'search');s.value=ticker;s.dispatchEvent(new w.Event('input',{bubbles:true}));role(panel,'results').querySelector('.option').click();};
  const add = () => {$('add-panel').click();return panels().at(-1);};
  const bulk = settings=>{for(const [key,value] of Object.entries(settings))change($('global-'+key),value);$('apply-all').click();};
  return {dom,w,$,panels,role,change,choose,add,bulk,requests,pending,observers,draws,errors};
}

test('ten independent charts, one catalog request, unique IDs and removal/re-add',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());
  for(let i=1;i<10;i++)h.add();
  assert.equal(h.panels().length,10);assert.equal(h.$('add-panel').disabled,true);
  h.$('add-panel').dispatchEvent(new h.w.Event('click'));assert.equal(h.panels().length,10);
  h.panels().forEach((p,i)=>h.choose(p,securities[i].ticker));await flush();
  h.panels().forEach((p,i)=>{
    assert.equal(h.role(p,'name').textContent,securities[i].name);
    assert.equal(h.role(p,'content').hidden,false);
    if(i!==9){assert.equal(h.role(p,'flow-body').children.length,6);assert.equal(h.role(p,'flow-head').querySelectorAll('th').length,4);assert.equal(h.role(p,'flow-unit').value,'volume');assert.equal(h.role(p,'flow-body').lastElementChild.children[1].textContent,'+'+String(5*(i+1)));}
    else assert.match(h.role(p,'flow-state').textContent,/ETF/);
  });
  assert.equal(h.requests.filter(r=>r.url.pathname==='/api/securities').length,1);
  const ids=[...h.w.document.querySelectorAll('[id]')].map(e=>e.id);assert.equal(ids.length,new Set(ids).size);
  for(const label of h.w.document.querySelectorAll('label[for]')) assert.ok(h.$(label.htmlFor));
  const removed=h.panels()[3];removed.querySelector('[data-remove-panel]').click();
  assert.equal(h.observers[3].disconnected,true);assert.equal(h.panels().length,9);assert.equal(h.$('add-panel').disabled,false);
  h.add();assert.equal(h.panels().length,10);assert.equal(h.errors.length,0);
});

test('individual controls, partial bulk updates, exact totals, ETF handling',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add(),etf=h.add();
  h.choose(a,'000001');h.choose(b,'000002');h.choose(etf,'000010');await flush();
  a.querySelector('[data-flow-days="10"]').click();a.querySelector('[data-flow-preset="institutions"]').click();
  assert.equal(h.role(a,'flow-body').children.length,11);assert.equal(h.role(b,'flow-body').children.length,6);
  assert.equal(h.role(a,'flow-head').querySelectorAll('th').length,8);assert.equal(h.role(b,'flow-head').querySelectorAll('th').length,4);
  h.bulk({basis:'adjusted',mode:'candle',period:'3','flow-days':'20','flow-unit':'volume',investors:'mixed'});await flush();
  for(const p of [a,b,etf])assert.equal(p.querySelector('[data-chart-mode="candle"]').getAttribute('aria-pressed'),'true');
  assert.equal(h.role(a,'basis').value,'adjusted');assert.equal(h.role(etf,'basis').value,'etf_provider');
  for(const p of [a,b]){assert.equal(h.role(p,'flow-body').children.length,21);assert.equal(h.role(p,'flow-head').querySelectorAll('th').length,10);}
  assert.equal(h.role(b,'flow-body').lastElementChild.children[1].textContent,'+40');
  h.change(h.role(a,'flow-unit'),'value');
  const total=20n*9007199254740993n;
  assert.ok(h.role(a,'flow-body').lastElementChild.children[1].title.startsWith(total.toLocaleString('ko-KR')));
  for(const el of h.$('global-settings').querySelectorAll('select'))h.change(el,'');
  h.bulk({mode:'line'});assert.equal(h.role(a,'flow-unit').value,'value');assert.equal(h.role(b,'flow-unit').value,'volume');
  a.querySelector('[data-chart-mode="candle"]').click();assert.equal(b.querySelector('[data-chart-mode="line"]').getAttribute('aria-pressed'),'true');
  h.bulk({investors:'custom'});
  for(const c of h.$('global-investor-codes').querySelectorAll('input'))c.checked=c.value==='6000';
  h.$('apply-all').click();assert.equal(h.role(a,'flow-head').querySelectorAll('th').length,2);
  for(const c of h.$('global-investor-codes').querySelectorAll('input'))c.checked=false;
  h.$('apply-all').click();assert.equal(h.role(a,'flow-head').querySelectorAll('th').length,2);assert.match(h.$('workspace-status').textContent,/하나 이상/);
  assert.equal(h.errors.length,0);
});

test('range, tooltip, daily table and navigator remain local; no-data interval recovers',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();h.choose(a,'000001');h.choose(b,'000002');await flush();
  const original=h.role(b,'from').value;
  h.role(a,'from').value=dates[350];h.role(a,'to').value=dates[380];h.role(a,'apply').click();
  h.change(h.role(a,'basis'),'adjusted');await flush();assert.equal(h.role(a,'from').value,dates[350]);assert.equal(h.role(a,'to').value,dates[380]);assert.equal(h.role(b,'from').value,original);
  h.role(a,'daily').open=true;h.role(a,'daily').dispatchEvent(new h.w.Event('toggle'));assert.equal(h.role(a,'rows').children.length,31);
  h.role(a,'chart').dispatchEvent(new h.w.MouseEvent('pointermove',{clientX:300}));assert.equal(h.role(a,'tooltip').hidden,false);assert.equal(h.role(b,'tooltip').hidden,true);
  const nav=h.role(a,'navigator');nav.dispatchEvent(new h.w.MouseEvent('pointerdown',{clientX:680}));nav.dispatchEvent(new h.w.MouseEvent('pointermove',{clientX:600}));nav.dispatchEvent(new h.w.MouseEvent('pointerup'));assert.equal(h.role(b,'from').value,original);
  const dragged=h.role(a,'to').value;h.change(h.role(a,'basis'),'raw');await flush();assert.equal(h.role(a,'to').value,dragged);
  h.bulk({period:'custom',from:'2030-01-01',to:'2030-01-31'});assert.match(h.role(a,'status').textContent,/저장된 가격이 없습니다/);assert.equal(h.role(a,'last').textContent,'—');assert.equal(h.role(a,'rows').children.length,0);
  a.querySelector('[data-months="1"]').click();assert.notEqual(h.role(a,'last').textContent,'—');assert.equal(h.role(b,'last').textContent,'—');
  assert.ok(h.draws.some(d=>d.key==='lineTo'));assert.equal(h.errors.length,0);
});

test('in-flight bulk settings, stale responses and close abort only their own panel',async t=>{
  const h=await harness({deferred:true});t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000002');
  const old=h.pending.filter(r=>r.url.searchParams.get('ticker')==='000001');
  h.choose(a,'000003');h.bulk({period:'1','flow-days':'15',investors:'institutions'});
  for(const req of h.pending.filter(r=>!old.includes(r)))req.resolve();await flush();
  // The completed second panel frees slots for the replacement stock's queued requests.
  for(const req of h.pending.filter(r=>!old.includes(r)))req.resolve();await flush();
  old.forEach(r=>r.resolve());await flush();
  assert.equal(h.role(a,'name').textContent,'Stock 2');assert.equal(h.role(a,'flow-body').children.length,16);assert.equal(h.role(a,'flow-head').querySelectorAll('th').length,8);
  assert.ok(h.role(a,'from').value>dates[350]);assert.ok(old.every(r=>r.signal.aborted));
  h.choose(a,'000004');const closing=h.pending.filter(r=>r.url.searchParams.get('ticker')==='000004');
  a.querySelector('[data-remove-panel]').click();assert.ok(closing.every(r=>r.signal.aborted));closing.forEach(r=>r.resolve());await flush();
  assert.equal(h.role(b,'name').textContent,'Stock 1');assert.equal(h.role(b,'content').hidden,false);
  b.querySelector('[data-remove-panel]').click();assert.equal(h.$('no-panels').hidden,false);assert.equal(h.$('apply-all').disabled,true);h.add();assert.equal(h.panels().length,1);assert.equal(h.errors.length,0);
});

test('requests are bounded and closing a queued panel prevents its network reads',async t=>{
  const h=await harness({deferred:true});t.after(()=>h.dom.window.close());
  const a=h.panels()[0],b=h.add(),c=h.add();h.choose(a,'000001');h.choose(b,'000002');h.choose(c,'000003');
  assert.equal(h.pending.length,4);
  c.querySelector('[data-remove-panel]').click();
  h.pending.forEach(r=>r.resolve());await flush();
  assert.equal(h.pending.length,4);assert.ok(h.requests.every(r=>r.url.searchParams.get('ticker')!=='000003'));
  assert.equal(h.role(a,'content').hidden,false);assert.equal(h.role(b,'content').hidden,false);assert.equal(h.errors.length,0);
});

test('one failed chart can retry without changing other panels',async t=>{
  let fail=true;
  const h=await harness({fetchImpl:async url=>{
    const u=new URL(url),ticker=u.searchParams.get('ticker');
    const bad=fail&&ticker==='000001'&&u.pathname==='/api/prices';
    return {ok:!bad,json:async()=>bad?{error:'test failure'}:u.pathname==='/api/securities'?{items:securities}:u.pathname==='/api/prices'?pricePayload(ticker):flowPayload(ticker)};
  }});t.after(()=>h.dom.window.close());
  const a=h.panels()[0],b=h.add();h.choose(a,'000001');h.choose(b,'000002');await flush();
  assert.equal(h.role(a,'price-retry').hidden,false);assert.equal(h.role(b,'content').hidden,false);
  fail=false;h.role(a,'price-retry').click();await flush();assert.equal(h.role(a,'content').hidden,false);assert.equal(h.role(a,'price-retry').hidden,true);
  assert.equal(h.role(b,'name').textContent,'Stock 1');assert.equal(h.errors.length,0);
});

test('drag swaps only source and target; keyboard movement preserves settings and data',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());
  const a=h.panels()[0],b=h.add(),c=h.add();h.choose(a,'000001');h.choose(b,'000002');await flush();
  a.querySelector('[data-flow-days="15"]').click();h.change(h.role(a,'flow-unit'),'value');
  a.querySelector('[data-chart-mode="candle"]').click();const from=h.role(a,'from').value,requests=h.requests.length;
  const transfer={setData(){},effectAllowed:'',dropEffect:''};
  function drag(node,type){const e=new h.w.Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,'dataTransfer',{value:transfer});node.dispatchEvent(e);return e;}
  drag(a.querySelector('[data-panel-title]'),'dragstart');assert.ok(a.classList.contains('dragging'));
  drag(c,'dragover');assert.ok(c.classList.contains('drop-target'));
  drag(c,'drop');assert.deepEqual(h.panels(),[c,b,a]);assert.equal(a.classList.contains('dragging'),false);
  assert.equal(h.role(a,'flow-unit').value,'value');assert.equal(h.role(a,'flow-body').children.length,16);
  assert.equal(a.querySelector('[data-chart-mode="candle"]').getAttribute('aria-pressed'),'true');assert.equal(h.role(a,'from').value,from);
  drag(a.querySelector('[data-drag-panel]'),'dragstart');drag(c,'dragover');assert.ok(c.classList.contains('drop-target'));drag(c,'drop');assert.deepEqual(h.panels(),[a,b,c]);
  drag(a.querySelector('[data-drag-panel]'),'dragstart');drag(b,'drop');assert.deepEqual(h.panels(),[b,a,c]);
  drag(a.querySelector('[data-drag-panel]'),'dragstart');drag(b,'drop');assert.deepEqual(h.panels(),[a,b,c]);
  drag(a.querySelector('[data-drag-panel]'),'dragstart');drag(a,'drop');assert.deepEqual(h.panels(),[a,b,c]);
  const handle=a.querySelector('[data-drag-panel]');handle.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));assert.deepEqual(h.panels(),[b,a,c]);assert.equal(h.w.document.activeElement,handle);
  handle.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'End',bubbles:true}));assert.deepEqual(h.panels(),[b,c,a]);
  handle.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Home',bubbles:true}));assert.deepEqual(h.panels(),[a,b,c]);
  drag(handle,'dragstart');drag(b,'dragover');h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape'}));drag(c,'drop');assert.deepEqual(h.panels(),[a,b,c]);
  assert.equal(h.requests.length,requests);assert.ok(h.observers.every(o=>!o.disconnected));
  h.bulk({'flow-days':'10'});assert.equal(h.role(a,'flow-body').children.length,11);assert.equal(h.role(b,'flow-body').children.length,11);
  for(const columns of ['1','3','6','10']){h.change(h.$('layout'),columns);assert.equal(h.$('panels').dataset.layout,columns);assert.equal(h.$('panels').style.getPropertyValue('--panel-columns'),columns);}
  h.change(h.$('layout'),'auto');assert.equal(h.$('panels').dataset.layout,'auto');
  a.querySelector('[data-remove-panel]').click();assert.deepEqual(h.panels(),[b,c]);assert.equal(h.observers[0].disconnected,true);assert.equal(h.errors.length,0);
});

test('multiple indicators coexist, accept custom settings and stay local across ranges and swaps',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();h.choose(a,'000001');h.choose(b,'000002');await flush();
  assert.equal(h.role(a,'ma-periods').value,'5,20,60,120');assert.equal(h.role(a,'rsi-period').value,'14');
  const extra=(p,key)=>p.querySelector(`[data-indicator-key="${key}"]`);
  for(const id of ['bb','macd','stoch','atr','obv']){extra(a,id+'Enabled').checked=true;extra(a,id+'Enabled').dispatchEvent(new h.w.Event('change'));}
  h.role(a,'ma-periods').value='3,10';h.role(a,'rsi-period').value='7';h.change(h.role(a,'ma-method'),'ema');
  extra(a,'bbPeriod').value='10';extra(a,'macdFast').value='5';extra(a,'macdSlow').value='15';h.role(a,'apply-indicators').click();
  assert.equal(h.role(a,'indicator-error').hidden,true);
  for(const id of ['volume','rsi','macd','stoch','atr','obv'])assert.equal(h.role(a,id+'-pane').hidden,false);
  for(const id of ['macd','stoch','atr','obv'])assert.equal(h.role(b,id+'-pane').hidden,true);
  assert.match(h.role(a,'ma-legend').textContent,/EMA 3/);assert.match(h.role(a,'ma-legend').textContent,/BB \(10, 2/);
  const previousMA=h.role(a,'ma-legend').textContent,previousRSI=h.role(a,'rsi-value').textContent,requests=h.requests.length;
  a.querySelector('[data-months="1"]').click();assert.equal(h.role(a,'ma-legend').textContent,previousMA);assert.equal(h.role(a,'rsi-value').textContent,previousRSI);
  h.role(a,'macd-chart').dispatchEvent(new h.w.MouseEvent('pointermove',{clientX:300}));assert.equal(h.role(a,'macd-tooltip').hidden,false);assert.match(h.role(a,'macd-tooltip').textContent,/Signal/);
  h.role(a,'macd-chart').dispatchEvent(new h.w.MouseEvent('pointerleave'));assert.equal(h.role(a,'macd-tooltip').hidden,true);
  extra(a,'macdSlow').value='2';h.role(a,'apply-indicators').click();assert.equal(h.role(a,'indicator-error').hidden,false);assert.match(h.role(a,'macd-title').textContent,/5, 15, 9/);
  extra(a,'macdSlow').value='15';h.role(a,'apply-indicators').click();
  h.role(a,'from').value=dates.at(-1);h.role(a,'to').value=dates.at(-1);h.role(a,'apply').click();
  assert.match(h.role(a,'ma-legend').textContent,/EMA 3/);assert.equal(h.role(a,'indicator-error').hidden,true);assert.equal(h.requests.length,requests);
  const e=new h.w.Event('dragstart',{bubbles:true});a.querySelector('[data-drag-panel]').dispatchEvent(e);b.dispatchEvent(new h.w.Event('drop',{bubbles:true,cancelable:true}));
  assert.equal(h.role(a,'rsi-period').value,'7');assert.equal(extra(a,'bbPeriod').value,'10');assert.equal(h.errors.length,0);
});

test('global indicator changes are partial and invalid MACD settings apply to no panels',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();h.choose(a,'000001');h.choose(b,'000002');await flush();
  const global=key=>h.$('global-extra-indicators').querySelector(`[data-indicator-key="${key}"]`);
  h.change(global('macdEnabled'),'on');global('macdFast').value='5';global('macdSlow').value='15';
  h.bulk({'ma-method':'ema','ma-periods':'5,30','rsi-period':'10',volume:'off'});
  for(const p of [a,b]){assert.equal(h.role(p,'ma-method').value,'ema');assert.equal(h.role(p,'volume-pane').hidden,true);assert.equal(h.role(p,'macd-pane').hidden,false);assert.equal(h.role(p,'rsi-period').value,'10');}
  global('macdSlow').value='3';h.bulk({rsi:'off'});assert.match(h.$('workspace-status').textContent,/MACD/);assert.equal(h.role(a,'rsi-pane').hidden,false);assert.equal(h.role(b,'rsi-pane').hidden,false);
  global('macdSlow').value='15';h.$('apply-all').click();assert.equal(h.role(a,'rsi-pane').hidden,true);
  const c=h.add();assert.equal(h.role(c,'rsi-period').value,'14');assert.equal(h.errors.length,0);
});

test('explicit individual settings stay local after bulk updates and expose all controls',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000002');await flush();
  h.bulk({mode:'candle','flow-days':'20',rsi:'off'});
  const settings=h.role(a,'panel-settings'),button=h.role(a,'panel-settings-toggle');
  assert.equal(settings.hidden,true);button.click();assert.equal(settings.hidden,false);
  assert.equal(button.getAttribute('aria-expanded'),'true');assert.equal(h.role(b,'panel-settings').hidden,true);
  for(const id of ['basis','from','to','apply','ma-periods','rsi-period','extra-indicators','flow-unit','flow-side','flow-main','flow-institutions'])assert.ok(settings.contains(h.role(a,id)),id);
  for(const node of a.querySelectorAll('[data-chart-mode],[data-months],[data-flow-days],[data-flow-preset]'))assert.ok(settings.contains(node));
  for(const panel of [a,b])for(const control of panel.querySelectorAll('[aria-controls]'))for(const id of control.getAttribute('aria-controls').split(' '))assert.ok(panel.contains(h.$(id)));
  a.querySelector('[data-chart-mode="line"]').click();a.querySelector('[data-flow-days="10"]').click();
  h.change(h.role(a,'basis'),'adjusted');await flush();
  assert.equal(h.role(b,'basis').value,'raw');assert.equal(b.querySelector('[data-chart-mode="candle"]').getAttribute('aria-pressed'),'true');
  assert.equal(h.role(a,'flow-body').children.length,11);assert.equal(h.role(b,'flow-body').children.length,21);
  settings.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(settings.hidden,true);assert.equal(button.getAttribute('aria-expanded'),'false');assert.equal(h.w.document.activeElement,button);
  assert.equal(h.errors.length,0);
});

test('quick indicator toggles sync with local and bulk settings while preserving numeric drafts',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000002');await flush();
  const toggle=(p,key)=>p.querySelector(`[data-toggle-indicator="${key}Enabled"]`);
  const keys=['ma','volume','rsi','bb','macd','stoch','atr','obv'];
  for(const key of keys){
    const initial=['ma','volume','rsi'].includes(key);
    assert.equal(toggle(a,key).getAttribute('aria-pressed'),String(initial));toggle(a,key).click();
    assert.equal(toggle(a,key).getAttribute('aria-pressed'),String(!initial));assert.equal(toggle(b,key).getAttribute('aria-pressed'),String(initial));
  }
  for(const key of ['volume','rsi'])assert.equal(h.role(a,key+'-pane').hidden,true);
  for(const key of ['macd','stoch','atr','obv'])assert.equal(h.role(a,key+'-pane').hidden,false);
  h.role(a,'ma-periods').value='8,21';h.role(a,'rsi-period').value='9';
  a.querySelector('[data-indicator-key="bbPeriod"]').value='30';toggle(a,'rsi').click();
  assert.equal(h.role(a,'ma-periods').value,'8,21');assert.equal(h.role(a,'rsi-period').value,'9');
  assert.equal(a.querySelector('[data-indicator-key="bbPeriod"]').value,'30');
  h.role(a,'apply-indicators').click();assert.match(h.role(a,'rsi-title').textContent,/^RSI \(9\)/);
  h.role(a,'rsi-enabled').checked=false;h.role(a,'rsi-enabled').dispatchEvent(new h.w.Event('change'));
  assert.equal(toggle(a,'rsi').getAttribute('aria-pressed'),'false');
  h.bulk({rsi:'on',volume:'off'});
  for(const p of [a,b]){assert.equal(toggle(p,'rsi').getAttribute('aria-pressed'),'true');assert.equal(toggle(p,'volume').getAttribute('aria-pressed'),'false');}
  assert.equal(h.errors.length,0);
});

test('whole panel off preserves data, settings and position through late responses and bulk changes',async t=>{
  const h=await harness({deferred:true});t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000002');
  const visibility=h.role(a,'panel-visibility-toggle'),settings=h.role(a,'panel-settings-toggle');
  settings.click();visibility.click();
  assert.equal(h.role(a,'panel-body').hidden,true);assert.equal(h.role(a,'panel-settings').hidden,true);
  assert.equal(settings.getAttribute('aria-expanded'),'false');assert.equal(visibility.getAttribute('aria-pressed'),'false');
  assert.equal(h.role(b,'panel-body').hidden,false);assert.equal(a.querySelector('.panel-bar').closest('[hidden]'),null);
  const draws=()=>h.draws.filter(d=>d.canvas.startsWith(a.id+'-')).length;
  const before=draws();h.pending.forEach(r=>r.resolve());await flush();
  assert.equal(draws(),before);assert.equal(h.role(a,'panel-body').hidden,true);
  h.bulk({rsi:'off','flow-days':'15',mode:'candle'});
  assert.equal(draws(),before);assert.equal(h.role(a,'panel-body').hidden,true);
  const requests=h.requests.length;visibility.click();
  assert.equal(h.role(a,'panel-body').hidden,false);assert.ok(draws()>before);assert.equal(h.requests.length,requests);
  assert.equal(h.role(a,'name').textContent,'Stock 0');assert.equal(h.role(a,'flow-body').children.length,16);
  assert.equal(h.role(a,'rsi-pane').hidden,true);assert.equal(a.querySelector('[data-chart-mode="candle"]').getAttribute('aria-pressed'),'true');
  visibility.click();settings.click();assert.equal(h.role(a,'panel-body').hidden,false);assert.equal(h.role(a,'panel-settings').hidden,false);
  visibility.click();const beforeEmpty=draws();
  h.bulk({period:'custom',from:'2030-01-01',to:'2030-01-31'});
  assert.equal(draws(),beforeEmpty);visibility.click();assert.ok(draws()>beforeEmpty);
  assert.match(h.role(a,'status').textContent,/저장된 가격이 없습니다/);assert.equal(h.role(a,'last').textContent,'—');
  a.querySelector('[data-months="1"]').click();assert.notEqual(h.role(a,'last').textContent,'—');
  assert.deepEqual(h.panels(),[a,b]);assert.equal(h.observers[0].disconnected,undefined);assert.equal(h.errors.length,0);
});

test('일간·주간 이평선의 동시 표시, 개별 변경, 공통 설정과 ON/OFF',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000002');await flush();
  assert.equal(h.role(a,'weekly-ma-periods').value,'120');
  assert.match(h.role(a,'ma-legend').textContent,/일간 SMA 5일/);
  assert.match(h.role(a,'ma-legend').textContent,/주간 SMA 120주 · —/);
  h.role(a,'weekly-ma-periods').value='2,4';h.change(h.role(a,'weekly-ma-method'),'ema');
  assert.equal(h.role(a,'indicator-error').hidden,true);assert.match(h.role(a,'ma-legend').textContent,/주간 EMA 2주/);
  assert.doesNotMatch(h.role(a,'ma-legend').textContent,/주간 EMA 2주 · —/);
  assert.match(h.role(b,'ma-legend').textContent,/주간 SMA 120주/);
  const prior=h.role(a,'ma-legend').textContent;a.querySelector('[data-months="1"]').click();assert.equal(h.role(a,'ma-legend').textContent,prior);
  h.role(a,'chart').dispatchEvent(new h.w.MouseEvent('pointermove',{clientX:300}));
  assert.match(h.role(a,'tooltip').textContent,/주간 EMA 2주/);assert.match(h.role(a,'tooltip').textContent,/일간 SMA 5일/);
  const quick=a.querySelector('[data-toggle-indicator="weeklyMaEnabled"]');quick.click();
  assert.doesNotMatch(h.role(a,'ma-legend').textContent,/주간/);assert.match(h.role(a,'ma-legend').textContent,/일간/);
  assert.equal(h.role(a,'weekly-ma-enabled').checked,false);
  h.bulk({'weekly-ma':'on','weekly-ma-periods':'3,6','weekly-ma-method':'sma'});
  for(const p of [a,b]){assert.match(h.role(p,'ma-legend').textContent,/주간 SMA 6주/);assert.equal(h.role(p,'ma-periods').value,'5,20,60,120');}
  h.bulk({'weekly-ma-periods':'2001'});assert.match(h.$('workspace-status').textContent,/주간 이평/);
  for(const p of [a,b])assert.equal(h.role(p,'weekly-ma-periods').value,'3,6');
  h.role(a,'weekly-ma-periods').value='8';quick.click();quick.click();assert.equal(h.role(a,'weekly-ma-periods').value,'8');
  h.role(a,'apply-indicators').click();assert.match(h.role(a,'ma-legend').textContent,/주간 SMA 8주/);
  assert.equal(h.role(b,'weekly-ma-periods').value,'3,6');assert.equal(h.errors.length,0);
});

test('live local server: ten stocks, static assets and actual stored prices/flows', {skip:!process.env.VIEWER_LIVE_URL}, async t=>{
  const base=process.env.VIEWER_LIVE_URL;
  const h=await harness({fetchImpl:(url,options)=>fetch(base+new URL(url).pathname+new URL(url).search,options)});
  t.after(()=>h.dom.window.close());
  async function until(check){const deadline=Date.now()+45000;while(!check()){assert.ok(Date.now()<deadline,'live response timeout: '+h.panels().map(p=>h.role(p,'status').textContent+' / '+h.role(p,'flow-state').textContent).join('; '));await new Promise(r=>setTimeout(r,25));}}
  await until(()=>!h.role(h.panels()[0],'search').disabled);
  for(const file of ['price-viewer.css','price-panel.js','price-viewer.js','investor-flows.js','indicators.js']){
    const response=await fetch(base+'/'+file);assert.equal(response.status,200);assert.ok((await response.text()).length>100);
  }
  const tickers=['005930','000660','128940','005380','035420','005490','000270','051910','068270','005490'];
  for(let i=1;i<10;i++)h.add();h.panels().forEach((p,i)=>h.choose(p,tickers[i]));
  await until(()=>h.panels().every(p=>!h.role(p,'content').hidden&&!h.role(p,'flow-result').hidden));
  for(const p of h.panels()){assert.equal(h.role(p,'flow-body').children.length,6);assert.notEqual(h.role(p,'last').textContent,'—');}
  h.bulk({mode:'candle','flow-days':'20',investors:'institutions'});
  for(const p of h.panels()){assert.equal(h.role(p,'flow-body').children.length,21);assert.equal(h.role(p,'flow-head').querySelectorAll('th').length,8);}
  for(const key of ['bbEnabled','macdEnabled','stochEnabled','atrEnabled','obvEnabled'])h.change(h.$('global-extra-indicators').querySelector(`[data-indicator-key="${key}"]`),'on');
  h.$('apply-all').click();
  for(const p of h.panels())for(const id of ['volume','rsi','macd','stoch','atr','obv'])assert.equal(h.role(p,id+'-pane').hidden,false);
  assert.equal(h.errors.length,0);
});
