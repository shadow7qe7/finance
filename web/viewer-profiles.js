/* Versioned preferences only: imported text is parsed as data, never executed. */
window.createViewerProfiles = function (options) {
  'use strict';
  const {capture,restore}=options;
  const $=id=>document.getElementById(id),key='kr-market-viewer.profiles.v1';
  const maxCode=500000,maxProfiles=20;
  const fields=[...$('global-settings').querySelectorAll('input,select')].map(node=>({node,
    key:node.id || (node.dataset.indicatorKey?'indicator:'+node.dataset.indicatorKey:'investor:'+node.value)}));
  const message=text=>{$('profile-status').textContent=text;};
  const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
  const requireValue=(condition,text)=>{if(!condition)throw Error(text);};
  const oneOf=(value,values,label)=>{requireValue(values.includes(value),label+' 값이 올바르지 않습니다.');return value;};
  const bool=value=>{requireValue(typeof value==='boolean','표시 설정은 true 또는 false여야 합니다.');return value;};
  const validDate=value=>typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value+'T00:00:00Z')) && new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  function validateState(value) {
    requireValue(object(value),'화면 설정 형식이 올바르지 않습니다.');
    const layout=oneOf(value.layout,['auto',...Array.from({length:10},(_,i)=>String(i+1))],'배치');
    requireValue(Array.isArray(value.panels)&&value.panels.length<=10,'차트는 최대 10개까지 불러올 수 있습니다.');
    requireValue(object(value.globalValues),'공통 설정 형식이 올바르지 않습니다.');
    const globalValues={};
    for(const {node,key} of fields) {
      const field=key==='global-detail-position'&&value.globalValues[key]===undefined?'':value.globalValues[key];
      if(node.type==='checkbox')globalValues[key]=bool(field);
      else {
        requireValue(typeof field==='string'&&field.length<=200,'공통 설정 입력값이 올바르지 않습니다.');
        if(node.tagName==='SELECT')oneOf(field,[...node.options].map(o=>o.value),'공통 설정');
        globalValues[key]=field;
      }
    }
    const panels=value.panels.map(panel=>{
      requireValue(object(panel)&&object(panel.settings),'차트 설정 형식이 올바르지 않습니다.');
      let security=null;
      if(panel.security!==null) {
        requireValue(object(panel.security)&&typeof panel.security.ticker==='string'&&/^[0-9A-Z]{6}$/.test(panel.security.ticker),'종목 코드가 올바르지 않습니다.');
        security={ticker:panel.security.ticker,market:oneOf(panel.security.market,['KOSPI','KOSDAQ','ETF'],'시장')};
      }
      const s=panel.settings;
      requireValue(object(s.period),'기간 설정이 올바르지 않습니다.');
      let period;
      if('months' in s.period)period={months:oneOf(s.period.months,[0,1,3,12],'조회 기간')};
      else {
        requireValue(validDate(s.period.start)&&validDate(s.period.end)&&s.period.start<=s.period.end,'조회 날짜가 올바르지 않습니다.');
        period={start:s.period.start,end:s.period.end};
      }
      requireValue(object(s.indicators),'보조지표 설정이 올바르지 않습니다.');
      const indicators={};
      for(const [name,defaultValue] of Object.entries(MarketIndicators.defaults)) {
        const input=s.indicators[name];
        if(Array.isArray(defaultValue))requireValue(Array.isArray(input)&&input.length<=4&&input.every(Number.isInteger),'이평 기간 설정이 올바르지 않습니다.');
        else requireValue(typeof input===typeof defaultValue,'보조지표 값의 형식이 올바르지 않습니다.');
        indicators[name]=input;
      }
      const codes=['8000','foreign_total','7050','1000','2000','3000','3100','4000','5000','6000'];
      requireValue(Array.isArray(s.investors)&&s.investors.length<=codes.length&&s.investors.every(code=>codes.includes(code)),'투자자 분류가 올바르지 않습니다.');
      const sourceETF=s.etf===undefined?{mode:'date',date:'',start:'',end:'',changesOnly:true}:s.etf;
      requireValue(object(sourceETF),'ETF 설정 형식이 올바르지 않습니다.');
      const etf={mode:oneOf(sourceETF.mode,['date','compare','history'],'ETF 보기'),changesOnly:bool(sourceETF.changesOnly),
        filter:oneOf(sourceETF.filter===undefined?'all':sourceETF.filter,['all','added','removed','increased','decreased'],'ETF 변동 필터')};
      for(const key of ['date','start','end']){requireValue(sourceETF[key]===''||validDate(sourceETF[key]),'ETF 조회 날짜가 올바르지 않습니다.');etf[key]=sourceETF[key];}
      requireValue(etf.mode==='date'||(etf.start&&etf.end&&etf.start<=etf.end),'ETF 비교 기간이 올바르지 않습니다.');
      const sourceLayout=s.detailLayout===undefined?{position:'bottom',bottomSize:35,rightSize:40,height:1100}:s.detailLayout;
      requireValue(object(sourceLayout),'매매현황·구성종목 배치 형식이 올바르지 않습니다.');
      const detailLayout={position:oneOf(sourceLayout.position,['bottom','right'],'매매현황·구성종목 위치')};
      for(const key of ['bottomSize','rightSize']) {
        requireValue(Number.isInteger(sourceLayout[key])&&sourceLayout[key]>=20&&sourceLayout[key]<=70,'표 영역 크기는 20~70%여야 합니다.');
        detailLayout[key]=sourceLayout[key];
      }
      requireValue(Number.isInteger(sourceLayout.height)&&sourceLayout.height>=600&&sourceLayout.height<=1800&&sourceLayout.height%20===0,'전체 창 높이는 600~1,800px 범위에서 20px 단위여야 합니다.');
      detailLayout.height=sourceLayout.height;
      return {security,visible:bool(panel.visible),settingsOpen:bool(panel.settingsOpen),dailyOpen:bool(panel.dailyOpen),
        settings:{basis:oneOf(s.basis,['raw','adjusted'],'가격 기준'),chartMode:oneOf(s.chartMode,['line','candle'],'차트 종류'),period,
          indicators:MarketIndicators.normalize(indicators),flowDays:oneOf(s.flowDays,[5,10,15,20],'수급 기간'),
          flowSide:oneOf(s.flowSide,['net','buy','sell'],'매매 구분'),flowUnit:oneOf(s.flowUnit,['value','volume'],'수급 단위'),investors:[...new Set(s.investors)],etf,detailLayout}};
    });
    const activeTab=oneOf(value.activeTab===undefined?'charts':value.activeTab,['charts','etf-search','backtest','screener','investor-portfolio'],'화면 탭');
    const backtest=window.BacktestSettings.validate(value.backtest);
    const etfQuery=value.etfQuery===undefined?'':value.etfQuery;
    requireValue(typeof etfQuery==='string'&&etfQuery.length<=500,'ETF 검색식은 500자 이하로 입력하세요.');
    const etfSort=oneOf(value.etfSort===undefined?'weight_desc':value.etfSort,['weight_desc','weight_asc','ticker'],'ETF 정렬');
    const etfWeightTerm=value.etfWeightTerm===undefined?'':value.etfWeightTerm;
    requireValue(typeof etfWeightTerm==='string'&&etfWeightTerm.length<=100,'ETF 비중 기준은 100자 이하로 입력하세요.');
    return {layout,globalValues,globalOpen:bool(value.globalOpen),panels,activeTab,etfQuery,etfSort,etfWeightTerm,backtest,portfolio:window.InvestorPortfolioSettings.validate(value.portfolio)};
  }
  function captureGlobals() {
    return Object.fromEntries(fields.map(({node,key})=>[key,node.type==='checkbox'?node.checked:node.value]));
  }
  function restoreGlobals(state) {
    for(const {node,key} of fields) {
      if(node.type==='checkbox')node.checked=state.globalValues[key];else node.value=state.globalValues[key];
    }
    $('global-dates').hidden=$('global-period').value!=='custom';
    $('global-investor-codes').hidden=$('global-investors').value!=='custom';
    $('global-settings').open=state.globalOpen;
  }
  function snapshot() {return validateState({...capture(),globalOpen:$('global-settings').open,globalValues:captureGlobals()});}
  function apply(state) {restoreGlobals(state);restore(state);}
  function profileName(value) {
    requireValue(typeof value==='string' && value.trim().length>0 && value.trim().length<=60,'프로필 이름을 1~60자로 입력하세요.');
    return value.trim();
  }
  const newId=()=>globalThis.crypto?.randomUUID?.() || 'profile-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
  let profiles=[{id:newId(),name:'기본',state:snapshot()}],activeId=profiles[0].id;
  let lastStored=null,blocked=false,timer=null;
  const current=()=>profiles.find(profile=>profile.id===activeId);
  function refreshList() {
    $('profile-select').replaceChildren(...profiles.map(profile=>new Option(profile.name,profile.id)));
    $('profile-select').value=activeId;
    $('profile-delete').disabled=profiles.length<=1;
    $('profile-new').disabled=profiles.length>=maxProfiles;
    $('profile-import').disabled=profiles.length>=maxProfiles;
  }
  function write() {
    if(blocked)return false;
    try {
      if(localStorage.getItem(key)!==lastStored)throw Error('다른 탭에서 설정이 바뀌었습니다. 현재 화면은 코드로 내보낸 뒤 새로고침하세요.');
      const text=JSON.stringify({version:1,activeId,profiles});
      localStorage.setItem(key,text);lastStored=text;return true;
    } catch(error) {
      blocked=true;message('자동 저장 중지: '+error.message+' 현재 설정은 코드로 내보낼 수 있습니다.');return false;
    }
  }
  function save() {
    clearTimeout(timer);timer=null;
    try {current().state=snapshot();}
    catch(error) {message('설정을 저장하지 못했습니다. '+error.message);return false;}
    if(write())message('“'+current().name+'” 자동 저장됨 · 이 브라우저에 저장');
    return true;
  }
  function schedule() {clearTimeout(timer);timer=setTimeout(save,180);}
  try {
    lastStored=localStorage.getItem(key);
    if(lastStored) {
      requireValue(lastStored.length<=5000000,'저장된 설정이 너무 큽니다.');
      const saved=JSON.parse(lastStored);
      requireValue(object(saved)&&saved.version===1&&Array.isArray(saved.profiles)&&saved.profiles.length>=1&&saved.profiles.length<=maxProfiles,'저장된 프로필 버전을 읽을 수 없습니다.');
      const loaded=saved.profiles.map(profile=>{
        requireValue(object(profile)&&typeof profile.id==='string'&&profile.id.length<=100,'프로필 식별자가 올바르지 않습니다.');
        return {id:profile.id,name:profileName(profile.name),state:validateState(profile.state)};
      });
      requireValue(new Set(loaded.map(p=>p.id)).size===loaded.length && loaded.some(p=>p.id===saved.activeId),'프로필 목록이 올바르지 않습니다.');
      profiles=loaded;activeId=saved.activeId;apply(current().state);
      message('“'+current().name+'” 설정을 복원했습니다. 변경하면 자동 저장됩니다.');
    } else message('변경한 화면 설정은 이 브라우저에 자동 저장됩니다.');
  } catch(error) {
    blocked=true;message('저장된 설정을 읽지 못했습니다. 기존 저장본을 유지합니다. '+error.message);
  }
  refreshList();
  function safely(action) {try {action();}catch(error){message(error.message);}}
  $('profile-select').addEventListener('change',()=>safely(()=>{
    const target=$('profile-select').value;
    if(!save()){$('profile-select').value=activeId;return;}
    activeId=target;apply(current().state);refreshList();
    if(write())message('“'+current().name+'” 프로필로 전환했습니다.');
  }));
  function addProfile(name,state) {
    requireValue(profiles.length<maxProfiles,'프로필은 최대 20개까지 저장할 수 있습니다.');
    requireValue(save(),'현재 설정을 저장하지 못해 프로필 전환을 중단했습니다. 입력값을 확인하세요.');
    const profile={id:newId(),name,state};profiles.push(profile);activeId=profile.id;
    apply(state);refreshList();$('profile-name').value='';
    if(write())message('“'+name+'” 프로필을 만들고 적용했습니다.');
  }
  $('profile-new').addEventListener('click',()=>safely(()=>{
    const name=profileName($('profile-name').value);
    requireValue(!profiles.some(p=>p.name===name),'같은 이름의 프로필이 있습니다. 다른 이름을 입력하세요.');
    addProfile(name,snapshot());
  }));
  $('profile-delete').addEventListener('click',()=>safely(()=>{
    if(profiles.length<=1)return;
    if(!window.confirm('“'+current().name+'” 프로필을 삭제할까요? 보관하려면 먼저 설정 코드를 내보내세요.'))return;
    clearTimeout(timer);timer=null;profiles=profiles.filter(p=>p.id!==activeId);activeId=profiles[0].id;
    apply(current().state);refreshList();if(write())message('프로필을 삭제하고 “'+current().name+'”으로 전환했습니다.');
  }));
  $('profile-export').addEventListener('click',()=>safely(()=>{
    $('profile-code').value=JSON.stringify({format:'kr-market-viewer',version:1,name:current().name,state:snapshot()},null,2);
    $('profile-code').focus();$('profile-code').select();
    message('설정 코드를 만들었습니다. 복사해 보관하거나 다른 PC에서 불러오세요. 종목 목록과 화면 설정이 포함됩니다.');
  }));
  $('profile-copy').addEventListener('click',async()=>{
    if(!$('profile-code').value){message('먼저 설정 코드를 내보내세요.');return;}
    try {await navigator.clipboard.writeText($('profile-code').value);message('설정 코드를 복사했습니다.');}
    catch { $('profile-code').focus();$('profile-code').select();message('코드를 선택했습니다. Ctrl+C로 복사하세요.'); }
  });
  function readPreset(code) {
    requireValue(object(code)&&code.format==='kr-market-viewer'&&code.version===1,'지원하지 않는 설정 코드 형식 또는 버전입니다.');
    return {name:profileName(code.name),state:validateState(code.state)};
  }
  function copyPreset(code) {
    const {name:base,state}=readPreset(code);let name=base,index=2;
    while(profiles.some(p=>p.name===name))name=base.slice(0,50)+' ('+(index++)+')';
    addProfile(name,state);
  }
  $('profile-import').addEventListener('click',()=>safely(()=>{
    const text=$('profile-code').value.trim();requireValue(text.length>0&&text.length<=maxCode,'설정 코드를 입력하세요. 최대 크기는 500KB입니다.');
    let code;try {code=JSON.parse(text);}catch {throw Error('설정 코드가 올바른 JSON 형식이 아닙니다.');}
    copyPreset(code);
  }));
  for(const type of ['input','change','click','keydown','pointerup','pointercancel','drop','toggle']) {
    document.addEventListener(type,event=>{
      if(event.target instanceof Element && (event.target.closest('#panels, #global-settings, #etf-search-form, #view-backtest, #view-investor-portfolio, .viewer-tabs')||['layout','add-panel'].includes(event.target.id)))schedule();
    },true);
  }
  window.addEventListener('pagehide',save);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')save();});
  window.addEventListener('storage',event=>{
    if((event.key===key||event.key===null)&&event.newValue!==lastStored){blocked=true;message('다른 탭에서 설정이 바뀌어 자동 저장을 멈췄습니다. 현재 설정은 코드로 내보낸 뒤 새로고침하세요.');}
  });
  return {save,readPreset,copyPreset,exportPreset:()=>({format:'kr-market-viewer',version:1,name:current().name,state:snapshot()})};
};
