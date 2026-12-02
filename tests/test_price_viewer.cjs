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
const holdingsPayload = () => ({as_of:dates.at(-1),available_dates:dates.slice(-20),latest_attempt:null,comparison:null,
  items:[{code:'005930',name:'삼성전자',quantity:'10',weight:'35.5',amount:'9007199254740993'},{code:'',name:'현금',quantity:null,weight:null,amount:'0'}]});
const portfolioPayload=()=>({start:'2026-01-02',end:'2026-10-12',label:'개인',coverage:[{market:'KOSPI',days:188,first:'2026-01-02',last:'2026-10-12',available_first:'2026-01-02',available_last:'2026-10-12',missing_known_dates:[]}],unresolved_attempts:[],items:Array.from({length:205},(_,i)=>({market:'KOSPI',ticker:String(i+1).padStart(6,'0'),name:'종목 '+i,summed_days:188,incomplete_days:0,buy_value:String(9007199254740993n+BigInt(i)),sell_value:i===204?'9007199254741993':'0',net_value:i===204?'-796':String(9007199254740993n+BigInt(i)),buy_volume:String(i+1),sell_volume:i===204?'1000':'0',net_volume:i===204?'-795':String(i+1)}))});
const flush = async () => {await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));};

async function harness({deferred=false,fetchImpl=null,Worker=null,storage=null,storageUnavailable=false}={}) {
  const dom = new JSDOM(fs.readFileSync(path.join(root,'web/price-viewer.html'),'utf8'),{url:'http://127.0.0.1:8770',runScripts:'outside-only'});
  const w = dom.window, errors = [], requests = [], pending = [], observers = [], draws = [];
  if(storage!==null)w.localStorage.setItem('kr-market-viewer.profiles.v1',storage);
  if(storageUnavailable)Object.defineProperty(w,'localStorage',{get(){throw new Error('저장소 접근 불가');}});
  // Native fetch requires its own AbortSignal implementation for the optional live test.
  w.AbortController = globalThis.AbortController;
  if(Worker) w.Worker=Worker;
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
    const payload = parsed.pathname==='/api/securities'?{as_of:dates.at(-1),items:securities}:parsed.pathname==='/api/prices'?pricePayload(ticker):parsed.pathname==='/api/etf-holdings'?holdingsPayload():flowPayload(ticker);
    if (deferred && parsed.pathname!=='/api/securities') return new Promise(resolve=>pending.push({url:parsed,signal:options.signal,resolve:(value=payload)=>resolve({ok:true,json:async()=>value})}));
    return {ok:true,json:async()=>payload};
  };
  for (const file of ['etf-analysis.js','investor-flows.js','investor-portfolio.js','indicators.js','price-panel.js','backtest-conditions.js','backtest.js','viewer-profiles.js','cloud-presets.js','etf-search.js','screener.js','price-viewer.js','viewer-help.js']) w.eval(fs.readFileSync(path.join(root,'web',file),'utf8'));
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

test('공유 링크는 로그인 없이 미리 보고 클릭할 때만 로컬 프로필로 복사한다',async t=>{
  let shared;
  const h=await harness({fetchImpl:async address=>{
    const url=new URL(address);
    if(url.pathname==='/api/presets')return Response.json(url.searchParams.has('share')?{preset:shared}:{signedIn:false});
    return Response.json({items:securities});
  }});
  t.after(()=>h.dom.window.close());
  h.$('profile-export').click();shared=JSON.parse(h.$('profile-code').value);shared.name='장기 투자';
  const count=h.$('profile-select').options.length;
  h.w.location.hash='preset=sample';
  h.w.dispatchEvent(new h.w.Event('hashchange'));await flush();
  assert.equal(h.$('cloud-preview').hidden,false);
  assert.match(h.$('cloud-description').textContent,/장기 투자/);
  assert.equal(h.$('profile-select').options.length,count);
  h.$('cloud-copy').click();await flush();
  assert.equal(h.$('profile-select').selectedOptions[0].textContent,'장기 투자');
  assert.equal(h.$('profile-select').options.length,count+1);
});

test('계정의 현재 프로필 저장과 공유 링크 생성은 선택한 프리셋을 사용한다',async t=>{
  const actions=[];let preset,shared=false;
  const h=await harness({fetchImpl:async(address,options)=>{
    const url=new URL(address);
    if(url.pathname!=='/api/presets')return Response.json({items:securities});
    if(options.body){
      const body=JSON.parse(options.body);actions.push(body.action);
      if(body.action==='create'){preset=body.preset;return Response.json({id:'0'});}
      assert.equal(body.id,'0');assert.equal(body.version,'one');
      shared=true;return Response.json({share:'sample'});
    }
    if(url.searchParams.has('status'))return Response.json({signedIn:true});
    return Response.json({items:preset?[{id:'0',name:preset.name,version:'one',shared}]:[]});
  }});
  t.after(()=>h.dom.window.close());
  h.$('cloud-presets').open=true;h.$('cloud-presets').dispatchEvent(new h.w.Event('toggle'));await flush();
  assert.equal(h.$('cloud-account').hidden,false);
  h.$('cloud-create').click();await flush();
  assert.equal(h.$('cloud-list').value,'0');
  h.$('cloud-share').click();await flush();
  assert.match(h.$('cloud-link').value,/#preset=sample$/);
  assert.deepEqual(actions,['create','share']);
});

test('조건검색과 지정 종목 알림은 독립적이며 신규 충족만 알린다',async t=>{
  let version=1,per=20;
  const payload=()=>({version:String(version),markets:{KOSPI:['2026-11-27','2025-11-27','2024-11-27']},metrics:['eps','per'],
    items:[{market:'KOSPI',ticker:'005930',name:'삼성전자',per,eps:3000,history:[[2000,15],[1000,20]]},
           {market:'KOSPI',ticker:'000001',name:'다른 종목',per:5,eps:10,history:[null,null]}]});
  const h=await harness({fetchImpl:async url=>{
    const u=new URL(url);return {ok:true,json:async()=>u.pathname==='/api/screener'?
      u.searchParams.get('version')===String(version)?{unchanged:true}:payload():{as_of:'2026-11-27',items:securities}};
  }});t.after(()=>h.dom.window.close());const $=h.$;
  $('tab-screener').click();await flush();$('sc-search').click();await flush();
  assert.match($('sc-results').textContent,/다른 종목/);assert.doesNotMatch($('sc-results').textContent,/삼성전자/);
  $('sc-ticker').value='005930';$('sc-save').click();await flush();assert.match($('sc-watches').textContent,/미충족/);
  const refresh=async v=>{per=v;version++;$('sc-refresh').click();await flush();};
  await refresh(10);assert.equal($('sc-events').children.length,1);
  assert.match($('screen-alert-banner').textContent,/삼성전자/);
  await refresh(null);await refresh(8);assert.equal($('sc-events').children.length,1);
  $('sc-master').click();await refresh(20);await refresh(8);assert.equal($('sc-events').children.length,1);
  $('sc-master').click();await flush();await refresh(20);await refresh(6);assert.equal($('sc-events').children.length,2);
  $('sc-watches').querySelector('button').click();await refresh(20);await refresh(5);assert.equal($('sc-events').children.length,2);
  const [field,op]=$('sc-rules').querySelectorAll('select');h.change(field,'eps');h.change(op,'up');
  $('sc-rules').querySelector('input').value=2;$('sc-search').click();await flush();
  assert.match($('sc-results').textContent,/삼성전자/);assert.match($('sc-status').textContent,/자료 부족 1종목/);
  assert.deepEqual(h.errors,[]);
});

test('조건검색은 페이지 전체를 클릭 우선순위와 정확한 시총으로 정렬하고 초기화한다',async t=>{
  const items=Array.from({length:52},(_,i)=>({name:'종목'+i,ticker:String(i).padStart(6,'0'),market:'KOSPI',
    history:[],per:i>=49?1:5,market_cap:i===50?'9007199254740992':i===51?'9007199254740993':null}));
  items[0].market_cap='57377550744000';items[1].market_cap='0';
  const h=await harness({fetchImpl:async url=>({ok:true,json:async()=>new URL(url).pathname==='/api/screener'?
    {version:'1',metrics:['per'],markets:{KOSPI:['2026-11-27']},items}:{items:securities}})});
  t.after(()=>h.dom.window.close());
  const $=h.$, head=key=>$('sc-results').querySelector('[data-sort="'+key+'"]');
  const names=()=>[...$('sc-results').querySelectorAll('tbody tr')].map(r=>r.cells[0].textContent.split(' · ')[0]);
  $('tab-screener').click();await flush();$('sc-search').click();await flush();
  assert.match(head('market_cap').textContent,/시가총액/);
  const cells=()=>$('sc-results').querySelectorAll('tbody tr');
  h.change($('sc-cap-format'),'korean');
  assert.equal(cells()[0].cells[2].textContent,'57조 3,775억 5,074만 4,000원');
  assert.equal(cells()[1].cells[2].textContent,'0원');
  assert.equal(cells()[2].cells[2].textContent,'—');
  head('per').click();head('market_cap').click();
  assert.match(head('per').textContent,/1 ↑/);assert.match(head('market_cap').textContent,/2 ↓/);
  assert.deepEqual(names().slice(0,3),['종목51','종목50','종목49']);
  assert.equal(cells()[0].cells[2].textContent,'9,007조 1,992억 5,474만 993원');
  h.change($('sc-cap-format'),'won');
  assert.deepEqual(names().slice(0,3),['종목51','종목50','종목49']);
  assert.equal($('sc-results').querySelector('tbody tr').cells[2].textContent,'9,007,199,254,740,993');
  head('market_cap').click();assert.deepEqual(names().slice(0,3),['종목50','종목51','종목49']);
  head('per').click();assert.equal(names()[0],'종목1');
  $('sc-sort-reset').click();assert.equal(names().at(-1),'종목49');
  assert.equal($('sc-sort-reset').disabled,true);assert.doesNotMatch(head('per').textContent,/[↑↓]/);
  assert.deepEqual(h.errors,[]);
});

test('차트 자동완성은 영문 ETF 코드·이름의 대소문자와 공백을 구분하지 않는다',async t=>{
  const etf={ticker:'0087F0',name:'ACE 차이나AI빅테크TOP2+액티브',market:'ETF',active:true};
  const h=await harness({fetchImpl:async url=>{
    const u=new URL(url);
    return {ok:true,json:async()=>u.pathname==='/api/securities'?{items:[...securities,etf],as_of:dates.at(-1)}:
      u.pathname==='/api/prices'?pricePayload('000010'):holdingsPayload()};
  }});t.after(()=>h.dom.window.close());
  const first=h.panels()[0],second=h.add(),input=h.role(first,'search');
  for(const query of ['0087F0','0087f0','0087F','ACE','ace','aCe 차이나 AI','차이나 ai 빅테크','ＡＣＥ','００８７ｆ０']) {
    input.value=query;input.dispatchEvent(new h.w.Event('input',{bubbles:true}));
    const options=[...h.role(first,'results').querySelectorAll('.option')];
    assert.ok(options.some(option=>option.textContent.includes(etf.ticker)),query);
  }
  assert.equal(h.role(second,'search').value,'');
  input.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
  input.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await flush();
  assert.equal(h.role(first,'name').textContent,etf.name);
  assert.ok(h.requests.some(r=>r.url.pathname==='/api/prices'&&r.url.searchParams.get('ticker')==='0087F0'));
  input.value='없는종목XYZ';input.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  assert.equal(h.role(first,'results').querySelectorAll('.option').length,0);
  assert.match(h.role(first,'results').textContent,/일치하는 종목이 없습니다/);
  assert.equal(h.errors.length,0);
});

test('매매현황·ETF 창 배치, 슬라이더, 양방향 드래그와 개별 설정 복원',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000010');await flush();
  const role=key=>h.role(a,key),divider=role('detail-divider');
  assert.equal(role('panel-display').classList.contains('has-security'),true);
  assert.equal(role('panel-display').dataset.detailPosition,'bottom');assert.equal(divider.hidden,false);
  const input=(node,value)=>{node.value=value;node.dispatchEvent(new h.w.Event('input',{bubbles:true}));};
  const pointer=(type,x,y,id=1)=>{const event=new h.w.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});Object.defineProperty(event,'pointerId',{value:id});divider.dispatchEvent(event);};
  role('panel-display').getBoundingClientRect=()=>({width:1012,height:1012,left:0,top:0});
  input(role('detail-size'),'45');assert.equal(divider.getAttribute('aria-valuenow'),'45');
  pointer('pointerdown',100,500);pointer('pointermove',100,400);pointer('pointerup',100,400);
  assert.equal(role('detail-size').value,'55');assert.equal(divider.classList.contains('resizing'),false);
  h.change(role('detail-position'),'right');
  assert.equal(role('detail-size').value,'40');assert.equal(divider.getAttribute('aria-orientation'),'vertical');
  pointer('pointerdown',500,100);pointer('pointermove',600,100);pointer('pointerup',600,100);
  assert.equal(role('detail-size').value,'30');
  divider.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));
  assert.equal(role('detail-size').value,'32');
  pointer('pointerdown',500,100);pointer('pointermove',-2000,100);pointer('pointercancel',-2000,100);
  assert.equal(role('detail-size').value,'70');
  pointer('pointermove',400,100);assert.equal(role('detail-size').value,'70');
  input(role('detail-size'),'48');input(role('display-height'),'1280');
  h.change(role('detail-position'),'bottom');assert.equal(role('detail-size').value,'55');
  h.change(role('detail-position'),'right');assert.equal(role('detail-size').value,'48');
  h.change(h.role(b,'detail-position'),'right');input(h.role(b,'detail-size'),'60');
  assert.equal(role('detail-size').value,'48');assert.equal(h.role(b,'etf-result').hidden,false);
  const requestCount=h.requests.length;
  role('panel-visibility-toggle').click();role('panel-visibility-toggle').click();
  assert.equal(role('detail-size').value,'48');assert.equal(h.requests.length,requestCount);
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());
  const [ra,rb]=restored.panels();
  assert.equal(restored.role(ra,'detail-position').value,'right');assert.equal(restored.role(ra,'detail-size').value,'48');
  assert.equal(restored.role(ra,'display-height').value,'1280');assert.equal(restored.role(rb,'detail-size').value,'60');
  restored.change(restored.role(ra,'detail-position'),'bottom');assert.equal(restored.role(ra,'detail-size').value,'55');
  role('detail-layout-reset').click();assert.equal(role('detail-position').value,'bottom');assert.equal(role('detail-size').value,'35');
  assert.equal(role('display-height').value,'1100');assert.equal(h.role(b,'detail-size').value,'60');
  assert.equal(h.errors.length,0);assert.equal(restored.errors.length,0);
});

