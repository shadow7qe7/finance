export async function onRequestGet({ env }) {
  if (!env.MARKET_DATA) {
    return Response.json({ error: "MARKET_DATA 바인딩을 확인하세요." }, { status: 503 });
  }

  const file = await env.MARKET_DATA.get("status.json");
  if (!file) {
    return Response.json({ error: "버킷에 status.json이 없습니다." }, { status: 404 });
  }

  return new Response(file.body, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
