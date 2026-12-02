window.createCloudPresets=function(profiles){
  'use strict';
  const $=id=>document.getElementById('cloud-'+id);
  const message=text=>{$('message').textContent=text;};
  let items=[],preview=null,scriptPromise=null,initialized=false,busy=false;
  async function api(query='',body){
    const options={credentials:'same-origin',cache:'no-store'};
    if(body)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const response=await fetch('/api/presets'+query,options);
    if(response.status===404 && !query.startsWith('?share='))throw Error('계정 프리셋은 Cloudflare Pages에서 사용할 수 있습니다.');
    if(!response.headers?.get('content-type')?.includes('application/json'))
      throw Error('Cloudflare Pages의 프리셋 API를 확인하세요.');
    const result=await response.json();
    if(!response.ok){
      if(response.status===401)signedIn(false);
      throw Error(result.error||'프리셋 요청에 실패했습니다.');
    }
    return result;
  }
  function signedIn(yes){
    $('login').hidden=yes;$('account').hidden=!yes;$('google').replaceChildren();
    if(!yes){items=[];$('list').replaceChildren();hideLink();$('login').textContent='Google 로그인 준비';}
  }
  function hideLink(){$('link-box').hidden=true;$('link').value='';}
  function selection(){return items.find(p=>p.id===$('list').value);}
  function controls(){
    const item=selection();hideLink();
    for(const id of ['load','update','share','delete'])$(id).disabled=!item;
    $('revoke').disabled=!item?.shared;
  }
  async function list(preferred=$('list').value){
    items=(await api()).items;
    $('list').replaceChildren(...items.map(p=>new Option(p.name,p.id)));
    if(items.some(p=>p.id===preferred))$('list').value=preferred;
    controls();
  }
  async function run(task){
    if(busy)return;
    busy=true;$('controls').disabled=true;
    try{await task();}
    catch(error){message(error.message);}
    finally{busy=false;$('controls').disabled=false;}
  }
  async function status(){
    const result=await api('?status');
    signedIn(result.signedIn);
    if(result.signedIn)await list();
    if(!location.hash.startsWith('#preset='))message(result.signedIn?'Google 계정에 로그인했습니다.':'Google 로그인 후 다른 기기에서 프리셋을 불러올 수 있습니다.');
  }
  function googleScript(){
    if(!scriptPromise)scriptPromise=new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;
      script.onload=resolve;script.onerror=()=>{script.remove();scriptPromise=null;reject(Error('Google 로그인 버튼을 불러오지 못했습니다.'));};
      document.head.append(script);
    });
    return scriptPromise;
  }
  $('login').onclick=()=>run(async()=>{
    const {clientId,nonce}=await api('',{action:'challenge'});
    await googleScript();
    const gis=window.google.accounts.id;
    gis.initialize({client_id:clientId,nonce,callback:({credential})=>run(async()=>{
      await api('',{action:'login',credential});await status();
    })});
    $('google').replaceChildren();
    gis.renderButton($('google'),{type:'standard',theme:'outline',size:'large'});
    $('login').textContent='로그인 버튼 다시 불러오기';
    message('아래 Google 버튼으로 사용할 계정을 선택하세요.');
  });
  $('logout').onclick=()=>run(async()=>{
    await api('',{action:'logout'});window.google?.accounts.id.disableAutoSelect();signedIn(false);message('로그아웃했습니다.');
  });
  $('refresh').onclick=()=>run(status);
  $('list').onchange=controls;
  $('create').onclick=()=>run(async()=>{
    const result=await api('',{action:'create',preset:profiles.exportPreset()});
    await list(result.id);message('현재 프로필을 계정에 저장했습니다.');
  });
  $('load').onclick=()=>run(async()=>{
    const result=await api('?id='+selection().id);profiles.copyPreset(result.preset);message('내 브라우저의 새 프로필로 불러왔습니다.');
  });
  for(const action of ['update','share','revoke','delete']){
    $(action).onclick=()=>run(async()=>{
      const item=selection(),body={action,id:item.id,version:item.version};
      if(action==='update'){
        if(!window.confirm('계정의 “'+item.name+'”을 현재 화면 설정으로 덮어쓸까요?'))return;
        body.preset=profiles.exportPreset();
      }
      if(action==='delete'&&!window.confirm('계정의 “'+item.name+'”과 공유 링크를 삭제할까요?'))return;
      const result=await api('',body);await list(item.id);
      if(action==='share'){
        const url=new URL(location.href);url.search='';url.hash='preset='+result.share;
        $('link').value=url.href;$('link-box').hidden=false;$('link').select();message('선택한 링크를 복사해 공유하세요.');
      }else message({update:'계정 프리셋을 갱신했습니다.',revoke:'공유 링크를 해제했습니다.',delete:'계정 프리셋을 삭제했습니다.'}[action]);
    });
  }
  async function showPreview(token){
    const {preset}=await api('?share='+encodeURIComponent(token));
    if(location.hash!=='#preset='+token)return;
    const {name,state}=profiles.readPreset(preset);
    const tickers=state.panels.map(p=>p.security?.ticker).filter(Boolean);
    $('description').textContent='공유 프리셋 · '+name+' · 차트 '+state.panels.length+'개'+(tickers.length?' · '+tickers.join(', '):'');
    preview=preset;$('preview').hidden=false;
  }
  $('copy').onclick=()=>run(()=>{profiles.copyPreset(preview);message('공유 프리셋을 내 브라우저에 복사했습니다.');});
  function locationChanged(){
    preview=null;$('preview').hidden=true;
    if(location.hash.startsWith('#preset=')){
      const token=location.hash.slice(8);
      $('presets').open=true;
      showPreview(token).catch(error=>message(error.message));
    }
  }
  $('presets').addEventListener('toggle',()=>{
    if($('presets').open&&!initialized){
      initialized=true;run(status);
    }
  });
  window.addEventListener('hashchange',locationChanged);
  locationChanged();
};