test('이전 설정 코드는 기본 아래 배치로 복원하고 잘못된 창 크기는 거부한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());
  const code=settingsCode(h);delete code.state.panels[0].settings.detailLayout;
  delete code.state.globalValues['global-detail-position'];
  h.$('profile-code').value=JSON.stringify(code);h.$('profile-import').click();
  assert.equal(h.role(h.panels()[0],'detail-position').value,'bottom');
  assert.equal(h.$('global-detail-position').value,'');
  const panel=h.panels()[0];
  for(const invalid of [{position:'left',bottomSize:35,rightSize:40,height:1100},{position:'right',bottomSize:35,rightSize:99,height:1100},{position:'bottom',bottomSize:35,rightSize:40,height:0}]) {
    code.state.panels[0].settings.detailLayout=invalid;h.$('profile-code').value=JSON.stringify(code);h.$('profile-import').click();
    assert.equal(h.panels()[0],panel);
  }
  assert.equal(h.errors.length,0);
});

test('공통 표 위치는 주식·ETF·빈 패널에 적용하고 개별 크기와 복원된 위치를 유지한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add(),empty=h.add();
  h.choose(a,'000001');h.choose(b,'000010');await flush();
  const input=(node,value)=>{node.value=value;node.dispatchEvent(new h.w.Event('input',{bubbles:true}));};
  input(h.role(a,'detail-size'),'57');input(h.role(a,'display-height'),'1280');
  h.change(h.role(b,'detail-position'),'right');input(h.role(b,'detail-size'),'64');
  h.role(b,'panel-visibility-toggle').click();
  const before=settingsCode(h).state.panels.map(p=>p.settings.detailLayout),requests=h.requests.length;
  h.bulk({'detail-position':'right'});
  for(const p of [a,b,empty])assert.equal(h.role(p,'detail-position').value,'right');
  assert.equal(h.role(a,'detail-size').value,'40');assert.equal(h.role(b,'detail-size').value,'64');
  assert.equal(h.role(b,'panel-body').hidden,true);assert.equal(h.role(a,'display-height').value,'1280');
  settingsCode(h).state.panels.forEach((p,i)=>assert.deepEqual(p.settings.detailLayout,{...before[i],position:'right'}));
  h.change(h.role(a,'detail-position'),'bottom');
  assert.equal(h.role(a,'detail-size').value,'57');assert.equal(h.role(b,'detail-position').value,'right');
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());
  assert.equal(restored.$('global-detail-position').value,'right');
  assert.equal(restored.role(restored.panels()[0],'detail-position').value,'bottom');
  assert.equal(restored.role(restored.panels()[1],'detail-position').value,'right');
  h.bulk({'detail-position':'','flow-days':'10'});
  assert.equal(h.role(a,'detail-position').value,'bottom');assert.equal(h.role(b,'detail-position').value,'right');
  h.bulk({'detail-position':'bottom'});
  for(const p of [a,b,empty])assert.equal(h.role(p,'detail-position').value,'bottom');
  assert.equal(h.requests.length,requests);assert.equal(h.errors.length,0);assert.equal(restored.errors.length,0);
});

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
    else {assert.equal(h.role(p,'etf-result').hidden,false);assert.equal(h.role(p,'etf-body').children.length,2);assert.equal(h.role(p,'flow-result').hidden,true);}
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

const settingsCode=h=>{h.$('profile-export').click();return JSON.parse(h.$('profile-code').value);};
const storedProfiles=h=>h.w.localStorage.getItem('kr-market-viewer.profiles.v1');
const saveProfiles=h=>h.w.dispatchEvent(new h.w.Event('pagehide'));

function etfSearchPayload(query='',offset=0,ticker='000010') {
  return {query,positive_terms:query?['005930','000660']:[],total:51,offset,limit:50,searched_etfs:60,known_etfs:70,missing_etfs:10,oldest_date:'2026-01-02',latest_date:'2026-01-05',older_etfs:3,failed_etfs:1,
    items:[{ticker,name:'검색 ETF',as_of:'2026-01-02',holdings_count:201,latest_attempt_failed:true,sort_weight:query?'20.5':null,matched_count:1,matched_holdings:[{name:'삼성전자',code:'005930',weight:'20.5'}]}]};
}
function searchFetch(url) {
  const u=new URL(url),ticker=u.searchParams.get('ticker');
  const payload=u.pathname==='/api/securities'?{items:[...securities,{ticker:'000011',name:'다른 ETF',market:'ETF',active:true}],as_of:dates.at(-1)}:
    u.pathname==='/api/etf-search'?etfSearchPayload(u.searchParams.get('q'),Number(u.searchParams.get('offset'))):
    u.pathname==='/api/prices'?pricePayload(ticker):u.pathname==='/api/etf-holdings'?holdingsPayload():flowPayload(ticker);
  return Promise.resolve({ok:true,json:async()=>payload});
}

