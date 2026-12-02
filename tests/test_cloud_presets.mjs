import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair, SignJWT} from 'jose';
import {handlePresets} from '../functions/api/presets.js';

const origin='https://viewer.example', audience='test-client', pair=await generateKeyPair('RS256');
async function token(sub,nonce,client=audience) {
  return new SignJWT({nonce}).setProtectedHeader({alg:'RS256'}).setSubject(sub)
    .setAudience(client).setIssuer('https://accounts.google.com').setIssuedAt().setExpirationTime('1h').sign(pair.privateKey);
}
function fixture(){
  const objects=new Map();
  const env={GOOGLE_CLIENT_ID:audience,MARKET_DATA:{
    async put(key,body,{onlyIf,customMetadata}){
      const old=objects.get(key);
      if(onlyIf.etagMatches?old?.etag!==onlyIf.etagMatches:old)return null;
      const object={key,etag:crypto.randomUUID(),customMetadata,json:async()=>JSON.parse(body)};
      objects.set(key,object);return object;
    },
    async list({prefix}){return {objects:[...objects.values()].filter(o=>o.key.startsWith(prefix))};},
    async get(key){return objects.get(key);}
  }};
  return async function call({query='',body,cookie='',site=origin}={}){
    const options={headers:{Cookie:cookie,Origin:site,'Content-Type':'application/json'}};
    if(body)Object.assign(options,{method:'POST',body:JSON.stringify(body)});
    return handlePresets({env,request:new Request(origin+'/api/presets'+query,options)},pair.publicKey);
  };
}
async function login(call,sub){
  const challenge=await call({body:{action:'challenge'}});
  const {nonce}=await challenge.json();
  const response=await call({cookie:challenge.headers.getSetCookie()[0].split(';')[0],
    body:{action:'login',credential:await token(sub,nonce)}});
  return response.headers.getSetCookie().find(c=>c.startsWith('__Host-orca-session=')).split(';')[0];
}
const preset=name=>({name,state:{panels:[],globalValues:{}},version:1,format:'kr-market-viewer'});
test('로그인 출처, 대상 클라이언트, 로그인 요청 nonce를 확인한다',async()=>{
  const call=fixture();
  await assert.rejects(call({body:{action:'challenge'},site:'https://other.example'}),{status:403});
  const cookie='__Host-orca-login=first';
  await assert.rejects(call({cookie,body:{action:'login',credential:await token('one','second')}}),{status:403});
  await assert.rejects(call({cookie,body:{action:'login',credential:await token('one','first','other')}}),{status:401});
  await assert.rejects(call(),{status:401});
  const session=await login(call,'one');
  assert.deepEqual(await (await call({cookie:session,query:'?status'})).json(),{signedIn:true});
  const logout=await call({cookie:session,body:{action:'logout'}});
  assert.match(logout.headers.get('Set-Cookie'),/Max-Age=0/);
});
test('소유자별 조회와 수정, 공유 사본 유지, 충돌·철회·삭제 및 슬롯 재사용',async()=>{
  const call=fixture(), alice=await login(call,'alice'),bob=await login(call,'bob');
  const op=async(cookie,body)=>(await call({cookie,body})).json();
  const {id,version}=await op(alice,{action:'create',preset:preset('원본')});
  const own=await (await call({cookie:alice})).json();
  assert.equal(own.items[0].name,'원본');
  assert.deepEqual(await (await call({cookie:bob})).json(),{items:[]});
  await assert.rejects(call({query:'?id='+id,cookie:bob}),{status:404});
  await assert.rejects(op(bob,{action:'update',id,version,preset:preset('변경')}),{status:404});
  const shared=await op(alice,{action:'share',id,version});
  assert.deepEqual(await (await call({query:'?share='+shared.share})).json(),{preset:preset('원본')});
  const edit=await op(alice,{action:'update',id,version:shared.version,preset:preset('수정본')});
  await assert.rejects(op(alice,{action:'update',id,version:shared.version,preset:preset('이전 버전')}),{status:409});
  assert.equal((await (await call({query:'?share='+shared.share})).json()).preset.name,'원본');
  const revoked=await op(alice,{action:'revoke',id,version:edit.version});
  await assert.rejects(call({query:'?share='+shared.share}),{status:404});
  const again=await op(alice,{action:'share',id,version:revoked.version});
  assert.notEqual(again.share,shared.share);
  await op(alice,{action:'delete',id,version:again.version});
  const restored=await op(alice,{action:'create',preset:preset('새 프리셋')});
  assert.equal(restored.id,id);
  await assert.rejects(call({query:'?share='+again.share}),{status:404});
});
