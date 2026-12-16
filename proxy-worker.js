// Opcional: proxy para Cloudflare Workers. Solo reenvía a Kalshi y añade CORS.
// Tu llave privada NUNCA pasa por aquí: la app firma en el celular.
export default {
  async fetch(req) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    if (!u.pathname.startsWith('/trade-api/v2/')) return new Response('no', { status: 404, headers: cors });
    const env = req.headers.get('x-kalshi-env') === 'real' ? 'https://external-api.kalshi.com' : 'https://external-api.demo.kalshi.co';
    const h = new Headers(req.headers); h.delete('x-kalshi-env'); h.delete('host');
    const r = await fetch(env + u.pathname + u.search, { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text() });
    const out = new Response(r.body, r); Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v)); return out;
  },
};