test('ETF 비중 정렬 요청·첫 페이지 복귀·비중 표시·프로필 복원',async t=>{
  const h=await harness({fetchImpl:searchFetch});t.after(()=>h.dom.window.close());
  h.$('etf-search-query').value='005930 OR 000660';h.$('tab-etf-search').click();await flush();
  assert.equal(h.requests.at(-1).url.searchParams.get('sort'),'weight_desc');
  assert.equal(h.$('etf-search-body').querySelector('.etf-sort-weight').textContent,'20.5%');
  h.$('etf-search-next').click();await flush();assert.equal(h.requests.at(-1).url.searchParams.get('offset'),'50');
  h.change(h.$('etf-search-weight-term'),'000660');await flush();
  assert.equal(h.requests.at(-1).url.searchParams.get('weight_term'),'000660');
  assert.equal(h.requests.at(-1).url.searchParams.get('offset'),'0');
  assert.equal(h.$('etf-search-weight-title').textContent,'000660 비중');
  h.change(h.$('etf-search-sort'),'weight_asc');await flush();
  assert.equal(h.requests.at(-1).url.searchParams.get('sort'),'weight_asc');
  saveProfiles(h);const restored=await harness({fetchImpl:searchFetch,storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());
  assert.equal(restored.$('etf-search-sort').value,'weight_asc');assert.equal(restored.$('etf-search-weight-term').value,'000660');
  const request=restored.requests.find(r=>r.url.pathname==='/api/etf-search');
  assert.equal(request.url.searchParams.get('weight_term'),'000660');
  assert.equal(settingsCode(restored).state.etfSort,'weight_asc');
  restored.$('etf-search-query').value='005380';
  assert.equal(settingsCode(restored).state.etfWeightTerm,''); // 새 검색식에 이전 비중 기준을 저장하지 않는다.
  h.$('etf-search-query').value='';h.$('etf-search-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
  assert.equal(h.requests.at(-1).url.searchParams.get('weight_term'),'');
  assert.equal(h.$('etf-search-body').querySelector('.etf-sort-weight').textContent,'—');
  assert.equal(h.errors.length,0);assert.equal(restored.errors.length,0);
});

test('ETF 검색 탭의 조건식·페이지·차트 열기와 프로필 복원',async t=>{
  const h=await harness({fetchImpl:searchFetch});t.after(()=>h.dom.window.close());const a=h.panels()[0];h.choose(a,'000001');await flush();
  const original=h.role(a,'from').value;h.$('tab-etf-search').click();await flush();
  assert.equal(h.$('view-charts').hidden,true);assert.equal(h.$('tab-etf-search').getAttribute('aria-selected'),'true');assert.equal(h.$('etf-search-results').hidden,false);
  assert.match(h.$('etf-search-coverage').textContent,/자료 없는 ETF 10개 제외/);assert.match(h.$('etf-search-body').textContent,/삼성전자/);
  h.$('etf-search-query').value='(005930 OR 000660) AND NOT 005380';h.$('etf-search-form').dispatchEvent(new h.w.Event('submit',{bubbles:true,cancelable:true}));await flush();
  const queries=h.requests.filter(r=>r.url.pathname==='/api/etf-search');assert.equal(queries.at(-1).url.searchParams.get('q'),'(005930 OR 000660) AND NOT 005380');
  h.$('etf-search-next').click();await flush();assert.equal(h.requests.at(-1).url.searchParams.get('offset'),'50');assert.equal(h.$('etf-search-next').disabled,true);
  h.$('etf-search-prev').click();await flush();
  saveProfiles(h);const restored=await harness({fetchImpl:searchFetch,storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());await flush();
  assert.equal(restored.$('view-charts').hidden,true);assert.equal(restored.$('etf-search-query').value,'(005930 OR 000660) AND NOT 005380');
  h.$('etf-search-body').querySelector('[data-open-etf]').click();await flush();
  assert.equal(h.$('view-charts').hidden,false);assert.equal(h.panels().length,2);assert.equal(h.role(a,'from').value,original);
  assert.equal(h.role(h.panels()[1],'name').textContent,'Stock 9');
  h.$('tab-etf-search').click();h.$('etf-search-body').querySelector('[data-open-etf]').click();assert.equal(h.panels().length,2);
  assert.equal(h.errors.length,0);
});

test('검색 결과는 빈 차트를 사용하고 최대 10개 제한을 지킨다',async t=>{
  let target='000010';const h=await harness({fetchImpl:url=>new URL(url).pathname==='/api/etf-search'?Promise.resolve({ok:true,json:async()=>etfSearchPayload('',0,target)}):searchFetch(url)});t.after(()=>h.dom.window.close());
  h.$('tab-etf-search').click();await flush();h.$('etf-search-body').querySelector('[data-open-etf]').click();await flush();assert.equal(h.panels().length,1);
  for(let i=1;i<10;i++){const p=h.add();h.choose(p,securities[i-1].ticker);}await flush();
  target='000011';h.$('tab-etf-search').click();h.$('etf-search-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
  h.$('etf-search-body').querySelector('[data-open-etf]').click();assert.equal(h.panels().length,10);assert.match(h.$('etf-search-status').textContent,/10개/);
  assert.equal(h.$('view-etf-search').hidden,false);assert.equal(h.errors.length,0);
});

test('잘못된 검색식·늦은 응답·키보드 탭 전환을 처리한다',async t=>{
  const searches=[];
  const h=await harness({fetchImpl:(url,options)=>new URL(url).pathname==='/api/etf-search'?new Promise(resolve=>searches.push({url:new URL(url),resolve,signal:options.signal})):searchFetch(url)});t.after(()=>h.dom.window.close());
  h.$('tab-charts').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
  assert.equal(h.w.document.activeElement,h.$('tab-etf-search'));
  h.$('etf-search-query').value='AND';h.$('etf-search-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));
  searches[1].resolve({ok:false,json:async()=>({error:'조건식을 확인하세요.'})});await flush();
  searches[0].resolve({ok:true,json:async()=>etfSearchPayload()});await flush();
  assert.equal(h.$('etf-search-results').hidden,true);assert.match(h.$('etf-search-status').textContent,/조건식/);assert.equal(searches[0].signal.aborted,true);
  h.$('etf-search-query').value='005930';h.$('etf-search-query').setSelectionRange(6,6);h.w.document.querySelector('[data-search-token=" AND "]').click();assert.equal(h.$('etf-search-query').value,'005930 AND ');
  h.$('tab-etf-search').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Home',bubbles:true}));assert.equal(h.$('view-charts').hidden,false);
  assert.equal(h.errors.length,0);
});

test('ETF는 구성종목을 표시하며 주식과 전환해도 수급 설정을 유지한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000010');h.choose(b,'000001');await flush();
  assert.equal(h.role(a,'flow-title').textContent,'ETF 구성종목');assert.equal(h.role(a,'etf-settings').hidden,false);
  for(const key of ['etf-mode','etf-date','etf-start','etf-end','etf-apply'])assert.ok(h.role(a,'etf-settings').contains(h.role(a,key)));
  assert.equal(h.role(a,'local-flow-settings').hidden,true);assert.equal(h.role(a,'flow-result').hidden,true);
  assert.match(h.role(a,'etf-body').children[0].querySelector('details').textContent,/9,007,199,254,740,993/);
  assert.equal(h.role(a,'etf-body').children[1].children[1].textContent,'—');
  assert.ok(h.role(a,'investor-flows').contains(h.role(a,'etf-settings')));
  assert.ok(h.requests.some(r=>r.url.pathname==='/api/etf-holdings'&&r.url.searchParams.get('ticker')==='000010'));
  assert.ok(!h.requests.some(r=>r.url.pathname==='/api/investor-flows'&&r.url.searchParams.get('ticker')==='000010'));
  h.bulk({'flow-days':'15',investors:'institutions'});assert.equal(h.role(a,'etf-body').children.length,2);
  assert.equal(h.role(b,'flow-body').children.length,16);
  h.choose(a,'000002');await flush();assert.equal(h.role(a,'etf-result').hidden,true);assert.equal(h.role(a,'etf-settings').hidden,true);
  assert.equal(h.role(a,'local-flow-settings').hidden,false);assert.equal(h.role(a,'flow-body').children.length,16);
  assert.equal(h.role(a,'flow-title').textContent,'투자자별 매매현황');assert.equal(h.errors.length,0);
});

test('ETF 특정 날짜와 기간 비교·변동 필터·프로필 복원 및 미수집 안내',async t=>{
  const fetchImpl=async url=>{
    const u=new URL(url),ticker=u.searchParams.get('ticker');let payload;
    if(u.pathname==='/api/securities')payload={as_of:dates.at(-1),items:securities};
    else if(u.pathname==='/api/prices')payload=pricePayload(ticker);
    else if(u.pathname==='/api/etf-holdings'){
      payload=holdingsPayload();
      if(u.searchParams.has('date')) {payload.requested_date=u.searchParams.get('date');payload.as_of=payload.requested_date;if(payload.as_of==='2026-01-01')payload.items=[];}
      if(u.searchParams.has('start'))payload.comparison={start:u.searchParams.get('start'),end:u.searchParams.get('end'),available:u.searchParams.get('start')!=='2026-01-01',items:[
        {code:'1',name:'신규',change:'added',before_weight:'0',after_weight:'10',delta_weight:'10',before_quantity:'0',after_quantity:'5',delta_quantity:'5'},
        {code:'2',name:'편출',change:'removed',before_weight:'5',after_weight:'0',delta_weight:'-5',before_quantity:'3',after_quantity:'0',delta_quantity:'-3'},
        {code:'3',name:'유지',change:'held',before_weight:'2',after_weight:'2',delta_weight:'0',before_quantity:'3',after_quantity:'3',delta_quantity:'0'}]};
    }else payload=flowPayload(ticker);
    return {ok:true,json:async()=>payload};
  };
  const h=await harness({fetchImpl});t.after(()=>h.dom.window.close());const a=h.panels()[0];h.choose(a,'000010');await flush();
  h.role(a,'etf-date').value='2026-01-02';h.role(a,'etf-apply').click();await flush();assert.match(h.role(a,'flow-asof').textContent,/2026-01-02/);
  h.change(h.role(a,'etf-mode'),'compare');h.role(a,'etf-start').value='2026-01-02';h.role(a,'etf-end').value='2026-01-05';h.role(a,'etf-apply').click();await flush();
  assert.match(h.role(a,'etf-summary').textContent,/편입 1개 · 편출 1개/);assert.equal(h.role(a,'etf-body').children.length,2);
  h.role(a,'etf-changes-only').checked=false;h.role(a,'etf-changes-only').dispatchEvent(new h.w.Event('change',{bubbles:true}));assert.equal(h.role(a,'etf-body').children.length,3);
  h.role(a,'etf-changes-only').checked=true;h.role(a,'etf-changes-only').dispatchEvent(new h.w.Event('change',{bubbles:true}));assert.equal(h.role(a,'etf-body').children.length,2);
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h),fetchImpl});t.after(()=>restored.dom.window.close());await flush();
  const r=restored.panels()[0];assert.equal(restored.role(r,'etf-mode').value,'compare');assert.equal(restored.role(r,'etf-start').value,'2026-01-02');assert.equal(restored.role(r,'etf-body').children.length,2);
  h.role(a,'etf-start').value='2026-01-01';h.role(a,'etf-apply').click();await flush();assert.equal(h.role(a,'etf-result').hidden,true);assert.match(h.role(a,'flow-state').textContent,/자료가 없습니다/);
  h.role(a,'etf-latest').click();await flush();assert.equal(h.role(a,'etf-mode').value,'date');assert.equal(h.role(a,'etf-result').hidden,false);assert.equal(h.errors.length,0);
});

