/* Local strategy settings and explicit asynchronous experiments. */
(() => {
  'use strict';
  const clone=x=>JSON.parse(JSON.stringify(x));
  const ruleDefault=()=>({op:'auto',value:0,split:false,days:3,percent:20,repeat:'interval'});
  const accountNames={signal:'무보유 매도는 신호만',short:'가상 공매도',spot:'현물 모의(정수 주)'};
  const orderStatuses={signal:'신호만',rejected:'주문 거절',cancelled:'주문 취소',unfilled:'미체결',conflict:'조건 충돌'};
  const actionNames={buy:'매수',sell:'매도',short:'공매도',cover:'숏 상환',both:'매수·매도'};
  const originalDefaults=()=>({start:'',end:'',initial:10000000,costs:{buy_fee:0,sell_fee:0,sell_tax:0,slippage:0},strategy:{trigger:'cross',account:'signal',buyRule:ruleDefault(),sellRule:ruleDefault(),kind:'ma_cross',method:'sma',timeframe:'daily',fast:20,slow:60,period:20,rsi_period:14,lower:30,upper:70},targets:[],optimization:{split:'holdout',cutoff:'',trials:200,count:5,seed:42,min_trades:5,max_mdd:100,ranges:{fast:[3,15],slow:[20,60],period:[5,60],rsi_period:[5,30],lower:[15,40],upper:[60,85]}}});
  function defaults(){
    const state=originalDefaults();
    state.strategy=strategy(state.strategy);
    for(const [k,r] of Object.entries(state.optimization.ranges)) state.optimization.ranges['sell_'+k]=[...r];
    return state;
  }
  const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
  const object=x=>x&&typeof x==='object'&&!Array.isArray(x);
  const num=(x,lo,hi,integer=false)=>{assert(typeof x==='number'&&Number.isFinite(x)&&x>=lo&&x<=hi&&(!integer||Number.isInteger(x)),`설정 숫자는 ${lo}~${hi}${integer?' 사이 정수':''}여야 합니다.`);return x;};
  const pick=(x,allowed)=>{assert(allowed.includes(x),'지원하지 않는 전략 설정입니다.');return x;};
  const date=x=>{assert(typeof x==='string'&&(x===''||(/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x)),'날짜를 확인하세요.');return x;};
  function condition(x,independent){const s={};s.kind=pick(x.kind,['hold','price_ma','ma_cross','rsi','price_level']);s.method=pick(x.method,['sma','ema']);s.timeframe=pick(x.timeframe,['daily','weekly']);for(const k of ['fast','slow','period','rsi_period','lower','upper']){
      const limit=(independent || x.trigger==='level') && ['lower','upper'].includes(k);
      s[k]=num(x[k],limit?0:['slow','rsi_period','upper'].includes(k)?2:1,limit?100:k==='rsi_period'?100:k==='lower'?98:k==='upper'?99:2000,!limit);
    }assert(s.kind!=='ma_cross'||s.fast<s.slow,'단기 이평은 장기보다 작아야 합니다.');assert(independent||x.trigger==='level'||s.kind==='price_level'||s.lower<s.upper,'RSI 하단은 상단보다 작아야 합니다.');assert(s.kind!=='rsi'||s.timeframe==='daily','RSI는 일간 기준을 선택하세요.');s.trigger=s.kind==='price_level'?'level':pick(x.trigger??'cross',['cross','level'],'신호');
    return s;
  }
  function strategy(x){
    assert(object(x),'전략 설정 형식을 확인하세요.');
    const s=condition(x,Boolean(x.sell_kind));
    const exit=condition(BacktestConditions.sell(x),Boolean(x.sell_kind));
    for(const k of BacktestConditions.fields) s['sell_'+k]=exit[k];
    s.account=pick(x.account??'signal',Object.keys(accountNames),'매매 방식');
    for(const side of ['buy','sell']){
      assert(x[side+'Rule']==null || object(x[side+'Rule']),'매매 조건 설정을 확인하세요.');
      const r={...ruleDefault(),...x[side+'Rule']};
      assert(typeof r.split==='boolean','분할 매매 설정을 확인하세요.');
      s[side+'Rule']={op:pick(r.op,['auto','le','ge']),value:num(r.value,-1e12,1e12),split:r.split,
        days:num(r.days,1,2000,true),percent:num(r.percent,0.000001,100),repeat:pick(r.repeat,['interval','daily'])};
    }
    return s;}
  function validate(value){
    if(value==null)return defaults();assert(object(value),'백테스트 설정 형식을 확인하세요.');const d=defaults(),v={...d,...value};
    const out={start:date(v.start),end:date(v.end),initial:num(v.initial,1,1e12),strategy:strategy(v.strategy),costs:{},targets:[]};
    assert(!out.start||!out.end||out.start<out.end,'시작일은 종료일보다 이전이어야 합니다.');assert(object(v.costs),'비용 설정을 확인하세요.');for(const k of Object.keys(d.costs))out.costs[k]=num(v.costs[k],0,10);
    assert(Array.isArray(v.targets)&&v.targets.length<=10,'종목은 최대 10개입니다.');
    out.targets=v.targets.map(t=>{assert(object(t)&&typeof t.ticker==='string'&&/^[0-9A-Z]{6}$/.test(t.ticker),'종목 코드를 확인하세요.');return {ticker:t.ticker,market:pick(t.market,['KOSPI','KOSDAQ','ETF']),strategy:strategy(t.strategy)};});
    const o=v.optimization;assert(object(o)&&object(o.ranges),'탐색 설정을 확인하세요.');out.optimization={split:pick(o.split,['holdout','full']),cutoff:date(o.cutoff||''),ranges:{}};
    for(const [k,lo,hi] of [['trials',50,1000],['count',3,10],['seed',0,2147483647],['min_trades',0,1000],['max_mdd',0,100]])out.optimization[k]=num(o[k],lo,hi,k!=='max_mdd');
    for(const k of Object.keys(d.optimization.ranges)){const key=k.replace(/^sell_/,'');const r=o.ranges[k] ?? o.ranges[key];assert(Array.isArray(r)&&r.length===2,'탐색 범위를 확인하세요.');out.optimization.ranges[k]=r.map(n=>num(n,['slow','rsi_period','upper'].includes(key)?2:1,key==='rsi_period'?100:key==='lower'?98:key==='upper'?99:2000,true));assert(r[0]<=r[1],'탐색 최소·최대 범위를 확인하세요.');}
    return out;
  }
  window.BacktestSettings={validate,defaults};
  window.createBacktest=function({getCatalog,getOpened,openChart}){
    const $=id=>document.getElementById(id),root=$('view-backtest');
    root.innerHTML=`<div class="bt-heading"><div><h2>전략 백테스트</h2><p class="helper">주식·ETF의 저장 가격으로 전략을 비교합니다. 종목마다 독립적인 모의 자금을 사용합니다.</p></div><span class="bt-tag">브라우저에서 계산 · 개인 설정은 이 기기에 저장</span></div>
    <div class="bt-controls"><label>종목 검색<input id="bt-search" type="search" placeholder="종목명 또는 코드" autocomplete="off"></label><button id="bt-opened" type="button">열린 차트 가져오기</button></div><div id="bt-matches" class="bt-matches"></div><div id="bt-targets" class="bt-targets"></div>
    <div class="bt-controls"><label>시작일<input id="bt-start" type="date"></label><label>종료일<input id="bt-end" type="date"></label><label>종목별 초기 모의 자금(원)<input id="bt-initial" type="number" min="1" max="1000000000000"></label></div>
    <fieldset><legend>매매 전략</legend><div class="bt-controls"><label>설정 대상<select id="bt-edit"><option value="common">공통 기본 설정</option></select></label><label>계좌 모의 방식<select id="bt-account"><option value="signal">무보유 매도는 신호만</option><option value="short">가상 공매도 허용</option><option value="spot">현물 모의 · 정수 주</option></select></label></div>
    <div id="bt-rules"></div><p id="bt-account-note" class="helper"></p><button id="bt-apply-all" type="button">현재 전략을 모든 선택 종목에 적용</button><p class="helper">교차 방식은 상향·하향 돌파를 사용합니다. 이하·이상 방식은 기준값과 같은 날도 포함합니다. 종목별 변경은 ‘설정 대상’에서 선택하세요.</p></fieldset>
    <details><summary>비용 설정 · 기본 0% (미반영)</summary><div id="bt-costs" class="bt-controls"></div><p class="helper">비용은 거래금액 대비 %입니다. 실제 세율을 자동 적용하지 않습니다. 슬리피지는 매수 가격에 더하고 매도 가격에서 차감합니다.</p></details>
    <details id="bt-opt-options"><summary>과거 맞춤 자동 탐색 설정</summary><div class="bt-controls"><label>기간 사용<select id="bt-split"><option value="holdout">앞 70% 탐색 · 뒤 30% 평가</option><option value="full">전체 기간 적합 실험</option></select></label><label>탐색 종료일(선택)<input id="bt-cutoff" type="date"></label><label>탐색 횟수<input id="bt-trials" type="number" min="50" max="1000"></label><label>후보 수<input id="bt-count" type="number" min="3" max="10"></label><label>난수 시드<input id="bt-seed" type="number" min="0" max="2147483647"></label><label>최소 청산 거래 수<input id="bt-min_trades" type="number" min="0" max="1000"></label><label>최대 낙폭 한도(%)<input id="bt-max_mdd" type="number" min="0" max="100" step="any"></label></div><div id="bt-ranges" class="bt-controls"></div><p class="helper">한 종목씩 비용 차감 후 탐색 구간 수익률을 최대화합니다. 미사용 구간 결과로 후보를 다시 고르지 않습니다. 평가 결과를 본 뒤 반복 탐색하면 독립 검증이 아니므로 새 기간에서도 확인하세요. 과거 전체 적합 모드에는 별도 평가 구간이 없습니다.</p></details>
    <section class="bt-search-plan" aria-label="실제 자동 탐색 설정"><h3>자동 탐색 실행 설정</h3><p id="bt-search-plan" aria-live="polite"></p><p id="bt-preset-description" class="helper"></p><button id="bt-preset" type="button">현재 전략 추천 범위·기간 적용</button><p class="helper">추천값은 탐색을 시작하기 위한 예시입니다. 버튼을 누르면 시작일·탐색 범위가 바뀌고 탐색 종료일 지정이 해제됩니다. 전략·비용·최소 거래 수·낙폭 한도·기간 분리 방식은 유지합니다. 충분한 과거 가격이 없는 종목은 시작일을 직접 조정하세요.</p></section>
    <p class="bt-notice">종가 신호 → 다음 거래일 시가 체결 · 배당·분배금 별도 가산 없음(총수익률 의미 미검증). 수정주가는 당시 실제 체결 가격과 다를 수 있습니다. 주간 지표는 완료된 주만 사용하며 현재 차트의 진행 중 주간 값과 다릅니다.</p>
    <div class="bt-controls"><button id="bt-run" class="primary" type="button">백테스트 실행</button><button id="bt-optimize" type="button">설정 후보 자동 탐색</button><button id="bt-cancel" type="button" disabled>실행 취소</button></div><p id="bt-status" role="status" aria-live="polite"></p><progress id="bt-progress" max="1" value="0" hidden></progress><div id="bt-preview"></div>
    <details><summary>전략 설정 코드 · 백업 / 불러오기</summary><div class="bt-controls"><button id="bt-export" type="button">설정 코드 만들기</button><button id="bt-import" type="button">설정 불러오기</button></div><textarea id="bt-code" rows="5" maxlength="100000" spellcheck="false" aria-label="백테스트 설정 코드"></textarea></details>
    <section id="bt-results" aria-label="백테스트 결과"></section>`;
    const labels={fast:'단기 이평',slow:'장기 이평',period:'가격 이평',rsi_period:'RSI 기간',lower:'RSI 하단',upper:'RSI 상단'};
    const rangeLabels={};
    for(const [key,label] of Object.entries({buy_fee:'매수 수수료',sell_fee:'매도 수수료',sell_tax:'매도 세금',slippage:'슬리피지'})){const l=document.createElement('label');l.textContent=label+'(%)';const n=document.createElement('input');n.id='bt-'+key;n.type='number';n.min=0;n.max=10;n.step='any';l.append(n);$('bt-costs').append(l);}
    for(const [side,title] of [['buy','매수'],['sell','매도']]){
      const field=document.createElement('fieldset');
      field.innerHTML='<legend>'+title+' 조건</legend><div class="bt-controls"><label>비교<select data-rule="op"><option value="auto">전략 기본 방향</option><option value="le">이하 (≤)</option><option value="ge">이상 (≥)</option></select></label>'+
        '<label><span data-unit></span><input data-rule="value" type="number" step="any"></label>'+
        '<label><input data-rule="split" type="checkbox"> 조건 유지 시 분할'+title+'</label>'+
        '<label>연속 거래일<input data-rule="days" type="number" min="1" max="2000"></label>'+
        '<label>회당 비율(%)<input data-rule="percent" type="number" min="0.000001" max="100" step="any"></label>'+
        '<label>반복<select data-rule="repeat"><option value="interval">N일마다 한 번</option><option value="daily">N일째부터 매일</option></select></label></div>';
      for(const input of field.querySelectorAll('[data-rule]')) input.id='bt-'+side+'-'+input.dataset.rule;
      const prefix=side==='buy'?'':'sell_';
      const controls=document.createElement('div');
      controls.className='bt-controls';
      controls.innerHTML=`<label>전략<select id="bt-${prefix}kind"><option value="hold">${side==='buy'?'시작 시 한 번 매수':'매도 안 함'}</option><option value="price_ma">가격·이평 비교</option><option value="ma_cross">단기·장기 이평 비교</option><option value="rsi">RSI 기준선</option><option value="price_level">종가 기준값</option></select></label>
        <label>이평 방식<select id="bt-${prefix}method"><option value="sma">SMA</option><option value="ema">EMA</option></select></label>
        <label>이평 기준<select id="bt-${prefix}timeframe"><option value="daily">일간</option><option value="weekly">완료된 주간</option></select></label>
        <label>신호 방식<select id="bt-${prefix}trigger"><option value="cross">교차할 때</option><option value="level">이하·이상 조건</option></select></label>`;
      field.insertBefore(controls,field.querySelector('.bt-controls'));
      const params=document.createElement('div');params.className='bt-controls';controls.after(params);
      for(const [key,label] of Object.entries(labels)){
        const id=prefix+key;
        const l=document.createElement('label');l.textContent=label;
        const n=document.createElement('input');n.id='bt-'+id;n.type='number';
        const threshold=['lower','upper'].includes(key);
        n.min=threshold?0:['slow','rsi_period'].includes(key)?2:1;
        n.max=threshold||key==='rsi_period'?100:2000;n.step=threshold?'any':'1';l.append(n);params.append(l);
        rangeLabels[id]=title+' '+label;
        const r=document.createElement('label');r.textContent=rangeLabels[id]+' 탐색 범위';
        const span=document.createElement('span');span.className='bt-range';
        for(const bound of ['min','max']){
          const input=n.cloneNode();input.id='bt-range-'+id+'-'+bound;
          input.setAttribute('aria-label',rangeLabels[id]+' '+(bound==='min'?'최소':'최대'));span.append(input);
        }
        r.append(span);$('bt-ranges').append(r);
      }
      $('bt-rules').append(field);
    }
    const rulesHelp=document.createElement('p');rulesHelp.className='helper';$('bt-rules').append(rulesHelp);
    let state=defaults(),job=null,lastResult=null,experiments=0;
    const status=text=>{$('bt-status').textContent=text;};
    const name=t=>{const item=getCatalog()?.items.find(x=>x.ticker===t.ticker&&x.market===t.market);return (item?.name||t.ticker)+' · '+t.ticker;};
    function selectedStrategy(){return $('bt-edit').value==='common'?state.strategy:state.targets[Number($('bt-edit').value)]?.strategy||state.strategy;}
    function drawStrategy(){const s=selectedStrategy();$('bt-account').value=s.account;
      for(const prefix of ['', 'sell_']) for(const k of BacktestConditions.fields) $('bt-'+prefix+k).value=s[prefix+k];
      for(const side of ['buy','sell']) for(const [k,v] of Object.entries(s[side+'Rule'])){
        const input=$('bt-'+side+'-'+k);if(k==='split') input.checked=v;else input.value=v;
      }
      fieldsVisibility();}
    function fieldsVisibility(){
      $('bt-cutoff').disabled=$('bt-split').value==='full';
      for(const side of ['buy','sell']){
        const prefix=side==='buy'?'':'sell_', control=k=>$('bt-'+prefix+k);
        const kind=control('kind').value, ma=['ma_cross','price_ma'].includes(kind);
        const level=kind==='price_level'||control('trigger').value==='level';
        const visible=kind==='rsi'?['rsi_period',side==='buy'?'lower':'upper']:kind==='ma_cross'?['fast','slow']:ma?['period']:[];
        for(const k of Object.keys(labels)) control(k).parentElement.hidden=!visible.includes(k);
        for(const k of ['method','timeframe']) control(k).parentElement.hidden=!ma;
        control('trigger').parentElement.hidden=['hold','price_level'].includes(kind);
        const input=$('bt-'+side+'-value');
        input.closest('.bt-controls').hidden=kind==='hold'||!level;
        input.parentElement.hidden=kind==='rsi';
        input.parentElement.querySelector('[data-unit]').textContent=kind==='price_level'?'종가 기준(원)':'이평 대비 차이(%)';
        for(const k of ['days','percent','repeat']) $('bt-'+side+'-'+k).parentElement.hidden=!$('bt-'+side+'-split').checked;
        control(side==='buy'?'lower':'upper').parentElement.firstChild.textContent='RSI 기준값';
      }
      rulesHelp.textContent='분할을 끄면 조건이 처음 충족된 날 한 번 전량 주문합니다. 분할 매수는 남은 현금, 분할 매도는 남은 보유량 기준입니다. 매수·매도 주문이 같은 날 발생하면 모두 건너뜁니다.';
      $('bt-account-note').textContent={signal:'보유분은 매도하고, 무보유 매도 신호는 주문 내역에 기록합니다.',spot:'정수 주 단위로 내림합니다. 보유량이 없거나 주문 수량이 1주 미만이면 거절합니다.',
        short:'보유분을 먼저 매도합니다. 무보유 매도는 가상 숏을 열고 이후 매수로 상환합니다. 신규 숏은 순자산 1배 한도 내 남은 여력, 상환 비율은 남은 숏 수량 기준입니다.'}[$('bt-account').value];
      updateSearchPlan();}
    const searchFields=BacktestConditions.parameters;
    function presetFor(s){
      const ranges=defaults().optimization.ranges;
      let years=3;
      for(const [prefix,c] of [['',s],['sell_',BacktestConditions.sell(s)]]){
        if(c.timeframe!=='weekly'||!['ma_cross','price_ma'].includes(c.kind)) continue;
        years=10;
        for(const [k,v] of Object.entries({fast:[4,20],slow:[26,120],period:[4,120]})) ranges[prefix+k]=v;
      }
      return {years,ranges,label:'매수·매도 조건별'};
    }
    function updateSearchPlan(){
      const target=state.targets.length===1?state.targets[0]:null,s=target?.strategy||state.strategy,fields=searchFields(s),preset=presetFor(s);
      for(const k of Object.keys(rangeLabels))$('bt-range-'+k+'-min').closest('label').hidden=!fields.includes(k);
      $('bt-preset').disabled=!target||!fields.length;
      $('bt-preset-description').textContent=!fields.length?'이 전략은 지정한 값으로 백테스트를 실행합니다.':`${preset.label} 추천: 종료일 기준 최근 ${preset.years}년 · ${fields.map(k=>rangeLabels[k]+' '+preset.ranges[k].join('~')).join(' · ')}. 최소 청산 거래 수는 현재 ${state.optimization.min_trades}회를 유지합니다.`;
      if(!target){$('bt-search-plan').textContent='자동 탐색할 종목을 하나만 선택하세요. 현재 '+state.targets.length+'개가 선택되어 있습니다.';return;}
      const o=state.optimization;
      $('bt-search-plan').textContent=`실행 대상: ${name(target)} · ${summary(s)}. 기간 ${state.start||'미지정'} ~ ${state.end||'미지정'} · ${o.split==='full'?'전체 기간 적합':o.cutoff?'탐색 종료 '+o.cutoff+' / 이후 평가':'앞 70% 탐색 · 뒤 30% 평가'}. 변경할 값: ${fields.map(k=>rangeLabels[k]+' '+o.ranges[k].join('~')).join(' · ')||'없음'}. ${o.trials}회 시도 · 최소 청산 ${o.min_trades}회 · MDD 한도 ${o.max_mdd}%. 비용: 매수 ${state.costs.buy_fee}% / 매도 ${state.costs.sell_fee}% / 매도세 ${state.costs.sell_tax}% / 슬리피지 ${state.costs.slippage}%.`;
      if(summary(state.strategy)!==summary(s))$('bt-search-plan').textContent+=' 공통 기본 설정과 다릅니다. 이 종목의 개별 전략으로 실행합니다. 공통 전략을 사용하려면 ‘현재 전략을 모든 선택 종목에 적용’을 누르세요.';
    }
    function applySearchPreset(){try{
      state=formState();assert(state.targets.length===1,'추천값을 적용할 종목을 하나만 선택하세요.');const s=state.targets[0].strategy;assert(searchFields(s).length,'선택한 조건에 탐색할 숫자가 없습니다.');assert(state.end,'종료일을 먼저 선택하세요.');
      const preset=presetFor(s),d=new Date(state.end+'T00:00:00Z'),month=d.getUTCMonth();d.setUTCFullYear(d.getUTCFullYear()-preset.years);if(d.getUTCMonth()!==month)d.setUTCDate(0);
      state.start=d.toISOString().slice(0,10);for(const k of searchFields(s))state.optimization.ranges[k]=preset.ranges[k];state.optimization.cutoff='';sync();
      root.dispatchEvent(new Event('change',{bubbles:true}));status('추천 기간·범위를 적용했습니다. 최소 거래 수 등 제외 조건은 유지했습니다. 설정을 확인한 뒤 탐색을 실행하세요.');
    }catch(e){status(e.message);}}
    function formState(){const next=clone(state);for(const k of ['start','end'])next[k]=$('bt-'+k).value;next.initial=Number($('bt-initial').value);for(const k of Object.keys(next.costs))next.costs[k]=Number($('bt-'+k).value);const s={account:$('bt-account').value};
      for(const prefix of ['', 'sell_']){
        for(const k of BacktestConditions.fields){
          const input=$('bt-'+prefix+k);
          s[prefix+k]=k in labels?input.valueAsNumber:input.value;
        }
        if(s[prefix+'kind']==='rsi') s[prefix+'timeframe']='daily';
      }
      for(const side of ['buy','sell']){
        const r=s[side+'Rule']={};
        for(const k of Object.keys(ruleDefault())){
          const input=$('bt-'+side+'-'+k);
          r[k]=k==='split'?input.checked:['value','days','percent'].includes(k)?input.valueAsNumber:input.value;
        }
      }
      if($('bt-edit').value==='common')next.strategy=s;else if(next.targets[Number($('bt-edit').value)])next.targets[Number($('bt-edit').value)].strategy=s;const o=next.optimization;o.split=$('bt-split').value;o.cutoff=$('bt-cutoff').value;for(const k of ['trials','count','seed','min_trades','max_mdd'])o[k]=Number($('bt-'+k).value);for(const k of Object.keys(rangeLabels))o.ranges[k]=['min','max'].map(side=>Number($('bt-range-'+k+'-'+side).value));return validate(next);}
    function sync(){for(const k of ['start','end','initial'])$('bt-'+k).value=state[k];for(const [k,v] of Object.entries(state.costs))$('bt-'+k).value=v;for(const k of ['split','cutoff','trials','count','seed','min_trades','max_mdd'])$('bt-'+k).value=state.optimization[k];for(const k of Object.keys(rangeLabels))['min','max'].forEach((side,i)=>$('bt-range-'+k+'-'+side).value=state.optimization.ranges[k][i]);renderTargets();drawStrategy();}
    function renderTargets(){const old=$('bt-edit').value;$('bt-edit').replaceChildren(new Option('공통 기본 설정','common'));$('bt-targets').replaceChildren();state.targets.forEach((t,i)=>{$('bt-edit').add(new Option(name(t),String(i)));const b=document.createElement('button');b.type='button';b.textContent=name(t)+' ×';b.setAttribute('aria-label',name(t)+' 제거');b.onclick=()=>{state.targets.splice(i,1);$('bt-edit').value='common';renderTargets();drawStrategy();};$('bt-targets').append(b);});$('bt-edit').value=[...$('bt-edit').options].some(o=>o.value===old)?old:'common';}
    function add(t,indicators){if(!t)return;assert(state.targets.length<10,'최대 10개 종목까지 비교할 수 있습니다.');const s=clone(state.strategy);if(indicators){s.method=indicators.maMethod||'sma';const periods=indicators.maPeriods||[20,60];s.fast=periods[0];s.slow=periods.find(n=>n>s.fast)||Math.min(2000,s.fast+1);if(s.fast===s.slow){s.kind='price_ma';s.period=s.fast;}s.rsi_period=indicators.rsiPeriod||14;}state.targets.push({ticker:t.ticker,market:t.market,strategy:strategy(s)});renderTargets();$('bt-edit').value=String(state.targets.length-1);drawStrategy();}
    function requestPayload(mode='backtest'){state=formState();assert(state.start&&state.end,'시작일·종료일을 선택하세요.');assert(state.targets.length,'종목을 추가하세요.');assert(mode!=='optimize'||state.targets.length===1,'자동 탐색은 한 종목씩 실행하세요.');const {targets,optimization,...base}=state;return {version:'1.0',mode,settings:base,targets:targets.map(t=>({ticker:t.ticker,market:t.market,settings:{...base,strategy:t.strategy}})),optimization};}

    function busy(on){$('bt-run').disabled=on;$('bt-optimize').disabled=on;$('bt-cancel').disabled=!on;$('bt-progress').hidden=!on;}
    function cancel(){
      if(job){job.terminate();job=null;status('실행을 취소했습니다.');}
      busy(false);
    }
    function start(mode){
      try{
        const payload=requestPayload(mode);
        if(mode==='optimize' && !searchFields(payload.targets[0].settings.strategy).length) throw Error('이 전략은 설정한 기준값으로 백테스트를 실행하세요.');
        if((Date.parse(payload.settings.end)-Date.parse(payload.settings.start))/86400000>18300) throw Error('최대 50년까지 조회할 수 있습니다.');
        cancel();
        const worker=new Worker('/backtest-worker.js',{type:'module'});
        job=worker;lastResult=null;
        $('bt-results').replaceChildren();$('bt-preview').replaceChildren();$('bt-progress').value=0;
        busy(true);status('가격 자료를 불러오는 중…');
        if(mode==='optimize') experiments++;
        function finish(){
          worker.terminate();job=null;busy(false);$('bt-preview').replaceChildren();
        }
        worker.onmessage=({data})=>{
          if(job!==worker) return;
          if(data.progress){
            const p=data.progress;
            $('bt-progress').max=p.total||1;$('bt-progress').value=p.done||0;
            status(p.stage+' · '+p.done+'/'+p.total+(mode==='optimize'?' · 이 화면 탐색 '+experiments+'회':''));
            if(p.preview?.length) $('bt-preview').textContent='현재 탐색 최고 수익률 '+fmt(p.preview[0].score)+'%';
            return;
          }
          finish();
          if(data.error){status(data.error);return;}
          lastResult=data.result;renderResult(lastResult);
          status('완료 · 실행 당시 설정으로 계산한 결과입니다. 입력을 바꾸면 다시 실행하세요.');
        };
        worker.onerror=()=>{if(job===worker){finish();status('브라우저 계산 도구를 로드하지 못했습니다. 새로고침 후 다시 시도하세요.');}};
        worker.postMessage(payload);
      }catch(error){cancel();status(error.message);}
    }
    function fmt(v,d=2){return v==null?'—':Number(v).toLocaleString('ko-KR',{maximumFractionDigits:d});}
    function el(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;}
    function button(text,fn){const b=el('button',text);b.type='button';b.onclick=()=>{try{fn();}catch(e){status(e.message);}};return b;}
    function table(headers,rows){const wrap=el('div',null,'bt-table'),t=el('table'),head=el('thead'),tr=el('tr');headers.forEach(h=>tr.append(el('th',h)));head.append(tr);const body=el('tbody');rows.forEach(values=>{const row=el('tr');values.forEach(v=>{const cell=el('td');if(v instanceof Node)cell.append(v);else cell.textContent=v;row.append(cell);});body.append(row);});t.append(head,body);wrap.append(t);return wrap;}
    function plot(title,curves,markers=[]){const wrap=el('figure',null,'bt-plot');wrap.append(el('figcaption',title));const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');svg.setAttribute('viewBox','0 0 900 200');svg.setAttribute('role','img');svg.setAttribute('aria-label',title);const values=curves.flatMap(c=>c.values.map(v=>v.value)).filter(Number.isFinite);if(!values.length)return wrap;let min=Math.min(...values),max=Math.max(...values);const first=Date.parse(curves[0].values[0].date),last=Date.parse(curves[0].values.at(-1).date);const x=d=>65+(Date.parse(d)-first)/Math.max(1,last-first)*815,y=v=>170-(v-min)/(max-min||1)*140;for(const c of curves){const path=document.createElementNS(ns,'polyline');path.setAttribute('points',c.values.map(v=>`${x(v.date)},${y(v.value)}`).join(' '));path.setAttribute('fill','none');path.setAttribute('stroke',c.color);path.setAttribute('stroke-width','2');svg.append(path);}for(const m of markers){const dot=document.createElementNS(ns,'circle');dot.setAttribute('cx',x(m.date));dot.setAttribute('cy',y(m.value));dot.setAttribute('r','4');dot.setAttribute('fill',m.side==='signal'?'white':m.side==='buy'?'#b74440':'#346ab4');if(m.side==='signal') dot.setAttribute('stroke','#346ab4');const tip=document.createElementNS(ns,'title');tip.textContent=`${m.date} ${m.label || actionNames[m.side]} ${fmt(m.value)}`;dot.append(tip);svg.append(dot);}for(const [xx,yy,text] of [[2,25,fmt(max)],[2,170,fmt(min)],[65,195,curves[0].values[0].date],[780,195,curves[0].values.at(-1).date]]){const txt=document.createElementNS(ns,'text');txt.setAttribute('x',xx);txt.setAttribute('y',yy);txt.setAttribute('font-size','11');txt.textContent=text;svg.append(txt);}wrap.append(svg,el('p',curves.map(c=>c.label).join(' / '),'helper'));return wrap;}
    function priceMarkers(result){
      const prices=new Map(result.curve.map(p=>[p.date,p.close]));
      return [...result.trades.map(t=>({date:t.date,side:t.side,label:actionNames[t.action||t.side],value:prices.get(t.date)})),
        ...result.orders.filter(t=>t.status==='signal').map(t=>({date:t.signal_date,side:'signal',label:'무보유 매도 신호',value:prices.get(t.signal_date)}))];
    }
    function detail(result,title){const section=el('section',null,'bt-detail');section.append(el('h3',title));if(result.error){section.append(el('p',result.error,'bt-error'));return section;}const m=result.metrics;section.append(el('p',`${result.start} ~ ${result.end} · 수익률 ${fmt(m.return_pct)}% · 단순 보유 ${fmt(result.benchmark.metrics.return_pct)}% · CAGR ${fmt(m.cagr_pct)}% (1년 미만 미산출) · MDD ${fmt(m.mdd_pct)}% · 청산 ${m.closed_trades}건 · 승률 ${fmt(m.win_rate_pct)}% · 총비용 ${fmt(m.total_cost)}원 · 보유일 ${fmt(m.exposure_pct)}%${m.open_position?' · 미청산 보유분 포함':''}`));if(result.position) section.append(el('p','종료 현금 '+fmt(result.position.cash)+'원 · 잔여 포지션 '+fmt(result.position.units,6)+'주','helper'));
      section.append(el('p',result.assumptions.join(' · '),'helper'));const curves=[{label:'전략(초록)',color:'#197565',values:result.curve.map(p=>({date:p.date,value:p.equity}))},{label:'단순 보유(회색)',color:'#9aa6a1',values:result.benchmark.curve.map(p=>({date:p.date,value:p.equity}))}];section.append(plot('모의 자산 (원)',curves),plot('낙폭 (%)',[{label:'전략 낙폭',color:'#ba5650',values:result.curve.map(p=>({date:p.date,value:p.drawdown}))}]),plot('가격과 체결 시점 · 빨강 매수 / 파랑 매도 / 빈 원은 무보유 매도 신호',[{label:'저장 가격 기준 종가',color:'#365e79',values:result.curve.map(p=>({date:p.date,value:p.close}))}],priceMarkers(result)));const more=el('details');more.append(el('summary','월별 성과 · 매매 내역 · 미체결'),table(['월','수익률(%)'],result.monthly.map(x=>[x.month,fmt(x.return_pct)])),table(['신호일','체결일','구분','가격','체결 수량','주문 비율(%)','체결 후 잔량','수수료·세금','슬리피지','사유'],result.trades.map(t=>[t.signal_date,t.date,actionNames[t.action || t.side],fmt(t.price),fmt(t.units,6),fmt(t.percent),fmt(t.balance,6),fmt(t.fee),fmt(t.slippage),t.reason])),table(['신호일','처리일','주문','처리 결과','사유'],result.orders.map(t=>[t.signal_date,t.date,actionNames[t.side],orderStatuses[t.status] || t.status,t.reason])));section.append(more);section.append(el('p',`${result.data.basis} · 수집 ${result.data.as_of} · 데이터 SHA256 ${result.data.sha256}`,'helper'));return section;}
    function exportFile(filename,text,type){const url=URL.createObjectURL(new Blob([text],{type}));const a=el('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),0);}
    function searchDiagnostics(result){
      const section=el('section',null,'bt-search-diagnostics'),d=result.diagnostics;
      if(!d)return section;
      section.append(el('h3','탐색 진단'),el('p',`탐색 ${d.training_sessions}거래일 · 평가 ${d.evaluation_sessions}거래일 · 서로 다른 설정 ${d.unique_settings}개 / ${result.trials}회 시도. 계산 완료 ${d.simulated}회 중 거래가 없었던 시도 ${d.zero_trade_trials}회. 실제 청산 횟수 ${d.closed_trades_min==null?'계산 불가':d.closed_trades_min+'~'+d.closed_trades_max+'회'}.`));
      if(result.failures['최소 청산 거래 수 미달'])section.append(el('p','청산은 진입한 포지션의 잔량이 0이 된 거래입니다. 시작일을 앞당겨 탐색 기간을 늘리거나, 더 짧은 이평 범위를 검토하세요. 주간 전략은 긴 가격 이력이 필요합니다. 최소 거래 수를 낮추면 근거가 적은 후보도 통과합니다. 조건은 자동으로 변경하지 않았습니다.','bt-notice'));
      if(d.zero_trade_trials)section.append(el('p','시작일에는 현금으로 시작합니다. 매수 조건과 연속 거래일 수, 주문 거절 내역을 확인하세요. 최소 거래 수를 0으로 낮추면 거래 없는 0% 후보도 포함될 수 있습니다.','helper'));
      if(result.failures['최대 낙폭 한도 초과'])section.append(el('p','낙폭 한도를 넘은 설정이 제외되었습니다. 허용 손실 조건과 전략 범위를 확인하세요.','helper'));
      if(d.simulated<result.trials)section.append(el('p','계산하지 못한 시도가 있습니다. 아래 제외 사유에서 지표 준비 자료·가격 이력 부족 여부를 확인하세요.','helper'));
      if(result.accepted&&result.candidates.length<result.request.optimization.count)section.append(el('p','매매 시점이 같거나 매우 비슷한 후보를 합쳐 요청한 후보 수보다 적게 표시할 수 있습니다.','helper'));
      section.append(button('기간 조정하기',()=>{$('bt-start').focus();$('bt-start').scrollIntoView({block:'center'});}));
      section.append(button('탐색 범위·제외 조건 보기',()=>{$('bt-opt-options').open=true;$('bt-opt-options').scrollIntoView({block:'center'});$('bt-min_trades').focus();}));
      return section;
    }
    function searchComparison(result,candidate){
      const section=el('section',null,'bt-search-comparison');section.append(el('h3','같은 구간 성과 비교'));
      const rows=[],parts=[['training','탐색'],['evaluation','평가']];
      for(const [part,label] of parts){if(part==='evaluation'&&!result.split.evaluation)continue;
        const entries=[...(candidate?[[`후보 ${candidate.rank}`,candidate[part]]]:[]),['입력한 종목 설정',part==='training'?result.default_training:result.default_evaluation],['단순 보유',result.benchmarks?.[part]||candidate?.[part]?.benchmark]];
        for(const [name,r] of entries){const m=r?.metrics;rows.push([label,name,m?fmt(m.return_pct)+'%':'—',m?fmt(m.mdd_pct)+'%':'—',m?.closed_trades??'—',r?.error||(!r?'비교 자료 없음':'')]);}
      }
      section.append(table(['구간','전략','수익률','MDD','청산 거래','비고'],rows),el('p','각 구간은 같은 초기 자금·비용으로 현금에서 시작합니다. 평가 구간으로 탐색 구간의 보유분을 넘기지 않습니다.','helper'));
      const train=candidate?.training?.metrics,evaluation=candidate?.evaluation?.metrics;
      if(train&&evaluation){
        const notes=[];
        if(train.return_pct>0&&evaluation.return_pct<0)notes.push('탐색 구간은 수익이지만 미사용 평가 구간에서는 손실입니다.');
        const baseline=result.default_evaluation?.metrics,hold=result.benchmarks?.evaluation?.metrics;
        if(baseline&&evaluation.return_pct<baseline.return_pct)notes.push('평가 수익률이 입력한 종목 설정보다 낮습니다.');
        if(hold&&evaluation.return_pct<hold.return_pct)notes.push('평가 수익률이 단순 보유보다 낮습니다.');
        if(evaluation.closed_trades===0)notes.push('평가 구간에 청산 거래가 없습니다. 미청산 보유분이 수익률에 포함될 수 있습니다.');
        if(notes.length)section.append(el('p',notes.join(' ')+' 순위는 탐색 구간 기준이며 평가 결과로 변경하지 않습니다.','bt-notice'));
      }
      return section;
    }
    function renderResult(result){const container=$('bt-results');container.replaceChildren();const actions=el('div',null,'bt-controls');actions.append(button('결과 JSON 저장',()=>exportFile('backtest-result.json',JSON.stringify(result,null,2),'application/json')),button('매매 내역 CSV 저장',()=>{const lines=[['실험','종목','구간','신호일','체결일','구분','가격','체결수량','수수료세금','슬리피지','상태','사유']];const add=(r,label,ticker,part)=>{if(!r||r.error)return;r.trades.forEach(t=>lines.push([label,ticker,part,t.signal_date,t.date,t.action || t.side,t.price,t.units,t.fee,t.slippage,'filled',t.reason]));(r.orders||[]).forEach(t=>lines.push([label,ticker,part,t.signal_date,t.date,t.side,'','','','',t.status,t.reason]));};if(result.mode==='backtest')result.items.forEach((x,i)=>add(x.result,'종목 '+(i+1),x.ticker,'전체'));else result.candidates.forEach(x=>{add(x.training,'후보 '+x.rank,result.data.ticker,'탐색');add(x.evaluation,'후보 '+x.rank,result.data.ticker,'평가');});exportFile('backtest-trades.csv','\ufeff'+lines.map(row=>row.map(x=>'"'+String(x).replace(/"/g,'""')+'"').join(',')).join('\r\n'),'text/csv;charset=utf-8');}));container.append(actions);const detailHost=el('div');
      if(result.mode==='backtest'){container.append(table(['종목','수익률','단순 보유','MDD','청산 거래','결과'],result.items.map(x=>{if(x.error)return [x.ticker,'—','—','—','—',x.error];const m=x.result.metrics;return [name(x),fmt(m.return_pct)+'%',fmt(x.result.benchmark.metrics.return_pct)+'%',fmt(m.mdd_pct)+'%',m.closed_trades,button('상세 보기',()=>detailHost.replaceChildren(detail(x.result,name(x))))];})));const first=result.items.find(x=>x.result);if(first)detailHost.append(detail(first.result,name(first)));}
      else {container.append(el('h3','설정 후보'),el('p',result.note,'bt-notice'),el('p',`탐색 ${result.split.training.join(' ~ ')} / 평가 ${result.split.evaluation?.join(' ~ ')||'없음'} · ${result.trials}회 시도 · 조건 통과 ${result.accepted}회 · 중복 제외 ${result.candidates.length}개`,'helper'));container.append(searchDiagnostics(result));const show=c=>{detailHost.replaceChildren(searchComparison(result,c));const controls=el('div',null,'bt-controls');controls.append(button('이 설정 적용',()=>{state.strategy=clone(c.settings.strategy);if(state.targets[0])state.targets[0].strategy=clone(c.settings.strategy);$('bt-edit').value='common';drawStrategy();status('후보 전략을 적용했습니다. 현재 기간에서 백테스트를 실행할 수 있습니다.');}),button('매수 조건 차트에서 확인',()=>openChart(result.data,c.settings.strategy)),button('매도 조건 차트에서 확인',()=>openChart(result.data,BacktestConditions.sell(c.settings.strategy))),button('전략 코드 만들기',()=>{const request={...result.request,mode:'backtest',targets:[{ticker:result.data.ticker,market:result.data.market,settings:c.settings}],settings:c.settings};$('bt-code').value=JSON.stringify({format:'kr-backtest',version:1,request,provenance:{data:result.data,optimizer:result.optimizer,search:result.request.optimization,split:result.split}},null,2);$('bt-code').focus();$('bt-code').select();}));detailHost.append(controls,detail(c.training,'탐색 구간'));if(c.evaluation)detailHost.append(detail(c.evaluation,'미사용 평가 구간'));detailHost.append(table(['인접 설정','탐색 수익률','탐색 MDD'],c.sensitivity.map(s=>[s.parameter+'='+s.value,fmt(s.metrics.return_pct)+'%',fmt(s.metrics.mdd_pct)+'%'])));};container.append(table(['후보','설정','탐색 수익률','평가 수익률','탐색/평가 MDD','결과'],result.candidates.map(c=>[c.rank,summary(c.settings.strategy),fmt(c.training.metrics.return_pct)+'%',c.evaluation?.error?'평가 불가':c.evaluation?fmt(c.evaluation.metrics.return_pct)+'%':'—',fmt(c.training.metrics.mdd_pct)+' / '+fmt(c.evaluation?.metrics?.mdd_pct),button('상세·적용',()=>show(c))])));if(result.candidates.length)show(result.candidates[0]);else container.append(el('p','조건을 만족하는 서로 다른 후보가 없습니다. 기간·탐색 범위·최소 거래 수를 확인하세요.'),searchComparison(result,null));if(Object.keys(result.failures).length)container.append(table(['후보 제외 사유','횟수'],Object.entries(result.failures)));if(result.default_training&&!result.default_training.error)container.append(el('p','입력한 기본 설정의 탐색 구간 수익률: '+fmt(result.default_training.metrics.return_pct)+'%','helper'));}
      container.append(detailHost);
    }
    function indicatorName(s){if(s.kind==='price_level')return '종가';return s.kind==='ma_cross'?`${s.method.toUpperCase()} ${s.fast}/${s.slow} · ${(s.timeframe==='weekly'?'주간':'일간')}`:s.kind==='price_ma'?`${s.method.toUpperCase()} ${s.period} · ${(s.timeframe==='weekly'?'주간':'일간')}`:s.kind==='rsi'?`RSI ${s.rsi_period} · ${s.lower}/${s.upper}`:'단순 보유';}
    function summary(s){
      const rules=['buy','sell'].map(side=>{
        const c=side==='buy'?s:BacktestConditions.sell(s);
        const label=actionNames[side];
        if(c.kind==='hold') return side==='buy'?'시작 시 한 번 매수':'매도 안 함';
        const name=c.kind==='rsi'?'RSI '+c.rsi_period:indicatorName(c);
        const rule=s[side+'Rule']||ruleDefault();
        const value=c.kind==='rsi'?(side==='buy'?c.lower:c.upper):rule.value;
        if(c.kind!=='price_level' && c.trigger!=='level') return label+' '+name+(c.kind==='rsi'?' 기준 '+value:'')+(side==='buy'?' 상향 돌파':' 하향 돌파');
        const low=rule.op==='auto'?(['rsi','price_level'].includes(c.kind)===(side==='buy')):rule.op==='le';
        const suffix=rule.split?' · '+rule.days+'일'+(rule.repeat==='daily'?'째부터 매일 ':'마다 ')+rule.percent+'%':'';
        return label+' '+name+' '+value+(c.kind==='price_level'?'원':c.kind==='rsi'?'':'%')+(low?' 이하':' 이상')+suffix;
      });
      return [...rules,accountNames[s.account||'signal']].join(' / ');
    }
    root.addEventListener('change',event=>{if(['bt-edit','bt-code','bt-search'].includes(event.target.id))return;try{state=formState();fieldsVisibility();}catch(e){status(e.message);}});
    $('bt-edit').onchange=drawStrategy;
    $('bt-preset').onclick=applySearchPreset;
    $('bt-apply-all').onclick=()=>{try{state=formState();const s=clone(selectedStrategy());state.strategy=s;state.targets.forEach(t=>t.strategy=clone(s));renderTargets();drawStrategy();status('모든 선택 종목에 현재 전략을 적용했습니다.');}catch(e){status(e.message);}};
    $('bt-opened').onclick=()=>{try{state=formState();for(const p of getOpened()){if(!p.security)continue;if(state.targets.some(t=>t.ticker===p.security.ticker&&t.market===p.security.market))continue;add(p.security,p.settings.indicators);}status('열린 차트의 종목과 일간 이평·RSI 기간을 가져왔습니다. 전략 조건을 확인하세요.');}catch(e){status(e.message);}};
    $('bt-search').oninput=()=>{const norm=s=>String(s).normalize('NFKC').toLowerCase().replace(/\s+/g,'');const q=norm($('bt-search').value);$('bt-matches').replaceChildren();if(!q)return;const matches=(getCatalog()?.items||[]).filter(t=>norm(t.name).includes(q)||norm(t.ticker).includes(q)).slice(0,15);matches.forEach(t=>$('bt-matches').append(button(name(t),()=>{state=formState();add(t);$('bt-search').value='';$('bt-matches').replaceChildren();})));if(!matches.length)$('bt-matches').textContent='일치하는 수집 종목이 없습니다.';};
    $('bt-run').onclick=()=>start('backtest');$('bt-optimize').onclick=()=>start('optimize');$('bt-cancel').onclick=cancel;
    $('bt-export').onclick=()=>{try{$('bt-code').value=JSON.stringify({format:'kr-backtest',version:1,request:requestPayload('backtest'),provenance:lastResult?{data:lastResult.data,optimizer:lastResult.optimizer,split:lastResult.split}:undefined},null,2);$('bt-code').focus();$('bt-code').select();}catch(e){status(e.message);}};
    $('bt-import').onclick=()=>{try{const text=$('bt-code').value;assert(text.length<=100000,'설정 코드는 100KB 이하여야 합니다.');const code=JSON.parse(text);assert(code.format==='kr-backtest'&&code.version===1&&object(code.request),'지원하지 않는 설정 코드입니다.');const r=code.request;const next=validate({...r.settings,targets:r.targets.map(t=>({...t,strategy:t.settings?.strategy||r.settings.strategy})),optimization:r.optimization||defaults().optimization});cancel();state=next;$('bt-edit').value='common';sync();status('설정을 불러왔습니다. 가격 데이터 버전이 다르면 원래 결과와 달라질 수 있습니다.');}catch(e){status(e.message);}};
    window.addEventListener('pagehide',cancel);
    sync();
    return {getState(){try{state=formState();}catch{}return clone(state);},restore(value){cancel();state=validate(value);$('bt-edit').value='common';sync();$('bt-results').replaceChildren();$('bt-preview').replaceChildren();lastResult=null;},activate(){const catalog=getCatalog();if(!state.end&&catalog?.as_of){state.end=catalog.as_of;const d=new Date(catalog.as_of+'T00:00:00Z');d.setUTCFullYear(d.getUTCFullYear()-3);state.start=d.toISOString().slice(0,10);sync();}},fromPanel(panel){try{this.activate();state=formState();add(panel.security,panel.settings.indicators);status('종목과 일간 이평·RSI 기간을 가져왔습니다. 전략을 확인한 뒤 실행하세요.');}catch(e){status(e.message);}}};
  };
})();
