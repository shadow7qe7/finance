import { createRemoteJWKSet, jwtVerify, errors } from 'jose';

const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const sessionCookie = '__Host-orca-session';
const challengeCookie = '__Host-orca-login';
const lifetime = 600;
const maxBytes = 500000;
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const sharePattern = new RegExp('^([a-f0-9]{64})\\.([0-9]|1[0-9])\\.('+uuid+')$');

class ClientError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function check(condition, status, message) {
  if (!condition) throw new ClientError(status, message);
}
function reply(body, cookies = []) {
  const headers = new Headers({'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'});
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return Response.json(body, {headers});
}
function cookie(name, value, age) {
  return name+'='+value+'; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age='+age;
}
function readCookie(request, name) {
  return (request.headers.get('Cookie') || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1);
}
async function jsonBody(request) {
  check(request.headers.get('Content-Type')?.split(';')[0]==='application/json',415,'JSON 요청이 필요합니다.');
  const reader=request.body?.getReader();
  check(reader,400,'요청 내용이 없습니다.');
  const chunks=[]; let length=0;
  for (;;) {
    const {done,value}=await reader.read();
    if(done)break;
    length+=value.byteLength;
    if(length>maxBytes){await reader.cancel();throw new ClientError(413,'프리셋은 500KB까지 저장할 수 있습니다.');}
    chunks.push(value);
  }
  try { const value=JSON.parse(await new Blob(chunks).text()); if(value && typeof value==='object')return value; } catch {}
  throw new ClientError(400,'요청 형식을 확인하세요.');
}
async function identity(token, clientId, keys) {
  check(typeof token==='string' && token.length<4096,401,'Google 로그인이 필요합니다.');
  try {
    const {payload}=await jwtVerify(token,keys,{issuer:['accounts.google.com','https://accounts.google.com'],
      audience:clientId,algorithms:['RS256'],requiredClaims:['exp','sub','iat']});
    check(typeof payload.sub==='string' && payload.sub.length>0,401,'로그인을 다시 진행하세요.');
    return payload;
  } catch(error) {
    if(error instanceof errors.JOSEError && !(error instanceof errors.JWKSTimeout))
      throw new ClientError(401,'로그인을 다시 진행하세요.');
    throw error;
  }
}
async function ownerKey(sub) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('google:'+sub));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
function presetData(input) {
  check(input?.format==='kr-market-viewer' && input.version===1 && typeof input.name==='string' &&
    input.name.trim().length>0 && input.name.length<=60 && input.state?.globalValues &&
    Array.isArray(input.state.panels) && input.state.panels.length<=10,400,'프리셋 형식을 확인하세요.');
  return {format:input.format,version:1,name:input.name.trim(),state:input.state};
}
const prefix=owner=>'presets/v1/users/'+owner+'/';
const slotKey=(owner,slot)=>prefix(owner)+slot;
const validSlot=slot=>typeof slot==='string' && /^(?:[0-9]|1[0-9])$/.test(slot);
const conflict=()=>new ClientError(409,'다른 기기에서 프리셋이 변경되었습니다. 목록을 새로 확인하세요.');