test('ETF 기간 이력 탭·필터·페이지·상세 추이와 개인 설정 복원',async t=>{
  const event={code:'005930',name:'삼성전자',key:['code','005930'],kind:'added',change:'added',date:'2026-01-06',previous_date:'2026-01-05',before_weight:'0',after_weight:'4.25',delta_weight:'4.25',before_quantity:'0',after_quantity:'5',delta_quantity:'5'};
  const fetchImpl=async(url)=>{
    const u=new URL(url),ticker=u.searchParams.get('ticker');let data;
    if(u.pathname==='/api/securities')data={items:securities,as_of:dates.at(-1)};
    else if(u.pathname==='/api/prices')data=pricePayload(ticker);
    else if(u.pathname==='/api/etf-holdings'&&u.searchParams.has('component'))data={series:[
      {date:'2026-01-02',available:true,present:true,weight:'3.5',quantity:'4'},
      {date:'2026-01-05',available:false,present:null,weight:null,quantity:null},
      {date:'2026-01-06',available:true,present:true,weight:'4.25',quantity:'5'}],failed_dates:[]};
    else if(u.pathname==='/api/etf-holdings'&&u.searchParams.get('mode')==='history')data={ticker,start:u.searchParams.get('start'),end:u.searchParams.get('end'),available_dates:['2026-01-02','2026-01-06'],missing_dates:['2026-01-05'],failed_dates:[],basis:'저장된 거래일 기준',history:{items:[event],total:51,offset:Number(u.searchParams.get('offset')),limit:50,compared_intervals:2,summary:{added:2,removed:1,increased:3,decreased:4}}};
    else if(u.pathname==='/api/etf-holdings')data={...holdingsPayload(),available_dates:['2026-01-02','2026-01-05','2026-01-06']};
    else data=flowPayload(ticker);
    return {ok:true,json:async()=>data};
  };
  const h=await harness({fetchImpl});t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();h.choose(a,'000010');h.choose(b,'000001');await flush();
  assert.equal(h.role(a,'panel-settings').hidden,true);assert.equal(h.role(a,'etf-settings').closest('[data-role="panel-settings"]'),null);
  h.role(a,'etf-tab-history').click();await flush();
  let request=h.requests.filter(r=>r.url.pathname==='/api/etf-holdings').at(-1);
  assert.equal(request.url.searchParams.get('mode'),'history');assert.equal(request.url.searchParams.get('start'),'2026-01-02');
  assert.equal(h.role(a,'etf-tab-history').getAttribute('aria-selected'),'true');
  assert.match(h.role(a,'etf-summary').textContent,/편입 2건 · 편출 1건/);assert.match(h.role(a,'flow-warning').textContent,/자료 없음 1일/);
  assert.equal(h.role(a,'etf-body').children[0].children[3].textContent,'—');
  h.role(a,'etf-next').click();await flush();assert.equal(h.requests.at(-1).url.searchParams.get('offset'),'50');
  h.change(h.role(a,'etf-filter'),'added');await flush();assert.equal(h.requests.at(-1).url.searchParams.get('offset'),'0');assert.equal(h.requests.at(-1).url.searchParams.get('filter'),'added');
  const details=h.role(a,'etf-body').querySelector('details');details.open=true;details.dispatchEvent(new h.w.Event('toggle'));await flush();
  assert.equal(h.requests.at(-1).url.searchParams.get('component'),'["code","005930"]');
  assert.ok(details.querySelector('svg'));assert.equal(details.querySelectorAll('polyline').length,0);assert.match(details.textContent,/자료 없음/);assert.match(details.textContent,/4.25/);
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h),fetchImpl});t.after(()=>restored.dom.window.close());await flush();
  assert.equal(restored.role(restored.panels()[0],'etf-mode').value,'history');assert.equal(restored.role(restored.panels()[0],'etf-filter').value,'added');
  assert.equal(h.role(b,'flow-body').children.length,6);
  h.role(a,'etf-tab-date').click();await flush();assert.equal(h.role(a,'etf-filter-controls').hidden,true);
  assert.equal(h.errors.length,0);assert.equal(restored.errors.length,0);
});

test('이전 프로필 코드에는 ETF 날짜 설정이 없어도 불러온다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const code=settingsCode(h);delete code.state.panels[0].settings.etf;
  h.$('profile-code').value=JSON.stringify(code);h.$('profile-import').click();
  assert.equal(h.$('profile-select').options.length,2);assert.equal(settingsCode(h).state.panels[0].settings.etf.mode,'date');
});

test('자동 저장 후 종목 순서·개별 지표·수급·배치·공통 입력값을 그대로 복원한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const a=h.panels()[0],b=h.add();
  h.choose(a,'000001');h.choose(b,'000002');await flush();
  h.change(h.$('layout'),'3');h.bulk({'weekly-ma-periods':'3,6','flow-days':'15'});
  h.role(a,'weekly-ma-periods').value='9';h.role(a,'apply-indicators').click();
  h.role(a,'from').value=dates[330];h.role(a,'to').value=dates[360];h.role(a,'apply').click();
  h.change(h.role(a,'flow-unit'),'value');a.querySelector('[data-flow-preset="institutions"]').click();
  h.role(a,'daily').open=true;h.role(a,'panel-settings-toggle').click();
  h.role(b,'panel-visibility-toggle').click();
  a.querySelector('[data-drag-panel]').dispatchEvent(new h.w.Event('dragstart',{bubbles:true}));b.dispatchEvent(new h.w.Event('drop',{bubbles:true,cancelable:true}));
  // 공통 입력창은 적용하지 않은 값도 보관하되 복원 시 개별 설정에 다시 적용하지 않는다.
  h.change(h.$('global-flow-days'),'20');h.change(h.$('global-weekly-ma-periods'),'120');h.$('global-settings').open=true;
  await new Promise(r=>setTimeout(r,240));assert.ok(storedProfiles(h));
  const expected=settingsCode(h).state;
  const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());await flush();
  assert.deepEqual(settingsCode(restored).state,expected);
  const [rb,ra]=restored.panels();assert.equal(restored.role(rb,'panel-body').hidden,true);
  assert.equal(restored.role(ra,'name').textContent,'Stock 0');assert.equal(restored.role(ra,'weekly-ma-periods').value,'9');
  assert.equal(restored.role(ra,'flow-body').children.length,16);assert.equal(restored.role(ra,'flow-head').querySelectorAll('th').length,8);
  assert.equal(restored.requests.filter(r=>r.url.pathname==='/api/securities').length,1);assert.equal(restored.errors.length,0);
});

test('이름별 프로필을 독립적으로 전환하고 공유 코드는 기존 프로필을 유지하며 추가한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.choose(h.panels()[0],'000001');await flush();
  const first=h.$('profile-select').value,original=settingsCode(h).state;
  h.$('profile-name').value='장기 투자';h.$('profile-new').click();const second=h.$('profile-select').value;
  assert.notEqual(second,first);h.choose(h.panels()[0],'000002');h.change(h.role(h.panels()[0],'flow-unit'),'value');await flush();
  const changed=settingsCode(h).state;h.change(h.$('profile-select'),first);await flush();assert.deepEqual(settingsCode(h).state,original);
  h.change(h.$('profile-select'),second);await flush();assert.deepEqual(settingsCode(h).state,changed);
  const shared=settingsCode(h);h.$('profile-code').value=JSON.stringify(shared);h.$('profile-import').click();await flush();
  assert.equal(h.$('profile-select').options.length,3);assert.equal(h.$('profile-select').selectedOptions[0].textContent,'장기 투자 (2)');
  assert.deepEqual(settingsCode(h).state,changed);h.change(h.$('profile-select'),first);await flush();assert.deepEqual(settingsCode(h).state,original);
  h.w.confirm=()=>true;h.$('profile-delete').click();await flush();assert.equal(h.$('profile-select').options.length,2);
  assert.equal(h.errors.length,0);
});

