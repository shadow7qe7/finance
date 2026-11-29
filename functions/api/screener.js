export async function onRequestGet({request,env}) {
  const previous=new URL(request.url).searchParams.get('version');
  const headers={'Cache-Control':'no-store'};
  try {
    for(let attempt=0;attempt<2;attempt++){
      const index=await env.MARKET_DATA.get('screener/v1/index.json');
      if(!index) return Response.json({error:'조건검색 자료가 아직 게시되지 않았습니다.'},{status:404,headers});
      const {version,key}=await index.json();
      if(!/^[0-9a-f]{64}$/.test(version) || key!=='screener/v1/'+version+'.json') break;
      if(previous===version) return Response.json({unchanged:true},{headers});
      const file=await env.MARKET_DATA.get(key);
      if(file) return Response.json({version,...await file.json()},{headers});
    }
  } catch {}
  return Response.json({error:'조건검색 자료를 읽지 못했습니다.'},{status:503,headers});
}