// Keep the private preset and its optional immutable share snapshot in one R2
// object. An ETag-conditional replacement also revokes the link atomically.
async function put(bucket,key,record,etag) {
  return bucket.put(key,JSON.stringify(record),{
    onlyIf:etag?{etagMatches:etag}:{etagDoesNotMatch:'*'},
    customMetadata:record.preset?{name:encodeURIComponent(record.preset.name), shared:record.share?'1':'0'}:{}
  });
}
async function privateList(bucket,owner) {
  const folder=prefix(owner);
  const result=await bucket.list({prefix:folder,include:['customMetadata']});
  return result.objects.filter(o=>o.customMetadata?.name).map(o=>({
    id:o.key.slice(folder.length),name:decodeURIComponent(o.customMetadata.name),version:o.etag,
    shared:o.customMetadata.shared==='1'
  }));
}
async function createPreset(bucket,owner,input) {
  const preset=presetData(input);
  const existing=await bucket.list({prefix:prefix(owner),include:['customMetadata']});
  const slots=new Map(existing.objects.map(o=>[o.key,o]));
  for(let i=0;i<20;i++) {
    const id=String(i), key=slotKey(owner,id), previous=slots.get(key);
    if(previous?.customMetadata?.name)continue;
    const result=await put(bucket,key,{preset,revision:crypto.randomUUID()},previous?.etag);
    if(result)return reply({id,version:result.etag});
  }
  throw new ClientError(409,'계정 프리셋은 최대 20개입니다. 목록을 새로 확인하세요.');
}
export async function handlePresets({request,env}, keys=googleKeys) {
  const url=new URL(request.url), bucket=env.MARKET_DATA, clientId=env.GOOGLE_CLIENT_ID;
  check(bucket,503,'MARKET_DATA 연결을 확인하세요.');
  const share=url.searchParams.get('share');
  if(request.method==='GET' && share!==null) {
    const match=share.match(sharePattern);
    check(match,404,'공유 링크를 찾을 수 없습니다.');
    const file=await bucket.get(slotKey(match[1],match[2]));
    const record=file && await file.json();
    check(record?.share?.token===match[3],404,'공유가 종료되었거나 잘못된 링크입니다.');
    return reply({preset:record.share.preset});
  }
  check(clientId,503,'GOOGLE_CLIENT_ID 설정 후 Pages를 배포하세요.');
  check(['GET','POST'].includes(request.method),405,'지원하지 않는 요청입니다.');
  let body;
  if(request.method==='POST'){
    check(request.headers.get('Origin')===url.origin,403,'사이트에서 다시 시도하세요.');
    body=await jsonBody(request);
    if(body.action==='challenge'){
      const nonce=crypto.randomUUID();
      return reply({nonce,clientId},[cookie(challengeCookie,nonce,lifetime)]);
    }
    if(body.action==='login'){
      const claims=await identity(body.credential,clientId,keys);
      const nonce=readCookie(request,challengeCookie);
      check(nonce && nonce===claims.nonce,403,'로그인 요청이 만료되었습니다. 다시 시도하세요.');
      return reply({signedIn:true},[cookie(challengeCookie,'',0),
        cookie(sessionCookie,body.credential,Math.max(0,Math.min(3600,claims.exp-Math.floor(Date.now()/1000))))]);
    }
    if(body.action==='logout')return reply({signedIn:false},[cookie(sessionCookie,'',0),cookie(challengeCookie,'',0)]);
  }
  const token=readCookie(request,sessionCookie);
  const status=request.method==='GET' && url.searchParams.has('status');
  if(status && !token)return reply({signedIn:false});
  let claims;
  try { claims=await identity(token,clientId,keys); }
  catch(error){if(status && error.status===401)return reply({signedIn:false},[cookie(sessionCookie,'',0)]);throw error;}
  const owner=await ownerKey(claims.sub);
  if(status)return reply({signedIn:true});
  if(!body && !url.searchParams.has('id'))return reply({items:await privateList(bucket,owner)});
  if(body?.action==='create')return createPreset(bucket,owner,body.preset);
  const id=body?body.id:url.searchParams.get('id');
  check(validSlot(id),400,'프리셋을 선택하세요.');
  const key=slotKey(owner,id),file=await bucket.get(key), record=file && await file.json();
  check(record?.preset,404,'프리셋을 찾을 수 없습니다.');
  const link=token=>owner+'.'+id+'.'+token;
  if(!body)return reply({preset:record.preset,version:file.etag,share:record.share?link(record.share.token):null});
  if(body.version!==file.etag)throw conflict();
  let next={...record,revision:crypto.randomUUID()};
  switch(body.action){
    case 'update': next.preset=presetData(body.preset);break;
    case 'share': if(record.share)return reply({share:link(record.share.token),version:file.etag});
      next.share={token:crypto.randomUUID(),preset:record.preset};break;
    case 'revoke': delete next.share;break;
    case 'delete': next={revision:next.revision};break;
    default: throw new ClientError(400,'지원하지 않는 작업입니다.');
  }
  const written=await put(bucket,key,next,file.etag);
  if(!written)throw conflict();
  return reply({version:written.etag,share:next.share?link(next.share.token):null});
}
export async function onRequest(context) {
  try{return await handlePresets(context);}
  catch(error){return Response.json({error:error.status && error instanceof ClientError?error.message:'프리셋 서비스 연결을 확인하세요.'},
    {status:error instanceof ClientError?error.status:503,headers:{'Cache-Control':'no-store'}});}
}