test('잘못된 설정 코드는 기존 화면과 프로필을 바꾸거나 요청을 보내지 않는다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.choose(h.panels()[0],'000001');await flush();
  const code=settingsCode(h),before=JSON.stringify(code.state),requests=h.requests.length;
  const mutations=[c=>c.version=99,c=>c.state.panels=Array(11).fill(c.state.panels[0]),
    c=>c.state.panels[0].security.ticker='<script>',c=>c.state.layout='100',
    c=>c.state.panels[0].settings.indicators.maPeriods=[2001],c=>c.state.panels[0].settings.indicators.maEnabled='true',
    c=>c.state.panels[0].settings.period={start:'2026-02-30',end:'2026-03-01'},c=>c.state.globalValues['global-mode']='invalid'];
  for(const mutate of mutations) {
    const invalid=JSON.parse(JSON.stringify(code));mutate(invalid);h.$('profile-code').value=JSON.stringify(invalid);h.$('profile-import').click();
    assert.equal(h.$('profile-select').options.length,1);assert.equal(JSON.stringify(settingsCode(h).state),before);assert.equal(h.requests.length,requests);
  }
  h.$('profile-code').value='not json';h.$('profile-import').click();assert.match(h.$('profile-status').textContent,/JSON/);
  assert.equal(h.errors.length,0);
});

test('저장소 오류와 손상된 저장본에서도 차트와 코드 내보내기는 동작한다',async t=>{
  const blocked=await harness({storageUnavailable:true});t.after(()=>blocked.dom.window.close());
  blocked.choose(blocked.panels()[0],'000001');await flush();saveProfiles(blocked);
  assert.equal(settingsCode(blocked).state.panels[0].security.ticker,'000001');assert.equal(blocked.errors.length,0);
  const broken=await harness({storage:'{invalid'});t.after(()=>broken.dom.window.close());
  saveProfiles(broken);assert.equal(storedProfiles(broken),'{invalid');assert.equal(settingsCode(broken).state.panels.length,1);
  assert.equal(broken.errors.length,0);
});

test('닫은 빈 작업공간을 보존하고 다른 탭의 저장본을 덮어쓰지 않는다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.panels()[0].querySelector('[data-remove-panel]').click();
  await new Promise(r=>setTimeout(r,240));const saved=storedProfiles(h);assert.equal(JSON.parse(saved).profiles[0].state.panels.length,0);
  const restored=await harness({storage:saved});t.after(()=>restored.dom.window.close());assert.equal(restored.panels().length,0);
  restored.w.localStorage.setItem('kr-market-viewer.profiles.v1','other-tab');restored.add();saveProfiles(restored);
  assert.equal(storedProfiles(restored),'other-tab');assert.match(restored.$('profile-status').textContent,/다른 탭/);
  assert.equal(settingsCode(restored).state.panels.length,1);assert.equal(restored.errors.length,0);
});

test('불러온 설정의 종목이 목록에 없어도 설정을 유지하며 조회하지 않는다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());const code=settingsCode(h);
  code.state.panels[0].security={ticker:'999999',market:'KOSPI'};
  h.$('profile-code').value=JSON.stringify(code);h.$('profile-import').click();await flush();
  assert.match(h.role(h.panels()[0],'status').textContent,/현재 목록에 없습니다/);
  assert.equal(settingsCode(h).state.panels[0].security.ticker,'999999');assert.equal(h.requests.length,1);
  const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());
  assert.equal(settingsCode(restored).state.panels[0].security.ticker,'999999');assert.equal(restored.requests.length,1);
});

test('복원 중 목록이 늦거나 조회가 진행 중이어도 종목과 설정을 잃지 않는다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.choose(h.panels()[0],'000001');await flush();saveProfiles(h);
  let releaseCatalog;
  const restored=await harness({storage:storedProfiles(h),fetchImpl:async url=>{
    const u=new URL(url),ticker=u.searchParams.get('ticker');
    if(u.pathname==='/api/securities')return new Promise(resolve=>{releaseCatalog=()=>resolve({ok:true,json:async()=>({items:securities,as_of:dates.at(-1)})});});
    return {ok:true,json:async()=>u.pathname==='/api/prices'?pricePayload(ticker):flowPayload(ticker)};
  }});t.after(()=>restored.dom.window.close());
  saveProfiles(restored);assert.equal(settingsCode(restored).state.panels[0].security.ticker,'000001');
  releaseCatalog();await flush();assert.equal(restored.role(restored.panels()[0],'name').textContent,'Stock 0');
  const pending=await harness({storage:storedProfiles(h),deferred:true});t.after(()=>pending.dom.window.close());
  const old=pending.pending.slice();pending.$('profile-name').value='새 사용자';pending.$('profile-new').click();
  pending.choose(pending.panels()[0],'000002');old.forEach(r=>r.resolve());await flush();
  for(let i=0;i<3;i++){pending.pending.forEach(r=>r.resolve());await flush();}
  assert.ok(old.every(r=>r.signal.aborted));assert.equal(pending.role(pending.panels()[0],'name').textContent,'Stock 1');
  assert.equal(settingsCode(pending).state.panels[0].security.ticker,'000002');assert.equal(pending.errors.length,0);
});

test('백테스트 종목별 전략·공통 적용·프로필·설정 코드와 구형 프로필 호환',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.choose(h.panels()[0],'000001');const b=h.add();h.choose(b,'000010');await flush();
  h.panels()[0].querySelector('[data-backtest-panel]').click();
  assert.equal(h.$('view-backtest').hidden,false);assert.equal(h.$('view-charts').hidden,true);
  assert.equal(h.$('bt-targets').children.length,1);h.change(h.$('bt-fast'),'7');
  h.$('bt-opened').click();assert.equal(h.$('bt-targets').children.length,2);
  h.change(h.$('bt-edit'),'1');h.change(h.$('bt-fast'),'9');
  h.change(h.$('bt-edit'),'0');assert.equal(h.$('bt-fast').value,'7');
  h.change(h.$('bt-edit'),'1');assert.equal(h.$('bt-fast').value,'9');
  h.$('bt-export').click();const code=JSON.parse(h.$('bt-code').value);
  assert.equal(code.request.targets[0].settings.strategy.fast,7);assert.equal(code.request.targets[1].settings.strategy.fast,9);
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());
  assert.equal(restored.$('view-backtest').hidden,false);assert.equal(restored.$('bt-targets').children.length,2);
  restored.change(restored.$('bt-edit'),'0');assert.equal(restored.$('bt-fast').value,'7');
  restored.$('bt-apply-all').click();restored.change(restored.$('bt-edit'),'1');assert.equal(restored.$('bt-fast').value,'7');
  const before=restored.$('bt-targets').textContent;restored.$('bt-code').value='{"format":"kr-backtest","version":1,"request":{"targets":[{"ticker":"<script>"}]}}';restored.$('bt-import').click();assert.equal(restored.$('bt-targets').textContent,before);
  restored.$('bt-code').value=JSON.stringify(code);restored.$('bt-import').click();restored.change(restored.$('bt-edit'),'1');assert.equal(restored.$('bt-fast').value,'9');
  assert.equal(h.errors.length,0);assert.equal(restored.errors.length,0);
});

test('매수·매도 지표와 분할 조건을 독립 편집하고 이전 코드와 프로필을 복원한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());
  h.$('tab-backtest').click();h.$('bt-search').value='000001';
  h.$('bt-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));h.$('bt-matches').querySelector('button').click();
  h.$('bt-export').click();const old=JSON.parse(h.$('bt-code').value);
  for(const s of [old.request.settings.strategy,old.request.targets[0].settings.strategy]){
    for(const k of Object.keys(s)) if(k.startsWith('sell_')) delete s[k];
    Object.assign(s,{kind:'price_ma',period:80,method:'ema'});
  }
  h.$('bt-code').value=JSON.stringify(old);h.$('bt-import').click();h.change(h.$('bt-edit'),'0');
  assert.equal(h.$('bt-sell_period').value,'80');
  h.change(h.$('bt-kind'),'rsi');h.change(h.$('bt-trigger'),'level');h.change(h.$('bt-lower'),'30');
  h.$('bt-buy-split').click();h.change(h.$('bt-buy-days'),'3');
  assert.equal(h.$('bt-sell_kind').value,'price_ma');assert.equal(h.$('bt-sell_trigger').value,'cross');
  assert.equal(h.$('bt-sell-split').closest('.bt-controls').hidden,true);
  h.change(h.$('bt-sell_timeframe'),'weekly');h.$('bt-export').click();
  const expected=JSON.parse(h.$('bt-code').value).request.targets[0].settings.strategy;
  assert.equal(expected.timeframe,'daily');assert.equal(expected.sell_timeframe,'weekly');
  assert.ok(expected.buyRule.split);assert.equal(expected.sellRule.split,false);
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());
  restored.change(restored.$('bt-edit'),'0');restored.$('bt-export').click();
  assert.deepEqual(JSON.parse(restored.$('bt-code').value).request.targets[0].settings.strategy,expected);
});

