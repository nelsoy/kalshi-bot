// Proxy para Cloudflare Workers. Solo reenvía a Kalshi y añade CORS.
// Tu llave privada NUNCA pasa por aquí: la app firma en el celular.
const PASS = ['content-type', 'kalshi-access-key', 'kalshi-access-timestamp', 'kalshi-access-signature'];
export default {
  async fetch(req) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    // Precios de Pyth para materias primas (Kalshi liquida con Pyth). Solo lectura.
    if (u.pathname === '/pyth/history' && req.method === 'GET') {
      const r = await fetch('https://benchmarks.pyth.network/v1/shims/tradingview/history' + u.search, { headers: { 'User-Agent': 'kalshi-bot-proxy/1.1', Accept: 'application/json' } });
      const out = new Response(r.body, r); Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v)); return out;
    }
    if (!u.pathname.startsWith('/trade-api/v2/')) return new Response('no', { status: 404, headers: cors });
    const env = req.headers.get('x-kalshi-env') === 'real' ? 'https://api.elections.kalshi.com' : 'https://external-api.demo.kalshi.co';
    const h = new Headers({ 'User-Agent': 'kalshi-bot-proxy/1.0', 'Accept': 'application/json' });
    PASS.forEach((k) => { const v = req.headers.get(k); if (v) h.set(k, v); });
    const r = await fetch(env + u.pathname + u.search, { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.text() });
    const out = new Response(r.body, r); Object.entries(cors).forEach(([k, v]) => out.headers.set(k, v)); return out;
  },
};