test('자동 탐색 추천값은 실제 종목 전략 기준이며 명시적으로만 적용되고 저장된다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.$('tab-backtest').click();
  h.$('bt-search').value='000001';h.$('bt-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));h.$('bt-matches').querySelector('button').click();
  h.change(h.$('bt-timeframe'),'weekly');h.change(h.$('bt-end'),'2024-02-29');h.change(h.$('bt-start'),'2023-01-02');
  h.change(h.$('bt-min_trades'),'7');h.change(h.$('bt-max_mdd'),'25');h.change(h.$('bt-buy_fee'),'0.1');h.change(h.$('bt-cutoff'),'2023-12-01');
  h.change(h.$('bt-edit'),'common');h.change(h.$('bt-kind'),'rsi');
  assert.match(h.$('bt-search-plan').textContent,/주간/);assert.match(h.$('bt-search-plan').textContent,/공통 기본 설정과 다릅니다/);
  assert.match(h.$('bt-preset-description').textContent,/10년/);assert.equal(h.$('bt-start').value,'2023-01-02');
  h.$('bt-preset').click();assert.equal(h.$('bt-start').value,'2014-02-28');assert.equal(h.$('bt-cutoff').value,'');
  assert.equal(h.$('bt-range-slow-max').value,'120');assert.equal(h.$('bt-min_trades').value,'7');assert.equal(h.$('bt-max_mdd').value,'25');assert.equal(h.$('bt-buy_fee').value,'0.1');
  assert.equal(h.$('bt-range-rsi_period-min').closest('label').hidden,true);assert.equal(h.$('bt-range-fast-min').closest('label').hidden,false);
  h.$('bt-export').click();const code=JSON.parse(h.$('bt-code').value);assert.equal(code.request.targets[0].settings.strategy.timeframe,'weekly');assert.equal(code.request.settings.strategy.kind,'rsi');
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());assert.equal(restored.$('bt-start').value,'2014-02-28');assert.equal(restored.$('bt-min_trades').value,'7');
  h.change(h.$('bt-edit'),'0');h.change(h.$('bt-kind'),'rsi');h.$('bt-preset').click();assert.equal(h.$('bt-start').value,'2021-02-28');assert.equal(h.$('bt-range-fast-min').closest('label').hidden,true);
  assert.match(h.$('bt-search-plan').textContent,/RSI/);assert.equal(h.requests.filter(x=>x.url.pathname==='/api/backtests').length,0);assert.equal(h.errors.length,0);
});

test('자동 탐색 후보가 없어도 진단과 기존 설정·단순 보유 비교를 표시한다',async t=>{
  const metric={return_pct:12,mdd_pct:8,closed_trades:2};
  const result={mode:'optimize',note:'평가 결과로 재선정하지 않았습니다.',data:{ticker:'000001',market:'KOSPI'},split:{training:['2025-01-01','2025-08-01'],evaluation:['2025-08-04','2025-12-31']},trials:200,accepted:0,candidates:[],failures:{'최소 청산 거래 수 미달':200},diagnostics:{training_sessions:140,evaluation_sessions:60,unique_settings:150,simulated:200,zero_trade_trials:40,closed_trades_min:0,closed_trades_max:2},default_training:{metrics:metric},default_evaluation:{metrics:{...metric,return_pct:-3}},benchmarks:{training:{metrics:metric},evaluation:{metrics:metric}}};
  const h=await harness({Worker:class {
    postMessage(spec){result.request=spec;queueMicrotask(()=>this.onmessage({data:{result}}));}
    terminate(){}
  }});t.after(()=>h.dom.window.close());
  h.$('tab-backtest').click();h.$('bt-search').value='000001';h.$('bt-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));h.$('bt-matches').querySelector('button').click();h.$('bt-optimize').click();await flush();
  const text=h.$('bt-results').textContent;assert.match(text,/실제 청산 횟수 0~2회/);assert.match(text,/거래가 없었던 시도 40회/);assert.match(text,/입력한 종목 설정/);assert.match(text,/단순 보유/);assert.match(text,/-3%/);assert.equal(h.$('bt-min_trades').value,'5');
  [...h.$('bt-results').querySelectorAll('button')].find(b=>b.textContent==='탐색 범위·제외 조건 보기').click();assert.equal(h.$('bt-opt-options').open,true);assert.equal(h.w.document.activeElement,h.$('bt-min_trades'));assert.equal(h.errors.length,0);
  const detail=profit=>({start:'2025-01-01',end:'2025-12-31',settings:result.request.targets[0].settings,metrics:{...metric,return_pct:profit},data:result.data,assumptions:[],curve:[{date:'2025-01-01',equity:100,drawdown:0,close:100},{date:'2025-12-31',equity:100+profit,drawdown:0,close:100}],trades:[],monthly:[],orders:[],benchmark:{metrics:metric,curve:[{date:'2025-01-01',equity:100},{date:'2025-12-31',equity:112}]}});
  result.accepted=1;result.candidates=[{rank:1,settings:result.request.targets[0].settings,training:detail(20),evaluation:detail(-10),sensitivity:[]}];
  h.$('bt-optimize').click();await flush();assert.match(h.$('bt-results').textContent,/탐색 구간은 수익이지만 미사용 평가 구간에서는 손실/);assert.match(h.$('bt-results').textContent,/평가 수익률이 입력한 종목 설정보다 낮습니다/);assert.match(h.$('bt-results').textContent,/평가 수익률이 단순 보유보다 낮습니다/);assert.equal(h.errors.length,0);
});

test('백테스트 제출 중 취소하면 늦은 작업을 취소하고 결과를 표시하지 않는다',async t=>{
  let resolveSubmit,terminations=0;
  const h=await harness({Worker:class {
    postMessage(){resolveSubmit=()=>this.onmessage({data:{error:'늦은 응답'}});}
    terminate(){terminations++;}
  }});t.after(()=>h.dom.window.close());
  h.$('tab-backtest').click();h.$('bt-search').value='000001';h.$('bt-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));h.$('bt-matches').querySelector('button').click();h.$('bt-run').click();await flush();
  assert.equal(h.$('bt-cancel').disabled,false);h.$('bt-cancel').click();resolveSubmit();await flush();
  assert.equal(terminations,1);assert.match(h.$('bt-status').textContent,/취소/);assert.ok(!h.requests.some(r=>r.url.pathname.startsWith('/api/backtests')));assert.equal(h.$('bt-results').children.length,0);assert.equal(h.$('bt-run').disabled,false);
});

test('live backtest: 주식·ETF 성과와 TPE 후보 표시·수동 재현·코드 불러오기', {skip:!process.env.VIEWER_LIVE_URL},async t=>{
  const base=process.env.VIEWER_LIVE_URL;let latest=null;
  const {Worker:Thread}=require('node:worker_threads');
  const {pathToFileURL}=require('node:url');
  const workerURL=pathToFileURL(path.join(root,'web/backtest-worker.js')).href;
  class BrowserWorker {
    postMessage(spec){
      const source=`const {parentPort,workerData}=require('node:worker_threads');
        const fetchAbsolute=globalThis.fetch;
        globalThis.fetch=url=>fetchAbsolute(new URL(url,workerData.base));
        globalThis.self={postMessage:data=>parentPort.postMessage(data)};
        import(workerData.workerURL).then(()=>self.onmessage({data:workerData.spec}));`;
      this.thread=new Thread(source,{eval:true,workerData:{spec,workerURL,base}});
      this.thread.on('message',data=>{if(data.result) latest=data.result;this.onmessage({data});});
      this.thread.on('error',()=>this.onerror());
    }
    terminate(){this.thread?.terminate();}
  }
  const h=await harness({Worker:BrowserWorker,fetchImpl:url=>{const u=new URL(url);return fetch(base+u.pathname+u.search);}});t.after(()=>h.dom.window.close());
  async function until(check){const end=Date.now()+30000;while(!check()){assert.ok(Date.now()<end,h.$('bt-status').textContent);await new Promise(r=>setTimeout(r,25));}}
  await until(()=>!h.role(h.panels()[0],'search').disabled);h.$('tab-backtest').click();
  const add=ticker=>{h.$('bt-search').value=ticker;h.$('bt-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));h.$('bt-matches').querySelector('button').click();};add('005930');add('069500');
  h.change(h.$('bt-start'),'2026-01-02');h.change(h.$('bt-edit'),'common');h.change(h.$('bt-fast'),'5');h.change(h.$('bt-slow'),'20');h.$('bt-apply-all').click();h.$('bt-run').click();
  await until(()=>latest?.mode==='backtest'&&!h.$('bt-run').disabled);assert.equal(latest.items.length,2);assert.ok(latest.items.every(x=>x.result),JSON.stringify(latest.items.map(x=>x.error)));assert.ok(h.$('bt-results').querySelectorAll('svg').length>=3);
  h.$('bt-targets').querySelector('button').click();h.change(h.$('bt-trials'),'50');h.change(h.$('bt-count'),'3');h.change(h.$('bt-min_trades'),'1');h.change(h.$('bt-range-fast-min'),'3');h.change(h.$('bt-range-fast-max'),'15');h.change(h.$('bt-range-slow-min'),'20');h.change(h.$('bt-range-slow-max'),'40');h.$('bt-optimize').click();
  await until(()=>latest?.mode==='optimize'&&!h.$('bt-run').disabled);assert.ok(latest.candidates.length>0);assert.match(h.$('bt-results').textContent,/미사용 평가 구간/);
  const candidate=latest.candidates[0];[...h.$('bt-results').querySelectorAll('button')].find(b=>b.textContent==='전략 코드 만들기').click();const code=JSON.parse(h.$('bt-code').value);assert.equal(code.provenance.optimizer,latest.optimizer);
  const posted={...code.request,settings:candidate.training.settings,targets:[{ticker:'069500',market:'ETF',settings:candidate.training.settings}]};const submit=await fetch(base+'/api/backtests',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(posted)}).then(r=>r.json());let manual;
  for(let i=0;i<100;i++){const r=await fetch(base+'/api/backtests/'+submit.id).then(r=>r.json());if(r.status==='completed'){manual=r.result;break;}assert.notEqual(r.status,'failed',r.error);await new Promise(r=>setTimeout(r,50));}
  assert.deepEqual(manual.items[0].result.metrics,candidate.training.metrics);
  h.$('bt-import').click();assert.equal(h.$('bt-fast').value,String(candidate.settings.strategy.fast));assert.equal(h.errors.length,0);
});

test('도움말 검색·목차·키보드 닫기와 포커스 복원은 화면 설정을 유지한다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());h.choose(h.panels()[0],'000001');await flush();
  const before=settingsCode(h).state,count=h.requests.length;
  h.$('open-help').focus();h.$('open-help').click();assert.equal(h.$('viewer-help').open,true);assert.equal(h.$('help-article-title').textContent,'처음 오셨나요?');assert.equal(h.w.document.activeElement,h.$('help-close'));
  h.$('help-search').value='슬리피지';h.$('help-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));assert.ok(h.$('help-topics').querySelector('[data-topic="bt-costs"]'));
  h.$('help-topics').querySelector('[data-topic="bt-costs"]').click();assert.match(h.$('help-article').textContent,/150원/);assert.match(h.$('help-article').textContent,/10,010원/);
  h.$('help-search').value='없는검색어qwerty';h.$('help-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));assert.match(h.$('help-article').textContent,/일치하는 설명이 없습니다/);
  h.$('help-reset').click();assert.equal(h.$('help-topics').querySelectorAll('button').length,18);
  assert.ok(h.$('help-topics').querySelector('[data-topic="screener"]'));
  assert.ok(h.$('help-topics').querySelector('[data-topic="bt-levels"]'));
  h.$('help-close').focus();h.$('viewer-help').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));assert.equal(h.w.document.activeElement,h.$('help-article'));
  h.$('viewer-help').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));assert.equal(h.w.document.activeElement,h.$('help-close'));
  h.$('viewer-help').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));assert.equal(h.$('viewer-help').open,false);assert.equal(h.w.document.activeElement,h.$('open-help'));assert.equal(h.w.document.body.style.overflow,'');
  assert.deepEqual(settingsCode(h).state,before);assert.equal(h.requests.length,count);assert.equal(h.errors.length,0);
});

test('기능별 도움말은 해당 문서로 바로 열리고 백테스트 입력·작업을 바꾸지 않는다',async t=>{
  const h=await harness();t.after(()=>h.dom.window.close());
  h.$('tab-etf-search').click();h.$('open-help').click();assert.equal(h.$('help-article-title').textContent,'ETF 구성종목 검색 · 간단 사용법');h.$('help-close').click();
  h.$('tab-backtest').click();h.change(h.$('bt-initial'),'25000000');h.change(h.$('bt-trials'),'350');const count=h.requests.length;
  h.$('view-backtest').querySelector('[data-help-topic="bt-optimize"]').click();assert.equal(h.$('help-article-title').textContent,'자동 탐색 처음 실행하기');assert.match(h.$('help-article').textContent,/200회/);assert.equal(h.$('view-backtest').hidden,false);
  h.$('help-topics').querySelector('[data-topic="bt-search-settings"]').click();assert.match(h.$('help-article').textContent,/50~1,000회/);
  h.$('help-close').click();assert.equal(h.$('bt-initial').value,'25000000');assert.equal(h.$('bt-trials').value,'350');assert.equal(h.requests.length,count);
  h.$('open-help').click();assert.equal(h.$('help-article-title').textContent,'백테스트 처음 실행하기');assert.equal(h.errors.length,0);
});

test('투자자 포트폴리오 전체 결과 정렬·정확한 금액·페이지·기관 선택·프로필 저장',async t=>{
  const h=await harness({fetchImpl:async(url)=>{const u=new URL(url);return {ok:true,json:async()=>u.pathname==='/api/securities'?{items:securities,as_of:dates.at(-1)}:u.pathname==='/api/investor-flow-status'?{markets:[{market:'KOSPI',first_date:'2026-01-02',last_date:'2026-10-12'}]}:u.pathname==='/api/investor-portfolio'?portfolioPayload():u.pathname==='/api/prices'?pricePayload('000001'):flowPayload('000001')};}});t.after(()=>h.dom.window.close());
  h.$('tab-charts').dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));await flush();assert.equal(h.$('view-investor-portfolio').hidden,false);assert.equal(h.$('ip-start').value,'2025-10-12');
  h.$('ip-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.$('ip-body').children.length,100);assert.match(h.$('ip-totals').textContent,/205개/);assert.match(h.$('ip-body').firstChild.textContent,/000204/);
  assert.match(h.$('ip-body').firstChild.textContent,/9,007,199,254,741,196/);h.$('ip-next').click();assert.equal(h.$('ip-page').textContent,'2 / 3페이지 · 100개씩 표시');
  h.change(h.$('ip-sort'),'net_asc');assert.match(h.$('ip-body').firstChild.textContent,/000205/);assert.match(h.$('ip-body').firstChild.textContent,/-796/);assert.match(h.$('ip-page').textContent,/1 \/ 3/);
  h.change(h.$('ip-filter'),'negative');assert.equal(h.$('ip-body').children.length,1);h.change(h.$('ip-unit'),'volume');assert.match(h.$('ip-body').textContent,/-795/);
  assert.equal(h.requests.filter(r=>r.url.pathname==='/api/investor-portfolio').length,1);
  h.change(h.$('ip-investor'),'custom');assert.equal(h.$('ip-results').hidden,true);assert.equal(h.$('ip-institutions').hidden,false);
  h.$('ip-institutions').querySelectorAll('input').forEach(n=>n.checked=['1000','6000'].includes(n.value));h.$('ip-institutions').querySelector('input').dispatchEvent(new h.w.Event('change',{bubbles:true}));
  h.$('ip-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();const url=h.requests.filter(r=>r.url.pathname==='/api/investor-portfolio').at(-1).url;assert.equal(url.searchParams.get('institutions'),'1000,6000');assert.equal(url.searchParams.get('investor'),'custom');
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());assert.equal(restored.$('view-investor-portfolio').hidden,false);assert.equal(restored.$('ip-sort').value,'net_asc');assert.equal(restored.$('ip-investor').value,'custom');assert.equal(restored.$('ip-institutions').querySelectorAll('input:checked').length,2);assert.equal(h.errors.length,0);
});

test('포트폴리오 원형 그래프는 전체 금액을 분모로 양쪽 상위 N과 기타를 정확히 합산한다',async t=>{
  const payload=portfolioPayload(),scale=9007199254740993n;
  payload.items=[60,30,10,-40,-30,-20,-10,0,null].map((v,i)=>({...payload.items[i],net_value:v==null?null:String(BigInt(v)*scale),net_volume:String(-i)}));
  const h=await harness({fetchImpl:async url=>{const u=new URL(url);return {ok:true,json:async()=>u.pathname==='/api/securities'?{items:securities,as_of:dates.at(-1)}:u.pathname==='/api/investor-flow-status'?{markets:[{market:'KOSPI',first_date:payload.start,last_date:payload.end}]}:payload};}});t.after(()=>h.dom.window.close());
  h.$('tab-investor-portfolio').click();await flush();h.$('ip-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();h.change(h.$('ip-topN'),'2');
  for(const side of ['buy','sell']){const host=h.$('ip-'+side+'-pie'),entries=[...host.querySelectorAll('li')];assert.equal(host.dataset.total,String(100n*scale));assert.equal(entries.length,3);assert.equal(entries.reduce((sum,li)=>sum+BigInt(li.dataset.amount),0n),100n*scale);assert.equal(entries.at(-1).dataset.other,'true');}
  assert.match(h.$('ip-buy-pie').textContent,/60\.00%/);assert.match(h.$('ip-buy-pie').textContent,/기타 \(1종목\)/);assert.match(h.$('ip-sell-pie').textContent,/기타 \(2종목\)/);assert.equal(h.$('ip-sell-pie').querySelectorAll('li')[2].dataset.amount,String(30n*scale));
  const before=h.$('ip-buy-pie').innerHTML;h.change(h.$('ip-unit'),'volume');h.change(h.$('ip-filter'),'negative');h.$('ip-search').value='없는종목';h.$('ip-search').dispatchEvent(new h.w.Event('input',{bubbles:true}));assert.equal(h.$('ip-buy-pie').innerHTML,before);
  saveProfiles(h);const restored=await harness({storage:storedProfiles(h)});t.after(()=>restored.dom.window.close());assert.equal(restored.$('ip-topN').value,'2');
  h.change(h.$('ip-topN'),'0');assert.match(h.$('ip-status').textContent,/1~100/);assert.equal(h.$('ip-buy-pie').innerHTML,before);h.change(h.$('ip-topN'),'100');assert.equal(h.$('ip-buy-pie').querySelectorAll('li').length,3);assert.equal(h.$('ip-buy-pie').querySelector('[data-other="true"]'),null);
  payload.items=payload.items.filter(r=>r.net_value==null||BigInt(r.net_value)>=0n);h.$('ip-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.$('ip-sell-pie').dataset.total,'0');assert.match(h.$('ip-sell-pie').textContent,/순매도 금액이 없습니다/);assert.doesNotMatch(h.$('ip-sell-pie').innerHTML,/NaN|Infinity/);assert.equal(h.errors.length,0);
});

test('투자자 포트폴리오는 변경 전 늦은 응답을 버린다',async t=>{
  let release;
  const h=await harness({fetchImpl:async url=>{const u=new URL(url);if(u.pathname==='/api/investor-portfolio')return new Promise(resolve=>{release=()=>resolve({ok:true,json:async()=>portfolioPayload()});});return {ok:true,json:async()=>u.pathname==='/api/securities'?{items:securities,as_of:dates.at(-1)}:{markets:[{market:'KOSPI',first_date:'2026-01-02',last_date:'2026-10-12'}]}};}});t.after(()=>h.dom.window.close());h.$('tab-investor-portfolio').click();await flush();h.$('ip-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();h.change(h.$('ip-investor'),'7050');release();await flush();assert.equal(h.$('ip-results').hidden,true);assert.equal(h.$('ip-submit').disabled,false);assert.match(h.$('ip-status').textContent,/조건이 바뀌었습니다/);assert.equal(h.errors.length,0);
});

test('live 투자자 포트폴리오: 전체 종목 합산·정렬·개별 수급과 일치', {skip:!process.env.VIEWER_LIVE_URL},async t=>{
  const base=process.env.VIEWER_LIVE_URL;let result;
  const h=await harness({fetchImpl:async(url,options)=>{const u=new URL(url),r=await fetch(base+u.pathname+u.search,options);if(u.pathname==='/api/investor-portfolio')result=await r.clone().json();return r;}});t.after(()=>h.dom.window.close());
  h.$('tab-investor-portfolio').click();const until=async check=>{const end=Date.now()+30000;while(!check()){assert.ok(Date.now()<end,h.$('ip-status').textContent);await new Promise(r=>setTimeout(r,30));}};await until(()=>h.$('ip-end').value);h.change(h.$('ip-start'),'2026-01-01');h.$('ip-form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await until(()=>!h.$('ip-results').hidden);assert.ok(result.items.length>1000);
  const samsung=result.items.find(r=>r.ticker==='005930'&&r.market==='KOSPI');const detail=await fetch(base+'/api/investor-flows?'+new URLSearchParams({ticker:'005930',market:'KOSPI',investor:'8000',start:result.start,end:result.end})).then(r=>r.json());assert.equal(samsung.net_value,detail.items.reduce((sum,r)=>sum+BigInt(r.net_value),0n).toString());
  h.change(h.$('ip-sort'),'net_asc');const worst=result.items.reduce((a,b)=>BigInt(a.net_value)<BigInt(b.net_value)?a:b);assert.match(h.$('ip-body').firstChild.textContent,new RegExp(worst.ticker));assert.equal(h.errors.length,0);
});

test('live local server: ten stocks, static assets and actual stored prices/flows', {skip:!process.env.VIEWER_LIVE_URL}, async t=>{
  const base=process.env.VIEWER_LIVE_URL;
  const h=await harness({fetchImpl:(url,options)=>fetch(base+new URL(url).pathname+new URL(url).search,options)});
  t.after(()=>h.dom.window.close());
  async function until(check){const deadline=Date.now()+45000;while(!check()){assert.ok(Date.now()<deadline,'live response timeout: '+h.panels().map(p=>h.role(p,'status').textContent+' / '+h.role(p,'flow-state').textContent).join('; '));await new Promise(r=>setTimeout(r,25));}}
  await until(()=>!h.role(h.panels()[0],'search').disabled);
  for(const file of ['viewer-help.js','viewer-help.css','backtest.js','backtest.css','price-viewer.css','price-panel.js','viewer-profiles.js','etf-search.js','price-viewer.js','etf-analysis.js','investor-flows.js','investor-portfolio.js','indicators.js']){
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

test('live 조건검색 자료를 조회하고 현재 조건으로 종목 알림을 등록한다', {skip:!process.env.VIEWER_LIVE_URL},async t=>{
  const base=process.env.VIEWER_LIVE_URL;
  const h=await harness({fetchImpl:url=>{const u=new URL(url);return fetch(base+u.pathname+u.search);}});
  t.after(()=>h.dom.window.close());
  h.$('tab-screener').click();
  const deadline=Date.now()+30000;
  while(!h.$('sc-stocks').children.length){
    assert.ok(Date.now()<deadline,h.$('sc-source').textContent);
    await new Promise(r=>setTimeout(r,50));
  }
  const payload=await (await fetch(base+'/api/screener')).json();
  h.$('sc-search').click();await flush();
  h.$('sc-results').querySelector('[data-sort="market_cap"]').click();
  const caps=payload.items.filter(s=>s.per>0&&s.per<=10&&s.market_cap!=null).map(s=>BigInt(s.market_cap));
  caps.sort((a,b)=>a>b?-1:a<b?1:0);
  const displayed=[...h.$('sc-results').querySelectorAll('tbody tr')].map(r=>r.cells[2].textContent);
  assert.deepEqual(displayed.slice(0,caps.length),caps.slice(0,50).map(v=>v.toLocaleString('ko-KR')));
  h.$('sc-add').click();
  h.change(h.$('sc-rules').lastElementChild.querySelector('select'),'ma_gap');
  h.$('sc-search').click();await flush();
  const count=payload.items.filter(s=>s.per>0&&s.per<=10&&s.sma120>0&&s.close>=s.sma120).length;
  assert.ok(h.$('sc-status').textContent.includes('일치 '+count.toLocaleString()+'종목'));
  const s=payload.items[0];
  h.$('sc-ticker').value=s.ticker;h.$('sc-save').click();await flush();
  assert.ok(h.$('sc-watches').textContent.includes(s.ticker));
  assert.deepEqual(h.errors,[]);
});

test('live local ETF: 실제 두 날짜의 구성종목 조회와 비교', {skip:!process.env.VIEWER_LIVE_URL},async t=>{
  const base=process.env.VIEWER_LIVE_URL;
  let holdingsResponse=null;
  const h=await harness({fetchImpl:async(url,options)=>{
    const parsed=new URL(url),response=await fetch(base+parsed.pathname+parsed.search,options);
    if(parsed.pathname==='/api/etf-holdings')holdingsResponse=await response.clone().json();
    return response;
  }});t.after(()=>h.dom.window.close());
  async function until(check){const deadline=Date.now()+30000;while(!check()){assert.ok(Date.now()<deadline,'ETF 응답 시간 초과');await new Promise(r=>setTimeout(r,25));}}
  const p=h.panels()[0];await until(()=>!h.role(p,'search').disabled);h.choose(p,'069500');
  await until(()=>!h.role(p,'etf-result').hidden);assert.ok(holdingsResponse.items.length>0);
  assert.equal(h.role(p,'etf-body').children.length,holdingsResponse.items.length);
  assert.equal(h.role(p,'flow-result').hidden,true);assert.match(h.role(p,'etf-body').textContent,/삼성전자/);
  h.role(p,'etf-changes-only').checked=false;h.role(p,'etf-changes-only').dispatchEvent(new h.w.Event('change',{bubbles:true}));
  h.change(h.role(p,'etf-mode'),'compare');h.role(p,'etf-start').value='2026-01-02';h.role(p,'etf-end').value='2026-01-05';h.role(p,'etf-apply').click();
  await until(()=>!h.role(p,'etf-result').hidden);assert.match(h.role(p,'flow-asof').textContent,/2026-01-02 ↔ 2026-01-05/);
  assert.ok(holdingsResponse.comparison.available);
  assert.equal(h.role(p,'etf-body').children.length,holdingsResponse.comparison.items.length);assert.equal(h.errors.length,0);
  h.role(p,'etf-end').value='2026-01-30';h.role(p,'etf-tab-history').click();await until(()=>!h.role(p,'etf-result').hidden);
  assert.ok(holdingsResponse.history.compared_intervals>0);assert.ok(holdingsResponse.history.items.length>0);
  assert.equal(h.role(p,'etf-body').children.length,holdingsResponse.history.items.length);
  const details=h.role(p,'etf-body').querySelector('details');details.open=true;details.dispatchEvent(new h.w.Event('toggle'));
  await until(()=>!!details.querySelector('.etf-trend-table'));
  assert.ok(holdingsResponse.series.length>0);assert.equal(h.errors.length,0);
});

test('live local ETF search: 실제 최신 구성 검색과 차트 연결', {skip:!process.env.VIEWER_LIVE_URL},async t=>{
  const base=process.env.VIEWER_LIVE_URL;
  const h=await harness({fetchImpl:(url,options)=>fetch(base+new URL(url).pathname+new URL(url).search,options)});t.after(()=>h.dom.window.close());
  async function until(check){const deadline=Date.now()+30000;while(!check()){assert.ok(Date.now()<deadline,'실제 ETF 검색 시간 초과: '+h.$('etf-search-status').textContent);await new Promise(r=>setTimeout(r,25));}}
  await until(()=>!h.role(h.panels()[0],'search').disabled);
  h.$('etf-search-query').value='005930 AND 000660';h.$('tab-etf-search').click();await until(()=>!h.$('etf-search-results').hidden);
  assert.ok(h.$('etf-search-body').querySelector('[data-open-etf]'));assert.match(h.$('etf-search-body').textContent,/삼성전자/);
  const ticker=h.$('etf-search-body').querySelector('[data-open-etf]').dataset.openEtf;
  h.$('etf-search-body').querySelector('[data-open-etf]').click();await until(()=>!h.role(h.panels()[0],'etf-result').hidden);
  assert.equal(h.$('view-charts').hidden,false);assert.equal(settingsCode(h).state.panels[0].security.ticker,ticker);assert.equal(h.errors.length,0);
});
