// Kalshi Bot 15m — bot en la nube para Cloudflare Workers. Pega TODO este archivo en el editor del Worker.
// Generado a partir de core.js + worker-src.js
// Lógica pura del bot (sin DOM). Funciona en navegador y en Node para pruebas.
(function (root) {
  const Core = {};

  Core.normCdf = function (x) {
    // Aproximación de Abramowitz-Stegun
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const d = 0.3989423 * Math.exp(-x * x / 2);
    const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
    return x > 0 ? 1 - p : p;
  };

  Core.rsi = function (closes, n = 14) {
    if (closes.length < n + 1) return 50;
    let g = 0, l = 0;
    for (let i = closes.length - n; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) g += d; else l -= d;
    }
    if (l === 0) return 100;
    const rs = g / l;
    return 100 - 100 / (1 + rs);
  };

  // closes: cierres de 1 minuto, el más reciente al final
  Core.features = function (closes) {
    const n = closes.length;
    const last = closes[n - 1];
    const mom = (k) => (n > k ? (last / closes[n - 1 - k] - 1) : 0);
    const rets = [];
    for (let i = Math.max(1, n - 30); i < n; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
    const mean = rets.reduce((a, b) => a + b, 0) / (rets.length || 1);
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length || 1);
    return {
      last,
      mom1: mom(1), mom3: mom(3), mom5: mom(5), mom10: mom(10),
      rsi: Core.rsi(closes, 14),
      sigmaPerMin: Math.max(Math.sqrt(variance), 1e-5),
    };
  };

  // Probabilidad de que el precio al cierre quede por ENCIMA del strike (contrato SÍ)
  Core.probYes = function (f, strike, minutesLeft) {
    const m = Math.max(minutesLeft, 0.25);
    const sd = f.sigmaPerMin * Math.sqrt(m);
    const dist = Math.log(f.last / strike);
    // pequeña inclinación por momentum (máx ±0.5 desviaciones) y RSI extremo (contrarian leve)
    let tilt = 0;
    tilt += Math.max(-0.4, Math.min(0.4, (f.mom3 / (f.sigmaPerMin * Math.sqrt(3))) * 0.15));
    if (f.rsi > 80) tilt -= 0.1;
    if (f.rsi < 20) tilt += 0.1;
    const z = dist / sd + tilt;
    const p = Core.normCdf(z);
    const pc = Math.min(0.97, Math.max(0.03, p));
    return { p: pc, z, confidence: Math.min(1, Math.abs(pc - 0.5) * 2) };
  };

  // Comisión aproximada de Kalshi para quien toma liquidez: 0.07 * C * P * (1-P), redondeo hacia arriba al centavo
  Core.fee = function (price, contracts) {
    return Math.ceil(0.07 * contracts * price * (1 - price) * 100 - 1e-9) / 100;
  };

  // Elige lado y calcula ventaja neta. yesAsk/noAsk en dólares (0-1)
  Core.edge = function (pYes, yesAsk, noAsk) {
    const feeY = Core.fee(yesAsk, 1), feeN = Core.fee(noAsk, 1);
    const eYes = pYes - yesAsk - feeY;
    const eNo = (1 - pYes) - noAsk - feeN;
    return eYes >= eNo
      ? { side: 'yes', price: yesAsk, p: pYes, net: eYes }
      : { side: 'no', price: noAsk, p: 1 - pYes, net: eNo };
  };

  // Kelly fraccionado. Devuelve número de contratos.
  Core.size = function ({ p, price, balance, kellyFraction = 0.2, maxContracts = 10, maxDollars = 5 }) {
    const f = (p - price) / (1 - price);
    if (!(f > 0)) return 0;
    const dollars = Math.min(balance * f * kellyFraction, maxDollars);
    const n = Math.floor(dollars / price);
    return Math.max(0, Math.min(n, maxContracts));
  };

  // Meta por hora: con el plan de 6 ganadas y 2 perdidas por hora, cuántos contratos hacen falta a este precio.
  // Es un tamaño FIJO por precio: no aumenta después de perder (eso sería martingala).
  Core.goalPerContract = function (price, cfg) {
    const W = cfg.goalWins || 6, L = cfg.goalLosses || 2, f = Core.fee(price, 1);
    return W * (1 - price) - L * price - (W + L) * f;
  };
  Core.goalSize = function (price, cfg) {
    const per = Core.goalPerContract(price, cfg);
    return per > 0 ? Math.ceil((cfg.goalHour || 9) / per) : 0;
  };

  // Fases dentro de la ventana de 15 minutos
  Core.phase = function (elapsedMin) {
    if (elapsedMin < 7) return { name: 'Observación', trade: false, mult: 1 };
    if (elapsedMin < 9) return { name: 'Confirmación', trade: false, mult: 1 };
    if (elapsedMin < 12) return { name: 'Activa', trade: true, mult: 1 };
    if (elapsedMin < 14) return { name: 'Tardía', trade: true, mult: 1.3 };
    return { name: 'Final', trade: false, mult: 1 };
  };

  // Decisión completa. Devuelve {action:'buy'|'skip', reason, ...}
  Core.decide = function (ctx, cfg) {
    const { pYes, confidence, yesAsk, noAsk, elapsedMin, secsLeft, state, balance } = ctx;
    const ph = Core.phase(elapsedMin);
    // startMin: minuto desde el que puede comprar (5, 7 o 9). Sin él, usa las fases de siempre.
    const canTrade = cfg.startMin != null ? elapsedMin >= cfg.startMin && elapsedMin < 14 : ph.trade;
    if (!canTrade) return { action: 'skip', reason: elapsedMin < 14 ? 'Espera al minuto ' + (cfg.startMin != null ? cfg.startMin : 9) + ' (fase ' + ph.name + ')' : 'Fase ' + ph.name + ': sin entradas' };
    if (secsLeft <= 60) return { action: 'skip', reason: 'Menos de 60 s para cerrar' };
    if (confidence < cfg.minConfidence) return { action: 'skip', reason: 'Confianza baja (' + (confidence * 100).toFixed(0) + '%)' };
    if (!(yesAsk > 0 && noAsk > 0)) return { action: 'skip', reason: 'Sin precios en Kalshi' };
    const e = Core.edge(pYes, yesAsk, noAsk);
    const need = cfg.minEdge * ph.mult;
    // Corrección por historial: solo puede BAJAR la probabilidad del lado elegido (nunca crea una compra nueva)
    if (ctx.corr && cfg.corrOn !== false && e.net >= need) {
      const p2 = Core.corregir(e.p, ctx.corr);
      if (p2 < e.p) {
        e.pModelo = e.p; e.net -= e.p - p2; e.p = p2;
        if (e.net < need) return { action: 'skip', reason: 'El modelo exagera en este rango: ' + Math.round(e.pModelo * 100) + '% corregido a ' + Math.round(p2 * 100) + '%', edge: e };
      }
    }
    if (e.net < need) return { action: 'skip', reason: 'Ventaja ' + (e.net * 100).toFixed(1) + '% < ' + (need * 100).toFixed(1) + '%', edge: e };
    if (e.price < cfg.minPrice) return { action: 'skip', reason: 'Precio muy bajo (' + e.price.toFixed(2) + ')', edge: e };
    if (e.price > cfg.maxPrice) return { action: 'skip', reason: 'Precio muy alto (' + e.price.toFixed(2) + ')', edge: e };
    // chequeos de riesgo
    if (balance < cfg.minBalance) return { action: 'skip', reason: 'Saldo bajo el mínimo', edge: e };
    if (state.dayPnl <= -cfg.maxDailyLoss) return { action: 'skip', reason: 'Pérdida diaria máxima alcanzada', edge: e };
    if (state.exposure >= cfg.maxExposure) return { action: 'skip', reason: 'Exposición máxima', edge: e };
    if (state.openPositions >= cfg.maxPositions) return { action: 'skip', reason: 'Demasiadas posiciones abiertas', edge: e };
    if (state.tradesToday >= cfg.maxTradesPerDay) return { action: 'skip', reason: 'Límite de operaciones del día', edge: e };
    if (state.lossStreak >= cfg.maxLossStreak) return { action: 'skip', reason: 'Racha de pérdidas', edge: e };
    if (state.windowBlock) return { action: 'skip', reason: state.windowBlock, edge: e };
    if (state.alreadyInWindow) return { action: 'skip', reason: 'Ya operaste esta ventana', edge: e };
    let n = Core.size({ p: e.p, price: e.price, balance, kellyFraction: cfg.kelly, maxContracts: cfg.maxContracts, maxDollars: Math.min(cfg.maxPerTrade, cfg.maxExposure - state.exposure) });
    if (cfg.goalOn) { // modo meta por hora: tamaño fijo según la meta, siempre dentro de los límites (nunca sube tras perder)
      const g = Core.goalSize(e.price, cfg), cap = Math.floor(Math.min(cfg.maxPerTrade, cfg.maxExposure - state.exposure) / e.price);
      if (!(g > 0)) return { action: 'skip', reason: 'Meta: a $' + e.price.toFixed(2) + ' el plan 6 ganadas/2 perdidas no deja ganancia', edge: e };
      n = Math.max(0, Math.min(g, cfg.maxContracts, cap));
    }
    if (n < 1) return { action: 'skip', reason: 'Tamaño calculado = 0', edge: e };
    return { action: 'buy', side: e.side, price: e.price, contracts: n, edge: e, reason: 'Ventaja ' + (e.net * 100).toFixed(1) + '%' };
  };

  // ---------- Firma de Kalshi ----------
  const b64 = (buf) => { let s = ''; new Uint8Array(buf).forEach((c) => (s += String.fromCharCode(c))); return (typeof btoa !== 'undefined' ? btoa(s) : Buffer.from(s, 'binary').toString('base64')); };
  const unb64 = (s) => { const bin = typeof atob !== 'undefined' ? atob(s) : Buffer.from(s, 'base64').toString('binary'); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };

  function derLen(n) {
    if (n < 128) return [n];
    const b = []; while (n > 0) { b.unshift(n & 255); n >>= 8; }
    return [0x80 | b.length, ...b];
  }
  // Envuelve una llave RSA PKCS#1 en PKCS#8 (WebCrypto solo importa PKCS#8)
  Core.pkcs1ToPkcs8 = function (pkcs1) {
    const algId = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
    const oct = [0x04, ...derLen(pkcs1.length)];
    const inner = [0x02, 0x01, 0x00, ...algId, ...oct];
    const total = inner.length + pkcs1.length;
    const out = new Uint8Array(1 + derLen(total).length + total);
    let o = 0; out[o++] = 0x30; derLen(total).forEach((x) => (out[o++] = x));
    inner.forEach((x) => (out[o++] = x)); out.set(pkcs1, o);
    return out;
  };

  Core.importKey = async function (pem, subtle) {
    subtle = subtle || (root.crypto && root.crypto.subtle);
    const isPkcs1 = /BEGIN RSA PRIVATE KEY/.test(pem);
    const body = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    let der = unb64(body);
    if (isPkcs1) der = Core.pkcs1ToPkcs8(der);
    try {
      const key = await subtle.importKey('pkcs8', der, { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['sign']);
      return { key, type: 'rsa' };
    } catch (e1) {
      try {
        const key = await subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
        return { key, type: 'ed25519' };
      } catch (e2) {
        throw new Error('No pude leer la llave privada (RSA o Ed25519 en formato PEM).');
      }
    }
  };

  // path SIN query. Devuelve headers de Kalshi.
  Core.signHeaders = async function (k, keyId, method, path, subtle, nowMs) {
    subtle = subtle || (root.crypto && root.crypto.subtle);
    const ts = String(nowMs || Date.now());
    const msg = new TextEncoder().encode(ts + method.toUpperCase() + path.split('?')[0]);
    const sig = k.type === 'rsa'
      ? await subtle.sign({ name: 'RSA-PSS', saltLength: 32 }, k.key, msg)
      : await subtle.sign({ name: 'Ed25519' }, k.key, msg);
    return { 'KALSHI-ACCESS-KEY': keyId, 'KALSHI-ACCESS-TIMESTAMP': ts, 'KALSHI-ACCESS-SIGNATURE': b64(sig) };
  };

  Core.ASSETS = [
    { sym: 'BTC', name: 'Bitcoin', series: 'KXBTC15M', cb: 'BTC-USD' },
    { sym: 'ETH', name: 'Ethereum', series: 'KXETH15M', cb: 'ETH-USD' },
    { sym: 'SOL', name: 'Solana', series: 'KXSOL15M', cb: 'SOL-USD' },
    { sym: 'XRP', name: 'XRP', series: 'KXXRP15M', cb: 'XRP-USD' },
    { sym: 'DOGE', name: 'Dogecoin', series: 'KXDOGE15M', cb: 'DOGE-USD' },
    { sym: 'BNB', name: 'BNB', series: 'KXBNB15M', cb: 'BNB-USD' },
    { sym: 'HYPE', name: 'Hyperliquid', series: 'KXHYPE15M', cb: 'HYPE-USD' },
    { sym: 'ZEC', name: 'Zcash', series: 'KXZEC15M', cb: 'ZEC-USD' },
    { sym: 'NEAR', name: 'NEAR', series: 'KXNEAR15M', cb: 'NEAR-USD' },
    // Materias primas de 15 min: Kalshi liquida con Pyth (vela de 1 minuto). Pyth ya cobra por sus datos,
    // así que el precio sale gratis de Hyperliquid y se ajusta al nivel de Pyth con el strike (ver Core.rebase).
    { sym: 'ORO', name: 'Oro', series: 'KXGOLD15M', hl: 'xyz:GOLD' },
    { sym: 'PLATA', name: 'Plata', series: 'KXSILVER15M', hl: 'xyz:SILVER' },
    { sym: 'PLATINO', name: 'Platino', series: 'KXPLATINUM15M', hl: 'xyz:PLATINUM' },
    { sym: 'PALADIO', name: 'Paladio', series: 'KXPALLADIUM15M', hl: 'xyz:PALLADIUM' },
    { sym: 'WTI', name: 'Petróleo WTI', series: 'KXWTI15M', hl: 'xyz:CL' },
    { sym: 'BRENT', name: 'Petróleo Brent', series: 'KXBRENT15M', hl: 'xyz:BRENTOIL' },
    { sym: 'GAS', name: 'Gas natural', series: 'KXNATGAS15M', hl: 'xyz:NATGAS' },
    { sym: 'CAFE', name: 'Café', series: 'KXCOFFEE15M', nofeed: true },
  ];

  // Velas de 1 min de Hyperliquid -> [[segundos de apertura, cierre], ...]
  Core.hlCloses = function (candles) {
    return (Array.isArray(candles) ? candles : []).map((x) => [Math.floor(Number(x.t) / 1000), parseFloat(x.c)]);
  };
  // Kalshi pone el strike = cierre de la vela de Pyth que termina al abrir la ventana.
  // Escala los precios de otra fuente para que esa misma vela valga exactamente el strike.
  Core.rebase = function (closes, t, strike, openMs) {
    let base = null;
    for (let i = 0; i < t.length; i++) if (t[i] * 1000 <= openMs - 60000) base = closes[i];
    if (!(base > 0) || !(strike > 0)) return { ok: false, why: 'sin precio al abrir la ventana' };
    const k = strike / base;
    if (Math.abs(k - 1) > 0.05) return { ok: false, why: 'la fuente gratis difiere más de 5% de Pyth' };
    return { ok: true, k, closes: closes.map((c) => c * k) };
  };

  // Stop-loss opcional: sale si el bid de tu lado cae pct% bajo tu precio de entrada
  Core.stopHit = function (entry, bid, pct) {
    if (!(pct > 0) || !(bid >= 0)) return false;
    return bid <= entry * (1 - pct / 100) + 1e-9;
  };
  // Toma de ganancia: vende si al precio de venta (bid) la ganancia NETA (ya con comisiones) llega a pct% de lo invertido
  Core.tpHit = function (entry, bid, n, pct) {
    if (!(pct > 0) || !(bid > 0) || !(entry > 0)) return false;
    return Core.pnlExit(entry, bid, n) >= entry * n * pct / 100 - 1e-9;
  };
  // P&L con comisión de entrada y de salida
  Core.pnlExit = function (entry, exit, n) {
    return (exit - entry) * n - Core.fee(entry, n) - Core.fee(exit, n);
  };

  Core.defaults = {
    minEdge: 0.05, minConfidence: 0.3, minPrice: 0.25, maxPrice: 0.60,
    kelly: 0.2, maxContracts: 10, maxPerTrade: 5, maxExposure: 20,
    maxDailyLoss: 10, maxPositions: 3, stopLossOn: false, stopLossPct: 30, maxTradesPerDay: 20, maxLossStreak: 4, minBalance: 5,
    maxPerWindow: 3, cooldownSec: 90, startMin: 9,
    goalOn: false, goalHour: 9, goalMinHour: 7, goalWins: 6, goalLosses: 2, accountStopPct: 50, afterReal: 'demo', realGoalDay: 0, tpOn: true, tpPct: 10, corrOn: true,
  };

  // ---------- Laboratorio de estrategias ----------
  // 27 combinaciones que se prueban a la vez con 1 contrato virtual cada una (sin dinero).
  Core.LAB = (function () {
    const v = [];
    for (const startMin of [5, 7, 9]) for (const minEdge of [0.02, 0.04, 0.06]) for (const maxPrice of [0.6, 0.75, 0.85])
      v.push({ id: startMin + '|' + Math.round(minEdge * 100) + '|' + Math.round(maxPrice * 100), startMin, minEdge, maxPrice });
    return v;
  })();
  Core.labVariant = (id) => Core.LAB.find((v) => v.id === id) || null;
  // Resultado de 1 contrato comprado a `price`, con comisión de entrada
  Core.labPnl = function (price, won) {
    const f = Core.fee(price, 1);
    return { pnl: (won ? 1 - price : -price) - f, cost: price + f };
  };
  // ---------- Día de Houston ----------
  // Los límites diarios se reinician a la medianoche de Houston (antes: 6 o 7 p. m., por usar hora UTC).
  Core.dia = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms == null ? Date.now() : ms));
  // ---------- ¿El modelo acierta lo que dice? ----------
  // cal = { "60": [n, ganadas, suma de probabilidades, suma de (p - resultado)^2] } en rangos de 10 puntos.
  Core.calRango = (p) => String(Math.min(9, Math.floor(p * 10 + 1e-9)) * 10);
  Core.calSuma = function (cal, p, won) {
    const t = cal[Core.calRango(p)] || (cal[Core.calRango(p)] = [0, 0, 0, 0]);
    t[0]++; t[1] += won ? 1 : 0; t[2] = +(t[2] + p).toFixed(4); t[3] = +(t[3] + (p - (won ? 1 : 0)) ** 2).toFixed(4);
  };
  // Corrige solo si hay 30+ casos, exagera 5+ puntos y la diferencia no parece suerte (z >= 1.64)
  Core.calInforme = function (cal, minN = 30) {
    return Object.keys(cal || {}).sort().map((k) => {
      const [n, w, sp, sb] = cal[k], dice = sp / n, acierta = w / n, exagera = dice - acierta;
      const z = exagera / Math.sqrt(Math.max(dice * (1 - dice), 1e-6) / n);
      return { rango: Number(k), n, dice, acierta, exagera, brier: sb / n, corrige: n >= minN && exagera >= 0.05 && z >= 1.64 };
    });
  };
  Core.corregir = function (p, cal) {
    const r = Core.calInforme(cal).find((x) => String(x.rango) === Core.calRango(p));
    return r && r.corrige ? Math.max(0.01, p - r.exagera) : p;
  };
  // ---------- Dos salidas y confirmación ----------
  // Agregado de resultados: [n, suma, suma de cuadrados, ganadas]
  Core.agSuma = function (t, x) { t[0]++; t[1] = +(t[1] + x).toFixed(4); t[2] = +(t[2] + x * x).toFixed(6); t[3] += x > 0 ? 1 : 0; return t; };
  Core.agT = function (t) { // cuántas veces supera la ganancia media a su margen de error
    if (!t || t[0] < 2) return 0;
    const m = t[1] / t[0], v = (t[2] - t[0] * m * m) / (t[0] - 1);
    return v > 1e-9 ? m / Math.sqrt(v / t[0]) : 0;
  };
  Core.CONF_MIN = 30;  // operaciones para poder ser candidata
  Core.CONF_N = 100;   // operaciones NUEVAS para confirmarla
  Core.CONF_T = 1.28;
  // Elige candidata con los datos viejos; solo cuentan para confirmarla compras hechas DESPUÉS de elegirla.
  Core.confElige = function (L, now) {
    if (L.conf) return L.conf;
    const no = L.fallos || []; let best = null;
    for (const id of Object.keys(L.sal || {})) for (const x of ['h', 't']) {
      const t = L.sal[id][x];
      if (t[0] < Core.CONF_MIN || !(t[1] > 0) || no.includes(id + '/' + x)) continue;
      if (!best || t[1] > best.g) best = { v: id, x, g: t[1] };
    }
    if (best) L.conf = { v: best.v, x: best.x, at: now, t: [0, 0, 0, 0], ok: false };
    return L.conf || null;
  };
  // Devuelve 'ok' al confirmarse, 'no' al descartarse, '' si sigue en prueba
  Core.confSuma = function (L, pnl) {
    const c = L.conf; Core.agSuma(c.t, pnl);
    const fuera = () => { (L.fallos || (L.fallos = [])).push(c.v + '/' + c.x); L.conf = null; return 'no'; };
    if (c.ok) return c.t[1] > 0 ? '' : fuera(); // ya confirmada: si deja de ganar, se retira
    if (c.t[0] < Core.CONF_N) return '';
    if (c.t[1] > 0 && Core.agT(c.t) >= Core.CONF_T) { c.ok = true; return 'ok'; }
    return fuera();
  };
  Core.salidaTxt = (x, pct) => (x === 'h' ? 'mantener hasta el cierre' : 'vender en +' + (pct || 10) + '%');
  // Informe: ordena las combinaciones y mide si la ventaja es real o puede ser suerte
  Core.labReport = function (lab, minN = 30) {
    const st = (lab && lab.st) || {}, by = (lab && lab.bySym) || {};
    const rows = Core.LAB.map((v) => {
      const [n, w, pnl, cost] = st[v.id] || [0, 0, 0, 0];
      const wr = n ? w / n : 0, need = n ? cost / n : 0; // para no perder hay que acertar más que el costo promedio
      const z = n && need > 0 && need < 1 ? (wr - need) / Math.sqrt((need * (1 - need)) / n) : 0;
      return Object.assign({}, v, { n, w, wr, need, pnl, cost, roi: cost ? pnl / cost : 0, avg: n ? pnl / n : 0, z, sym: by[v.id] || {} });
    });
    const ready = rows.filter((r) => r.n >= minN).sort((a, b) => b.pnl - a.pnl);
    const rest = rows.filter((r) => r.n < minN).sort((a, b) => b.n - a.n || b.pnl - a.pnl);
    const total = rows.reduce((s, r) => s + r.n, 0);
    return { rows: ready.concat(rest), best: ready[0] || null, total, minN, pending: !lab ? 0 : Array.isArray(lab.pend) ? lab.pend.length : Number(lab.pend) || 0, since: lab && lab.since };
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core; else root.Core = Core;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// ===================== BOT EN LA NUBE (Cloudflare Worker) =====================
// Corre cada minuto con un Cron Trigger, aunque el celular esté apagado.
// Necesita en Cloudflare: KV con nombre de enlace BOT, y estos secretos:
//   CONTROL_TOKEN (tu clave para controlar el bot desde la app)
//   KALSHI_KEY_ID_DEMO / KALSHI_PRIVATE_KEY_DEMO   (opcionales, para Demo)
//   KALSHI_KEY_ID_REAL / KALSHI_PRIVATE_KEY_REAL   (opcionales, para Real)
//   ALLOW_REAL = "si" solo si aceptas que el bot de la nube use dinero real.
const Core = globalThis.Core;
const BASE = { demo: 'https://external-api.demo.kalshi.co', real: 'https://api.elections.kalshi.com' };
const VERSION = 'nube-8';
const MAX_VELA_MS = 120000; // no compra con un precio de más de 2 minutos
const money = (x) => (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2);
const today = () => Core.dia(); // día de Houston
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type,x-token', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: Object.assign({ 'content-type': 'application/json' }, cors) });

function defaults() {
  return {
    settings: { run: false, lab: true, mode: 'sim', assets: { BTC: true, ETH: true }, cfg: Object.assign({}, Core.defaults) },
    state: { simBalance: 100, positions: [], history: [], day: '', dayPnl: {}, dayWon: {}, dayLost: {}, nWon: {}, nLost: {}, tradesToday: 0, lossStreak: 0, windows: {}, log: [], lastRun: 0, lastErr: '', balance: null },
  };
}
async function load(env) {
  const d = defaults();
  const s = (await env.BOT.get('settings', 'json')) || {};
  const st = (await env.BOT.get('state', 'json')) || {};
  const settings = Object.assign(d.settings, s); settings.cfg = Object.assign({}, Core.defaults, s.cfg || {});
  const state = Object.assign(d.state, st);
  // 'intentos' se guarda ANTES de enviar cada orden. Si el bot se cortó a medias, aquí se recupera como orden en duda.
  if (!Array.isArray(state.dudas)) state.dudas = [];
  if (!Array.isArray(state.vistos)) state.vistos = [];
  const intentos = ((await env.BOT.get('intentos', 'json')) || []).filter((x) => !state.vistos.includes(x.coid));
  for (const x of intentos) {
    if (x.tipo === 'compra') { if (!state.dudas.some((q) => q.coid === x.coid)) state.dudas.push(x); continue; }
    if (state.positions.some((p) => p.venta && p.venta.coid === x.coid)) continue;
    const p = state.positions.find((q) => !q.done && !q.venta && q.ticker === x.ticker && q.side === x.side && q.at === x.posAt && q.n === x.n && q.mode === x.mode);
    if (p) p.venta = x; else state.vistos.push(x.coid);
  }
  return { settings, state, intentos };
}
const saveAll = (env, B) => Promise.all([env.BOT.put('settings', JSON.stringify(B.settings)), env.BOT.put('state', JSON.stringify(B.state))]);

// Resumen de la prueba de filtros en papel, para el registro y el chat
function filtTexto(F) {
  if (!F) return 'PRUEBA DE FILTROS EN PAPEL: sin datos todavía.';
  const nom = { base: 'tu estrategia', impulso: 'con impulso de 3 min', lado: 'con pausa por lado repetido' };
  return 'PRUEBA DE FILTROS EN PAPEL (1 contrato hasta el cierre, no afecta compras): ' + ['base', 'impulso', 'lado'].map((v) => {
    const t = F.st[v] || [0, 0, 0, 0];
    return nom[v] + ': ' + t[0] + ' ops' + (t[0] ? ', aciertos ' + Math.round(t[1] / t[0] * 100) + '% (necesita ' + Math.round(t[3] / t[0] * 100) + '%), neto ' + money(t[2]) + ', por operación ' + (t[2] / t[0] * 100).toFixed(1) + '¢' : '');
  }).join(' · ') + '. Con menos de 30 operaciones no hay conclusión.';
}

function makeBot(env, B) {
  const S = B.settings, D = B.state;
  const mode = () => (S.mode === 'real' && env.ALLOW_REAL !== 'si' ? 'sim' : S.mode);
  const envOf = () => (mode() === 'real' ? 'real' : 'demo');
  const pubEnv = () => (mode() === 'demo' ? 'demo' : 'real');
  const keyOf = (e) => ({ id: env['KALSHI_KEY_ID_' + e.toUpperCase()] || '', pem: env['KALSHI_PRIVATE_KEY_' + e.toUpperCase()] || '' });
  const keyObj = {};
  const log = (t, cls) => { D.log.unshift({ t: Date.now(), m: '[' + mode().toUpperCase() + '] ' + t, c: cls || '' }); if (D.log.length > 80) D.log.length = 80; };
  const pnlToday = () => D.dayPnl[mode()] || 0;
  // contadores por cuenta (sim / demo / real)
  if (typeof D.tradesToday !== 'object' || !D.tradesToday) D.tradesToday = {};
  if (typeof D.lossStreak !== 'object' || !D.lossStreak) D.lossStreak = {};
  const cnt = (k, m) => D[k][m || mode()] || 0;
  function addPnl(x) {
    const m = mode(); D.dayPnl[m] = pnlToday() + x;
    const k = x >= 0 ? 'dayWon' : 'dayLost', n = x >= 0 ? 'nWon' : 'nLost';
    D[k][m] = (D[k][m] || 0) + Math.abs(x); D[n][m] = (D[n][m] || 0) + 1;
  }
  function rollDay() {
    // Al actualizar desde nube-7 el día guardado está en UTC: se convierte sin borrar los límites ya usados
    if (!D.diaHouston) { if (D.day === new Date().toISOString().slice(0, 10)) D.day = today(); D.diaHouston = true; }
    if (D.day !== today()) { D.day = today(); D.dayStart = Date.now(); D.dayPnl = {}; D.dayWon = {}; D.dayLost = {}; D.nWon = {}; D.nLost = {}; D.tradesToday = {}; D.lossStreak = {}; D.windows = {}; }
  }

  // Si una ORDEN falla sin respuesta clara (corte, 5xx, respuesta rota, id repetido), el error lleva duda=true:
  // Kalshi pudo haberla ejecutado. Un rechazo claro (otros 4xx) no lleva duda.
  async function kreq(method, path, body, signed, cuenta) {
    const e = cuenta || envOf(), headers = { 'Content-Type': 'application/json', 'User-Agent': 'kalshi-bot-nube/1.0', Accept: 'application/json' };
    if (signed) {
      const k = keyOf(e);
      if (!k.id || !k.pem) throw new Error('Falta la llave ' + e.toUpperCase() + ' en los secretos del Worker');
      if (!keyObj[e]) keyObj[e] = await Core.importKey(k.pem.replace(/\\n/g, '\n'));
      Object.assign(headers, await Core.signHeaders(keyObj[e], k.id, method, path));
    }
    const enDuda = (m) => Object.assign(new Error(m), { duda: true });
    let r, txt;
    try {
      r = await fetch(BASE[e] + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
      txt = await r.text();
    } catch (x) { throw enDuda('Kalshi no respondió (' + String((x && x.message) || x).slice(0, 80) + ')'); }
    if (!r.ok) {
      const m = 'Kalshi ' + r.status + ': ' + txt.slice(0, 160);
      throw r.status >= 500 || r.status === 408 || r.status === 409 ? enDuda(m) : new Error(m);
    }
    try { return txt ? JSON.parse(txt) : {}; } catch (x) { throw enDuda('respuesta incompleta de Kalshi'); }
  }
  async function pub(path) {
    const r = await fetch(BASE[pubEnv()] + path, { headers: { 'User-Agent': 'kalshi-bot-nube/1.0', Accept: 'application/json' } });
    if (!r.ok) throw new Error('Kalshi ' + r.status); return r.json();
  }
  // Kalshi V2 (desde 2026 la ruta vieja /portfolio/orders devuelve 410).
  // V2 cotiza todo desde el lado YES: comprar YES o vender NO = 'bid'; comprar NO o vender YES = 'ask'.
  // priceDollars es el precio del lado propio (yes o no). IOC: lo que no se llena se cancela solo.
  function orderV2(ticker, action, side, count, priceDollars) {
    const c = Math.min(99, Math.max(1, Math.round(priceDollars * 100)));
    const yesC = side === 'yes' ? c : 100 - c;
    const bidYes = (action === 'buy' && side === 'yes') || (action === 'sell' && side === 'no');
    const body = { ticker, side: bidYes ? 'bid' : 'ask', count: String(Math.max(1, Math.floor(count))), price: (yesC / 100).toFixed(2),
      time_in_force: 'immediate_or_cancel', self_trade_prevention_type: 'taker_at_cross',
      client_order_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) };
    if (action === 'sell') body.reduce_only = true;
    return body;
  }
  const ORDERS_V2 = '/trade-api/v2/portfolio/events/orders';
  const px = (m, k) => { const d = m[k + '_dollars']; if (d != null && d !== '') return parseFloat(d); return m[k] != null ? m[k] / 100 : 0; };
  async function getMarket(a) {
    const j = await pub('/trade-api/v2/markets?series_ticker=' + a.series + '&status=open&limit=10');
    const ms = (j.markets || []).filter((m) => new Date(m.close_time).getTime() > Date.now()).sort((x, y) => new Date(x.close_time) - new Date(y.close_time));
    return ms[0] || null;
  }
  async function getBalance() {
    if (mode() === 'sim') return D.simBalance;
    const j = await kreq('GET', '/trade-api/v2/portfolio/balance', null, true); return (j.balance || 0) / 100;
  }
  const UA = { headers: { 'User-Agent': 'kalshi-bot-nube/1.0' } };
  const SOURCES = {
    Coinbase: async (a) => { const r = await fetch('https://api.exchange.coinbase.com/products/' + a.cb + '/candles?granularity=60', UA); if (!r.ok) throw new Error(r.status); return (await r.json()).map((x) => [x[0], x[4]]); },
    Kraken: async (a) => { const pair = (a.sym === 'BTC' ? 'XBT' : a.sym === 'DOGE' ? 'XDG' : a.sym) + 'USD'; const r = await fetch('https://api.kraken.com/0/public/OHLC?pair=' + pair + '&interval=1', UA); if (!r.ok) throw new Error(r.status); const j = await r.json(); if (j.error && j.error.length) throw new Error(j.error[0]); const k = Object.keys(j.result).find((x) => x !== 'last'); return j.result[k].map((x) => [x[0], parseFloat(x[4])]); },
    'Binance US': async (a) => { const r = await fetch('https://api.binance.us/api/v3/klines?symbol=' + a.sym + 'USDT&interval=1m&limit=60', UA); if (!r.ok) throw new Error(r.status); return (await r.json()).map((x) => [Math.floor(x[0] / 1000), parseFloat(x[4])]); },
    Bitstamp: async (a) => { const r = await fetch('https://www.bitstamp.net/api/v2/ohlc/' + a.sym.toLowerCase() + 'usd/?step=60&limit=60', UA); if (!r.ok) throw new Error(r.status); return ((await r.json()).data.ohlc || []).map((x) => [Number(x.timestamp), parseFloat(x.close)]); },
  };
  async function getHL(a) {
    const now = Date.now();
    const r = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json', 'User-Agent': 'kalshi-bot-nube/1.0' }, body: JSON.stringify({ type: 'candleSnapshot', req: { coin: a.hl, interval: '1m', startTime: now - 5400000, endTime: now } }) });
    if (!r.ok) throw new Error('Hyperliquid ' + r.status);
    return Core.hlCloses(await r.json());
  }
  function fresco(c) { // la última vela debe haber empezado hace 120 s o menos
    const edad = Date.now() - c[c.length - 1][0] * 1000;
    if (edad > MAX_VELA_MS) throw new Error('precio viejo (' + Math.round(edad / 1000) + ' s)');
  }
  async function getCloses(a) {
    if (a.nofeed) throw new Error('Sin fuente gratis de precio para ' + a.name + ' (Pyth cobra)');
    if (a.hl) {
      const c = (await getHL(a)).filter((x) => isFinite(x[1]) && x[1] > 0).sort((x, y) => x[0] - y[0]);
      if (c.length < 20) throw new Error('Sin precio de ' + a.sym + ' en Hyperliquid (¿mercado cerrado?)');
      fresco(c);
      const t = c.slice(-40); return { closes: t.map((x) => x[1]), t: t.map((x) => x[0]), src: 'Hyperliquid' };
    }
    const fails = [];
    for (const n of Object.keys(SOURCES)) {
      try {
        const c = (await SOURCES[n](a)).filter((x) => isFinite(x[1]) && x[1] > 0).sort((x, y) => x[0] - y[0]);
        if (c.length < 20) throw new Error('pocos datos');
        fresco(c); // si está viejo, prueba la siguiente fuente
        const t = c.slice(-40); return { closes: t.map((x) => x[1]), t: t.map((x) => x[0]), src: n };
      } catch (e) { fails.push(n + ': ' + (e.message || e)); }
    }
    throw new Error('Sin precio de ' + a.sym + ' (' + fails.join(' · ') + ')');
  }
  function finish(p, pnl, why) {
    D.history.unshift({ at: p.at || (p.closeMs - 900000), end: Date.now(), sym: p.sym, side: p.side, n: p.n, price: p.price, inv: +(p.n * p.price + feeIn(p)).toFixed(2), pnl: +pnl.toFixed(2), why, mode: p.mode, ticker: p.ticker, prob: p.prob, probModelo: p.probModelo });
    if (D.history.length > 1000) D.history.length = 1000;
    p.done = true; p.pnl = pnl; addPnl(pnl); D.lossStreak[p.mode] = pnl < 0 ? cnt('lossStreak', p.mode) + 1 : 0;
    if (p.mode === 'sim') D.simBalance += pnl;
    log((pnl >= 0 ? 'GANÓ ' : 'PERDIÓ ') + (why === 'STOP-LOSS' ? '(stop-loss) ' : why === 'TOMA DE GANANCIA' ? '(toma de ganancia) ' : '') + p.sym + ' ' + p.side.toUpperCase() + ' ' + money(pnl), pnl >= 0 ? 'win' : 'loss');
  }
  // Lee la respuesta de una orden V2. Kalshi da el precio promedio del lado YES y la comisión POR contrato.
  // Devuelve { n, price, fee } del lado propio, o null si Kalshi no confirmó cuántos contratos se llenaron.
  function leerOrden(j, side, limite, compra) {
    const o = (j && j.order) || j || {}, raw = o.fill_count != null ? o.fill_count : o.fill_count_fp, n = parseFloat(raw);
    if (raw == null || !isFinite(n)) return null;
    let price = limite, fee = Core.fee(limite, n);
    const avg = parseFloat(o.average_fill_price), f = parseFloat(o.average_fee_paid);
    if (n > 0 && avg > 0 && avg < 1) {
      const own = +(side === 'yes' ? avg : 1 - avg).toFixed(4);
      // una orden límite nunca se llena peor que su límite; si no cuadra, se queda con el límite y avisa
      if (compra ? own <= limite + 0.0101 : own >= limite - 0.0101) price = own;
      else log('El precio que informó Kalshi (' + own + ') no cuadra con el límite (' + limite + '); uso el límite.', 'warn');
      fee = Core.fee(price, n);
    }
    if (n > 0 && isFinite(f) && f >= 0) fee = +(f * n).toFixed(4);
    return { n, price, fee, id: o.order_id };
  }
  const feeIn = (p) => (p.fee != null ? p.fee : Core.fee(p.price, p.n)); // posiciones viejas no traen fee
  const pnlDe = (p, exit, feeOut) => (exit - p.price) * p.n - feeIn(p) - feeOut;
  // ---------- Órdenes en duda ----------
  const visto = (coid) => { D.vistos.unshift(coid); if (D.vistos.length > 60) D.vistos.length = 60; };
  const hayDuda = () => D.dudas.some((x) => x.mode === mode()) || D.positions.some((p) => !p.done && p.venta && p.mode === mode());
  // Anota la orden en la memoria de Cloudflare ANTES de enviarla. Devuelve false si no se pudo anotar.
  async function anotar(x) {
    B.intentos = [x].concat(B.intentos || []).slice(0, 10);
    for (let i = 0; i < 2; i++) {
      try { await env.BOT.put('intentos', JSON.stringify(B.intentos)); return true; }
      catch (e) { if (i === 0) await new Promise((ok) => setTimeout(ok, 1100)); } // KV admite 1 escritura por segundo
    }
    return false;
  }
  // Pregunta a Kalshi por una orden. null = Kalshi no la tiene; { espera } = existe pero faltan datos; { n, price, fee, id } = resultado.
  async function buscarOrden(x) {
    const desde = Math.floor(x.at / 1000) - 120, base = '/trade-api/v2/portfolio/';
    let o = null, cur = '';
    for (let i = 0; i < 5 && !o; i++) {
      const j = await kreq('GET', base + 'orders?ticker=' + encodeURIComponent(x.ticker) + '&min_ts=' + desde + '&limit=200' + (cur ? '&cursor=' + encodeURIComponent(cur) : ''), null, true, x.mode);
      if (!Array.isArray(j.orders)) throw new Error('respuesta rara al buscar la orden');
      o = j.orders.find((q) => q.client_order_id === x.coid) || null;
      cur = j.cursor || ''; if (!cur) break;
      if (i === 4 && !o) return { espera: true };
    }
    if (!o) return null;
    if (o.status === 'resting') return { espera: true };
    const n = parseFloat(o.fill_count_fp != null ? o.fill_count_fp : o.fill_count);
    if (!isFinite(n)) return { espera: true };
    if (n <= 0) return { n: 0, price: x.limite, fee: 0, id: o.order_id };
    const f = ((await kreq('GET', base + 'fills?order_id=' + encodeURIComponent(o.order_id) + '&limit=200', null, true, x.mode)).fills || []).filter((q) => q.order_id === o.order_id);
    let c = 0, costo = 0;
    for (const q of f) { const k = parseFloat(q.count_fp), y = parseFloat(q.yes_price_dollars); if (k > 0 && y > 0 && y < 1) { c += k; costo += k * (x.side === 'yes' ? y : 1 - y); } }
    let price = x.limite;
    if (Math.abs(c - n) < 0.005) price = +(costo / c).toFixed(4);
    else if (Date.now() < x.closeMs + 60000) return { espera: true }; // todavía no aparecen todos los llenados
    const cob = parseFloat(o.taker_fees_dollars) + parseFloat(o.maker_fees_dollars);
    return { n, price, fee: isFinite(cob) ? cob : Core.fee(price, n), id: o.order_id };
  }
  async function resolverDudas() {
    for (const x of D.dudas.slice()) {
      const que = 'la compra de ' + x.sym + ' [' + x.mode.toUpperCase() + ']';
      try {
        const v = await buscarOrden(x);
        if (v && v.espera) continue;
        if (!v && Date.now() < x.closeMs + 60000) continue; // no aparece: espera a que cierre el mercado para descartarla
        D.dudas = D.dudas.filter((q) => q.coid !== x.coid); visto(x.coid);
        if (!v || !(v.n > 0)) { log('✅ Duda resuelta: ' + que + (v ? ' no se llenó.' : ' nunca llegó a Kalshi.'), 'info'); continue; }
        D.positions.push({ sym: x.sym, ticker: x.ticker, side: x.side, price: v.price, n: v.n, fee: v.fee, strike: x.strike, closeMs: x.closeMs, mode: x.mode, done: false, at: x.at, orderId: v.id, prob: x.prob, probModelo: x.probModelo });
        D.tradesToday[x.mode] = cnt('tradesToday', x.mode) + 1;
        log('✅ Duda resuelta: ' + que + ' SÍ se hizo: ' + x.side.toUpperCase() + ' ×' + v.n + ' a $' + v.price.toFixed(2) + '. Ya quedó anotada.', 'buy');
      } catch (e) { D.lastErr = 'orden en duda: ' + e.message; }
    }
    for (const p of D.positions.filter((q) => !q.done && q.venta)) {
      const x = p.venta;
      try {
        const v = await buscarOrden(x);
        if (v && v.espera) continue;
        if (!v) { // una venta que no aparece tras un minuto y en dos consultas no llegó
          x.no = (x.no || 0) + 1;
          if (x.no < 2 || Date.now() < x.at + 60000) continue;
        }
        delete p.venta; visto(x.coid);
        if (!v || !(v.n > 0)) { log('✅ Duda resuelta: la venta de ' + p.sym + ' no se hizo; la posición sigue abierta.', 'info'); continue; }
        log('✅ Duda resuelta: la venta de ' + p.sym + ' SÍ se hizo.', 'info');
        cerrarVenta(p, v, x.why);
      } catch (e) { D.lastErr = 'venta en duda: ' + e.message; }
    }
  }
  function cerrarVenta(p, v, why) {
    if (v.n < p.n) {
      const total = feeIn(p), parte = +(total * v.n / p.n).toFixed(4);
      D.positions.push(Object.assign({}, p, { n: +(p.n - v.n).toFixed(2), fee: +(total - parte).toFixed(4) }));
      log('Se vendieron ' + v.n + ' de ' + p.n + ' de ' + p.sym + '; el resto sigue abierto.', 'warn');
      p.n = v.n; p.fee = parte;
    }
    finish(p, pnlDe(p, v.price, v.fee), why);
  }
  // Vende una posición. Solo se cierra la parte que Kalshi CONFIRMA vendida; el resto sigue abierto.
  async function vender(p, bid, limite, why) {
    if (p.venta) return false; // ya hay una venta en duda: no manda otra
    let v = { n: p.n, price: bid, fee: Core.fee(bid, p.n) };
    if (p.mode !== 'sim') {
      const body = orderV2(p.ticker, 'sell', p.side, p.n, limite);
      const x = { tipo: 'venta', coid: body.client_order_id, sym: p.sym, ticker: p.ticker, side: p.side, n: p.n, limite, closeMs: p.closeMs, mode: p.mode, at: Date.now(), posAt: p.at, why };
      await anotar(x); // si no se pudo anotar, vende igual: salir reduce el riesgo
      p.venta = x;
      try { v = leerOrden(await kreq('POST', ORDERS_V2, body, true), p.side, limite, false); }
      catch (e) {
        if (!e.duda) { delete p.venta; visto(x.coid); throw e; }
        v = null;
      }
      if (!v) { log('⚠️ No sé si se vendió ' + p.sym + ' (' + why + '). Le pregunto a Kalshi antes de intentar otra vez.', 'bad'); return false; }
      delete p.venta; visto(x.coid);
      if (!(v.n > 0)) { log('La venta de ' + p.sym + ' (' + why + ') no se llenó; sigue abierta y lo intento en el próximo minuto.', 'warn'); return false; }
    }
    cerrarVenta(p, v, why);
    return true;
  }
  async function manage() {
    for (const p of D.positions.filter((x) => !x.done && x.mode === mode())) {
      if (p.venta) continue; // venta en duda: primero hay que aclararla
      try {
        const a = Core.ASSETS.find((x) => x.sym === p.sym);
        if (Date.now() >= p.closeMs + 15000) {
          let won = null;
          if (p.mode === 'sim' && !a.hl) {
            const { closes, t } = await getCloses(a); let idx = -1; for (let i = 0; i < t.length; i++) if (t[i] * 1000 < p.closeMs) idx = i;
            if (idx < 0) continue; const yes = closes[idx] >= p.strike; won = p.side === 'yes' ? yes : !yes;
          } else {
            const j = await pub('/trade-api/v2/markets/' + p.ticker); const res = j.market && j.market.result;
            if (res !== 'yes' && res !== 'no') continue; won = p.side === res;
          }
          finish(p, pnlDe(p, won ? 1 : 0, 0), won ? 'GANÓ' : 'PERDIÓ');
        } else if ((S.cfg.stopLossOn || S.cfg.tpOn || p.liq) && Date.now() < p.closeMs - 20000) { // salidas antes del cierre
          const j = await pub('/trade-api/v2/markets/' + p.ticker); const m = j.market || {};
          const bid = px(m, p.side + '_bid');
          if (!(bid > 0)) continue; // sin comprador: lo intenta en el próximo minuto
          if (p.liq) { // venta pendiente del freno de cuenta
            await vender(p, bid, Math.max(0.01, bid - 0.01), p.liq);
          } else if (S.cfg.tpOn && Core.tpHit(p.price, bid, p.n, S.cfg.tpPct)) {
            if (!(await vender(p, bid, bid, 'TOMA DE GANANCIA'))) continue;
            // la compra cerrada con ganancia libera su cupo en la ventana (la espera entre compras sigue)
            const w = winOf(p.ticker); if (w.n > 0) D.windows[p.ticker] = { n: w.n - 1, last: w.last };
          } else if (S.cfg.stopLossOn && Core.stopHit(p.price, bid, S.cfg.stopLossPct)) {
            await vender(p, bid, Math.max(0.01, bid - 0.01), 'STOP-LOSS');
          }
        }
      } catch (e) { D.lastErr = 'manage: ' + e.message; log('No pude revisar ' + p.sym + ': ' + String(e.message || e).slice(0, 120) + '. Sigue abierta.', 'warn'); }
    }
    D.positions = D.positions.filter((p) => !p.done || Date.now() - p.closeMs < 3600e3);
    Object.keys(D.windows).forEach((k) => { const w = D.windows[k]; if ((typeof w === 'number' ? w : w.last) < Date.now() - 86400e3) delete D.windows[k]; });
  }
  const winOf = (tk) => { const w = D.windows[tk]; return typeof w === 'number' ? { n: 1, last: w } : (w || { n: 0, last: 0 }); };
  function winBlock(tk) {
    const w = winOf(tk), max = Math.max(1, Number(S.cfg.maxPerWindow) || 1), cd = Math.max(0, Number(S.cfg.cooldownSec) || 0);
    if (w.n >= max) return 'Ya hizo ' + w.n + ' compra(s) en esta ventana (máx. ' + max + ')';
    const wait = Math.ceil((w.last + cd * 1000 - Date.now()) / 1000);
    if (w.n > 0 && wait > 0) return 'Espera ' + wait + ' s antes de otra compra';
    return '';
  }
  async function place(a, m, d, strike, closeMs) {
    const w0 = winOf(m.ticker); D.windows[m.ticker] = { n: w0.n + 1, last: Date.now() };
    const pos = { sym: a.sym, ticker: m.ticker, side: d.side, price: d.price, n: d.contracts, strike, closeMs, mode: mode(), done: false, at: Date.now(), prob: +d.edge.p.toFixed(3), probModelo: +(d.edge.pModelo || d.edge.p).toFixed(3) };
    if (mode() !== 'sim') {
      const body = orderV2(m.ticker, 'buy', d.side, d.contracts, d.price);
      const x = { tipo: 'compra', coid: body.client_order_id, sym: a.sym, ticker: m.ticker, side: d.side, n: d.contracts, limite: d.price, strike, closeMs, mode: pos.mode, at: pos.at, prob: pos.prob, probModelo: pos.probModelo };
      if (!(await anotar(x))) { log('No compré ' + a.sym + ': no pude anotar la orden antes de enviarla.', 'warn'); return; }
      let v = null;
      try { v = leerOrden(await kreq('POST', ORDERS_V2, body, true), d.side, d.price, true); }
      catch (e) { if (!e.duda) { visto(x.coid); throw e; } D.lastErr = e.message; }
      if (!v) {
        D.dudas.push(x);
        log('⚠️ No sé si se compró ' + a.sym + ' ' + d.side.toUpperCase() + ' ×' + d.contracts + ' (se cortó la respuesta). Le pregunto a Kalshi y no compro nada más hasta aclararlo.', 'bad');
        return;
      }
      visto(x.coid); pos.orderId = v.id;
      if (!(v.n > 0)) { log('La orden de ' + a.sym + ' no se llenó; no abrí posición.', 'warn'); return; }
      if (v.n < d.contracts) log('Se llenaron ' + v.n + ' de ' + d.contracts + '; el resto lo canceló Kalshi.', 'warn');
      pos.n = v.n; pos.price = v.price; pos.fee = v.fee;
    }
    D.positions.push(pos); D.tradesToday[pos.mode] = cnt('tradesToday', pos.mode) + 1;
    log('COMPRÓ ' + a.sym + ' ' + d.side.toUpperCase() + ' ×' + pos.n + ' a $' + pos.price.toFixed(2) + ' (' + d.reason + ')', 'buy');
  }
  // ---------- Laboratorio: 27 estrategias virtuales a la vez (1 contrato, sin dinero) ----------
  const LAB_STATE = { dayPnl: 0, exposure: 0, openPositions: 0, tradesToday: 0, lossStreak: 0, windowBlock: '' };
  function labOf() { // datos separados por fuente de precios: real (Simulado/Real) o demo
    if (!D.labs) D.labs = {};
    const k = pubEnv(); return D.labs[k] || (D.labs[k] = { since: Date.now(), pend: [], st: {}, bySym: {} });
  }
  // Sigue cada compra virtual con las DOS salidas a la vez, sobre las mismas operaciones:
  //   h = mantener hasta el cierre   t = vender al llegar a tu toma de ganancia
  // Si tienes stop-loss encendido, se aplica en las dos.
  const salidaKey = () => (Number(S.cfg.tpPct) || 10) + '|' + (S.cfg.stopLossOn ? S.cfg.stopLossPct : 0);
  function labSalidas(m, closeMs) {
    if (S.lab === false) return;
    const L = labOf(), k = salidaKey();
    if (L.salK !== k) { // cambió el % de salida: los resultados anteriores ya no son comparables
      L.salK = k; L.sal = {}; L.conf = null; L.fallos = []; L.pend.forEach((p) => { delete p.e; });
    }
    if (Date.now() >= closeMs - 20000) return;
    for (const p of L.pend) {
      if (p.tk !== m.ticker || !p.e) continue;
      const bid = px(m, (p.s === 'yes' ? 'yes' : 'no') + '_bid'); if (!(bid > 0)) continue;
      const sale = +Core.pnlExit(p.p, bid, 1).toFixed(4), stop = S.cfg.stopLossOn && Core.stopHit(p.p, bid, S.cfg.stopLossPct);
      if (p.xt == null && (stop || Core.tpHit(p.p, bid, 1, Number(S.cfg.tpPct) || 10))) p.xt = sale;
      if (p.xh == null && stop) p.xh = sale;
    }
  }
  function labObserve(a, m, closeMs, ctx) {
    if (S.lab === false) return;
    const L = labOf(), have = new Set(L.pend.filter((p) => p.tk === m.ticker).map((p) => p.v));
    for (const v of Core.LAB) {
      if (have.has(v.id)) continue; // cada estrategia entra 1 vez por ventana
      const cfg = Object.assign({}, S.cfg, { startMin: v.startMin, minEdge: v.minEdge, maxPrice: v.maxPrice });
      const d = Core.decide(Object.assign({}, ctx, { state: LAB_STATE, balance: 1000 }), cfg);
      if (d.action === 'buy') L.pend.push({ tk: m.ticker, sym: a.sym, v: v.id, s: d.side, p: d.price, c: closeMs, at: Date.now(), e: 1 });
      // una sola medición por mercado para saber si el modelo acierta lo que dice
      if (d.action === 'buy' && !(L.calP || (L.calP = [])).some((q) => q.tk === m.ticker)) L.calP.push({ tk: m.ticker, s: d.side, q: +d.edge.p.toFixed(4), c: closeMs });
    }
  }
  // ---------- Prueba de filtros SOLO EN PAPEL ----------
  // Con tus ajustes actuales, 1 contrato virtual hasta el cierre. Nunca decide compras de Simulado, Demo ni Real.
  //   base    = tu estrategia tal cual
  //   impulso = además, el movimiento de los últimos 3 min va hacia el lado de la compra
  //   lado    = además, ese lado no acapara 8 o más de las últimas 10 señales del mismo activo
  function filtObserve(a, m, closeMs, ctx, mom3) {
    if (S.lab === false) return;
    const L = labOf(), F = L.filt || (L.filt = { since: Date.now(), pend: [], st: {}, lados: {} });
    const have = new Set(F.pend.filter((p) => p.tk === m.ticker).map((p) => p.v));
    if (have.size === 3) return;
    const d = Core.decide(Object.assign({}, ctx, { state: LAB_STATE, balance: 1000 }), Object.assign({}, S.cfg, { goalOn: false }));
    if (d.action !== 'buy') return;
    const prev = F.lados[a.sym] || (F.lados[a.sym] = []); // [ticker, lado] de las señales base, la más nueva al final
    const ult = prev.filter((x) => x[0] !== m.ticker).slice(-10);
    const pasa = {
      base: true,
      impulso: d.side === 'yes' ? mom3 > 0 : mom3 < 0,
      lado: ult.length < 10 || ult.filter((x) => x[1] === d.side).length < 8,
    };
    for (const v of ['base', 'impulso', 'lado']) if (!have.has(v) && pasa[v]) F.pend.push({ tk: m.ticker, v, s: d.side, p: d.price, c: closeMs });
    if (!have.has('base')) { prev.push([m.ticker, d.side]); if (prev.length > 12) prev.splice(0, prev.length - 12); }
  }
  async function filtSettle() {
    const L = D.labs && D.labs[pubEnv()], F = L && L.filt; if (!F || !F.pend.length) return;
    const now = Date.now();
    for (const tk of [...new Set(F.pend.filter((p) => now > p.c + 20000).map((p) => p.tk))].slice(0, 4)) {
      let res = null;
      try { const j = await pub('/trade-api/v2/markets/' + tk); res = j.market && j.market.result; } catch (e) { continue; }
      if (res !== 'yes' && res !== 'no') { F.pend = F.pend.filter((p) => !(p.tk === tk && now - p.c > 3 * 3600e3)); continue; }
      F.pend = F.pend.filter((p) => {
        if (p.tk !== tk) return true;
        const won = p.s === res, r = Core.labPnl(p.p, won), t = F.st[p.v] || (F.st[p.v] = [0, 0, 0, 0]);
        t[0]++; t[1] += won ? 1 : 0; t[2] = +(t[2] + r.pnl).toFixed(4); t[3] = +(t[3] + r.cost).toFixed(4);
        return false;
      });
    }
    const n = (F.st.base || [0])[0];
    if (n >= 30 && Math.floor(n / 30) > (F.avisos || 0)) { F.avisos = Math.floor(n / 30); log('🧪 ' + filtTexto(F), 'info'); }
  }
  async function labSettle() {
    const L = D.labs && D.labs[pubEnv()]; if (!L) return;
    const now = Date.now();
    if (L.calP) L.calP = L.calP.filter((q) => now - q.c < 3 * 3600e3);
    if (!L.pend.length) return;
    const due = [...new Set(L.pend.filter((p) => now > p.c + 20000).map((p) => p.tk))].slice(0, 8); // máx. 8 consultas por minuto
    for (const tk of due) {
      let res = null;
      try { const j = await pub('/trade-api/v2/markets/' + tk); res = j.market && j.market.result; } catch (e) { continue; }
      if (res !== 'yes' && res !== 'no') { L.pend = L.pend.filter((p) => !(p.tk === tk && now - p.c > 3 * 3600e3)); continue; }
      if (L.calP) L.calP = L.calP.filter((q) => { if (q.tk !== tk) return true; Core.calSuma(L.cal || (L.cal = {}), q.q, q.s === res); return false; });
      L.pend = L.pend.filter((p) => {
        if (p.tk !== tk) return true;
        if (p.e) {
          const cierre = Core.labPnl(p.p, p.s === res).pnl, y = { h: p.xh != null ? p.xh : cierre, t: p.xt != null ? p.xt : cierre };
          const u = (L.sal || (L.sal = {}))[p.v] || (L.sal[p.v] = { h: [0, 0, 0, 0], t: [0, 0, 0, 0] });
          Core.agSuma(u.h, y.h); Core.agSuma(u.t, y.t);
          const c = L.conf;
          if (c && c.v === p.v && p.at > c.at) {
            const fin = Core.confSuma(L, y[c.x]), v = Core.labVariant(c.v), nom = 'min ' + v.startMin + ' · ≥' + Math.round(v.minEdge * 100) + '% · ≤' + Math.round(v.maxPrice * 100) + '¢ · ' + Core.salidaTxt(c.x, S.cfg.tpPct);
            if (fin === 'ok') log('🧪 CONFIRMADA con ' + Core.CONF_N + ' operaciones nuevas: ' + nom + ' (' + money(c.t[1]) + ' por contrato).', 'info');
            if (fin === 'no') log('🧪 Descartada: ' + nom + ' no mantuvo la ganancia en operaciones nuevas. Busco otra.', 'warn');
          }
        }
        const won = p.s === res, r = Core.labPnl(p.p, won);
        const t = L.st[p.v] || (L.st[p.v] = [0, 0, 0, 0]); t[0]++; t[1] += won ? 1 : 0; t[2] = +(t[2] + r.pnl).toFixed(4); t[3] = +(t[3] + r.cost).toFixed(4);
        const bs = L.bySym[p.v] || (L.bySym[p.v] = {}), u = bs[p.sym] || (bs[p.sym] = [0, 0, 0]); u[0]++; u[1] += won ? 1 : 0; u[2] = +(u[2] + r.pnl).toFixed(4);
        return false;
      });
    }
    Core.confElige(L, now);
  }
  async function evalAsset(a, balance) {
    const { closes, t, src } = await getCloses(a);
    let f = Core.features(closes);
    const m = await getMarket(a);
    const out = { sym: a.sym, spot: f.last, src, tk: m ? m.ticker : null };
    if (!m) { out.dec = 'Sin mercado abierto'; return out; }
    const strike = m.floor_strike != null ? Number(m.floor_strike) : (m.cap_strike != null ? Number(m.cap_strike) : NaN);
    const closeMs = new Date(m.close_time).getTime(), secsLeft = (closeMs - Date.now()) / 1000, minLeft = secsLeft / 60, elapsed = 15 - minLeft;
    const yesAsk = px(m, 'yes_ask'), noAsk = px(m, 'no_ask');
    if (isNaN(strike)) { out.dec = 'Sin strike todavía'; return out; }
    if (a.hl) { // ajusta Hyperliquid al nivel de Pyth usando el strike
      const rb = Core.rebase(closes, t, strike, closeMs - 900000);
      if (!rb.ok) { out.dec = 'No opero: ' + rb.why; return out; }
      f = Core.features(rb.closes); out.spot = f.last;
    }
    const pr = Core.probYes(f, strike, minLeft);
    try { labSalidas(m, closeMs); } catch (e) { D.lastErr = 'salidas: ' + e.message; }
    try { labObserve(a, m, closeMs, { pYes: pr.p, confidence: pr.confidence, yesAsk, noAsk, elapsedMin: elapsed, secsLeft }); } catch (e) { D.lastErr = 'lab: ' + e.message; }
    try { filtObserve(a, m, closeMs, { pYes: pr.p, confidence: pr.confidence, yesAsk, noAsk, elapsedMin: elapsed, secsLeft }, f.mom3); } catch (e) { D.lastErr = 'filtros: ' + e.message; }
    const open = D.positions.filter((p) => !p.done && p.mode === mode());
    const state = { dayPnl: pnlToday(), exposure: open.reduce((s, p) => s + p.n * p.price, 0), openPositions: open.length, tradesToday: cnt('tradesToday'), lossStreak: cnt('lossStreak'), windowBlock: winBlock(m.ticker) };
    const d = Core.decide({ pYes: pr.p, confidence: pr.confidence, yesAsk, noAsk, elapsedMin: elapsed, secsLeft, state, balance, corr: labOf().cal }, S.cfg);
    Object.assign(out, { strike, secsLeft: Math.round(secsLeft), pYes: +pr.p.toFixed(3), yesAsk, noAsk, dec: d.action === 'buy' ? 'COMPRAR ' + d.side.toUpperCase() + ' ×' + d.contracts : d.reason });
    if (d.action === 'buy' && hayDuda()) { out.dec = 'Espero: hay una orden en duda con Kalshi'; return out; }
    if (S.run && S.assets[a.sym] && d.action === 'buy' && !(mode() === 'real' && D.realEnd)) await place(a, m, d, strike, closeMs);
    return out;
  }
  // ---------- Freno de cuenta, resumen por ciclo y meta por hora ----------
  const equity = (bal) => bal + (mode() === 'sim' ? 0 : D.positions.filter((p) => !p.done && p.mode === mode()).reduce((s, p) => s + p.n * p.price, 0));
  async function sellAll(why) { // vende todo lo abierto al mejor precio de compra (bid)
    for (const p of D.positions.filter((x) => !x.done && x.mode === mode())) {
      p.liq = why; // si no se vende ahora, manage() lo intenta cada minuto hasta el cierre
      if (p.venta) continue;
      if (Date.now() >= p.closeMs - 20000) continue; // ya cierra: espera el resultado
      try {
        const j = await pub('/trade-api/v2/markets/' + p.ticker); const bid = px(j.market || {}, p.side + '_bid');
        if (!(bid > 0)) { log('No pude vender ' + p.sym + ' (sin comprador); lo intento en el próximo minuto.', 'warn'); continue; }
        await vender(p, bid, Math.max(0.01, bid - 0.01), why);
      } catch (e) { D.lastErr = 'vender: ' + e.message; log('No pude vender ' + p.sym + ': ' + String(e.message || e).slice(0, 120) + '. Lo intento en el próximo minuto.', 'bad'); }
    }
  }
  async function accountGuard(balance) {
    const pct = Number(S.cfg.accountStopPct) || 0; if (!S.run || !(pct > 0) || !(balance > 0)) return false;
    if (!D.acct) D.acct = {}; const m = mode();
    if (!(D.acct[m] > 0)) { D.acct[m] = equity(balance); log('Saldo inicial para el freno de cuenta: ' + money(D.acct[m]) + ' (se detiene si baja ' + pct + '%).'); }
    const eq = equity(balance), floor = D.acct[m] * (1 - pct / 100);
    if (eq > floor) return false;
    log('🛑 FRENO DE CUENTA: el saldo bajó a ' + money(eq) + ' (inicial ' + money(D.acct[m]) + ', límite −' + pct + '%). Vendo lo abierto y me apago.', 'bad');
    await sellAll('FRENO DE CUENTA'); D.acct[m] = 0;
    if (m === 'real' && (S.cfg.afterReal || 'demo') !== 'off') { D.realEnd = 'freno de cuenta (−' + pct + '%)'; return false; } // sigue en Demo / Simulado
    S.run = false; return true;
  }
  // ---------- Fin de la sesión REAL → sigue en Demo / Simulado ----------
  const hasKey = (e) => { const k = keyOf(e); return !!(k.id && k.pem); };
  function realEndReason(balance, balOk) {
    const c = S.cfg, pnl = pnlToday();
    if (Number(c.realGoalDay) > 0 && pnl >= Number(c.realGoalDay)) return 'meta del día cumplida (' + money(pnl) + ')';
    if (pnl <= -c.maxDailyLoss) return 'pérdida diaria máxima (' + money(pnl) + ')';
    if (cnt('lossStreak') >= c.maxLossStreak) return cnt('lossStreak') + ' pérdidas seguidas';
    if (cnt('tradesToday') >= c.maxTradesPerDay) return 'límite de ' + c.maxTradesPerDay + ' operaciones del día';
    if (balOk && balance > 0 && balance < c.minBalance) return 'saldo bajo el mínimo (' + money(balance) + ')';
    return '';
  }
  function checkRealEnd(balance, balOk) {
    if (mode() !== 'real' || !S.run) { D.realEnd = ''; return; }
    const after = S.cfg.afterReal || 'demo';
    if (after === 'off') { D.realEnd = ''; return; }
    if (!D.realEnd) { D.realEnd = realEndReason(balance, balOk); if (!D.realEnd) return; log('🏁 REAL terminó: ' + D.realEnd + '. Ya no compro más en real.', 'warn'); }
    const open = D.positions.filter((p) => !p.done && p.mode === 'real').length + D.dudas.filter((x) => x.mode === 'real').length;
    if (open > 0) return; // espera que cierren las posiciones reales
    const to = after === 'demo' && hasKey('demo') ? 'demo' : 'sim', why = D.realEnd;
    D.realEnd = ''; S.mode = to; if (D.acct) D.acct[to] = 0; if (D.runSince) D.runSince[to] = 0;
    log('🔁 Cambio automático: REAL terminó (' + why + '). Sigo en ' + (to === 'demo' ? 'DEMO' : 'SIMULADO') + ' para juntar más resultados.' + (after === 'demo' && to === 'sim' ? ' (No hay llave DEMO en el Worker.)' : ''), 'info');
  }
  function hourStats() {
    const m = mode(), now = Date.now(), h = D.history.filter((x) => x.mode === m && x.end);
    const lastHour = h.filter((x) => now - x.end < 3600e3).reduce((s, x) => s + x.pnl, 0);
    const since = D.runSince && D.runSince[m], start = since ? Math.max(since, D.dayStart || 0) : null;
    const hrs = start ? Math.max(0.25, (now - start) / 3600e3) : null;
    return { lastHour: +lastHour.toFixed(2), perHour: hrs ? +((D.dayPnl[m] || 0) / hrs).toFixed(2) : null, hours: hrs ? +hrs.toFixed(2) : null, goal: S.cfg.goalHour, goalMin: S.cfg.goalMinHour };
  }
  function cycleReport(balance) {
    const cur = Math.floor(Date.now() / 900000) * 900000;
    if (!D.cycleKey) { D.cycleKey = cur; return; }
    if (D.cycleKey === cur) return;
    const from = D.cycleKey, m = mode(); D.cycleKey = cur;
    const done = D.history.filter((x) => x.mode === m && x.end >= from && x.end < cur);
    const open = D.positions.filter((p) => !p.done && p.mode === m).length;
    if (!S.run && !done.length) return;
    const net = done.reduce((s, x) => s + x.pnl, 0), w = done.filter((x) => x.pnl >= 0).length;
    const nW = D.nWon[m] || 0, nL = D.nLost[m] || 0, hs = hourStats();
    const r = { t: cur, net: +net.toFixed(2), won: w, lost: done.length - w, wrDay: nW + nL ? nW / (nW + nL) : null, balance: +balance.toFixed(2), dayPnl: +(D.dayPnl[m] || 0).toFixed(2), perHour: hs.perHour, lastHour: hs.lastHour, open };
    if (!D.cycles) D.cycles = []; D.cycles.unshift(r); if (D.cycles.length > 96) D.cycles.length = 96;
    const meta = hs.lastHour >= (S.cfg.goalHour || 9) ? '✅ sobre la meta' : hs.lastHour >= (S.cfg.goalMinHour || 7) ? '🟡 sobre el mínimo' : '🔴 bajo el mínimo';
    log('📊 Ciclo ' + new Date(from).toLocaleTimeString('es-MX', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit' }) + ': neto ' + money(net) + ' (' + w + 'G/' + (done.length - w) + 'P) · aciertos hoy ' + (r.wrDay == null ? '—' : Math.round(r.wrDay * 100) + '%') + ' (' + nW + '/' + (nW + nL) + ') · saldo ' + money(balance) + ' · última hora ' + money(hs.lastHour) + ' (meta $' + (S.cfg.goalHour || 9) + ', mín. $' + (S.cfg.goalMinHour || 7) + ') ' + meta, 'info');
  }
  async function tick() {
    rollDay();
    await resolverDudas(); // antes que nada, aclara las órdenes en duda
    let balance = 0, balOk = false;
    try { balance = await getBalance(); D.balance = balance; balOk = true; } catch (e) { D.lastErr = 'saldo: ' + e.message; }
    if (!D.runSince) D.runSince = {};
    if (S.run && !D.runSince[mode()]) D.runSince[mode()] = Date.now();
    if (!S.run) D.runSince[mode()] = 0;
    cycleReport(balance);
    if (await accountGuard(balance)) { D.lastRun = Date.now(); D.mode = mode(); return; }
    D.view = {};
    for (const a of Core.ASSETS.filter((x) => S.assets[x.sym])) {
      try { D.view[a.sym] = await evalAsset(a, balance); } catch (e) { D.view[a.sym] = { sym: a.sym, err: String(e.message || e).slice(0, 200) }; }
    }
    await manage();
    checkRealEnd(balance, balOk);
    try { await labSettle(); } catch (e) { D.lastErr = 'lab: ' + e.message; }
    try { await filtSettle(); } catch (e) { D.lastErr = 'filtros: ' + e.message; }
    D.lastRun = Date.now(); D.mode = mode();
  }
  return { tick, mode, getBalance, labEnv: pubEnv, hourStats };
}

async function authed(req, env) {
  const t = req.headers.get('x-token') || '';
  return env.CONTROL_TOKEN && t && t === env.CONTROL_TOKEN;
}
function summary(env, B) {
  const S = B.settings, D = B.state, m = S.mode === 'real' && env.ALLOW_REAL !== 'si' ? 'sim' : S.mode;
  const envL = m === 'demo' ? 'demo' : 'real', labL = D.labs && D.labs[envL];
  return {
    corr: (labL && labL.cal) || {}, corrEnv: envL,
    version: VERSION, run: S.run, mode: m, assets: S.assets, cfg: S.cfg, allowReal: env.ALLOW_REAL === 'si',
    hasKeys: { demo: !!(env.KALSHI_KEY_ID_DEMO && env.KALSHI_PRIVATE_KEY_DEMO), real: !!(env.KALSHI_KEY_ID_REAL && env.KALSHI_PRIVATE_KEY_REAL) },
    lastRun: D.lastRun, lastErr: D.lastErr, balance: m === 'sim' ? D.simBalance : D.balance,
    today: { pnl: D.dayPnl[m] || 0, won: D.dayWon[m] || 0, lost: D.dayLost[m] || 0, nWon: D.nWon[m] || 0, nLost: D.nLost[m] || 0, trades: (D.tradesToday && D.tradesToday[m]) || 0 },
    dudas: D.dudas.length + D.positions.filter((p) => !p.done && p.venta).length, lab: S.lab !== false, cycles: (D.cycles || []).slice(0, 12), acctStart: D.acct ? D.acct[m] || 0 : 0,
    goal: (function () { try { return makeBot(env, B).hourStats(); } catch (e) { return null; } })(), labPending: D.labs && D.labs[m === 'demo' ? 'demo' : 'real'] ? D.labs[m === 'demo' ? 'demo' : 'real'].pend.length : 0,
    positions: D.positions.filter((p) => !p.done), history: D.history.slice(0, 300), log: D.log.slice(0, 40), view: D.view || {},
  };
}

// ===================== CHAT (asistente con Workers AI) =====================
// Necesita en Cloudflare: enlace (binding) de Workers AI con el nombre AI.
const CHAT_MODELS = ['@cf/meta/llama-4-scout-17b-16e-instruct', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/meta/llama-3.1-8b-instruct-fp8-fast'];
const hora = (ms) => (ms ? new Date(ms).toLocaleString('es-MX', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const lado = (s) => (s === 'yes' ? 'SÍ' : 'NO');
const GUIA = `CÓMO FUNCIONA KALSHI BOT 15m
- Opera contratos de 15 minutos de Kalshi: "¿el precio al cierre quedará igual o por encima del strike?". SÍ paga $1 si queda arriba; NO paga $1 si queda abajo. El precio del contrato (0.01–0.99) es lo que cuesta.
- El strike es el precio al abrir la ventana. Cripto (BTC, ETH, SOL, XRP, DOGE, BNB, HYPE, ZEC, NEAR): precio de Coinbase/Kraken/Binance US/Bitstamp. Materias primas (ORO, PLATA, PLATINO, PALADIO, WTI, BRENT, GAS): precio gratis de Hyperliquid ajustado al nivel de Pyth (Kalshi liquida con Pyth). CAFE no tiene fuente gratis.
- Modelo: calcula la probabilidad del SÍ con la distancia al strike, la volatilidad por minuto, el momentum de 3 min y el RSI. Ventaja = probabilidad − precio − comisión (0.07·P·(1−P)).
- Compra solo si: está dentro de los minutos permitidos (desde "startMin" hasta el minuto 14; en minutos 12–14 pide 30% más ventaja), quedan más de 60 s, confianza ≥ minConfidence, ventaja ≥ minEdge, precio entre minPrice y maxPrice, y no rompe los límites de riesgo (pérdida diaria, exposición, posiciones abiertas, operaciones por día, racha de pérdidas, compras por ventana y espera entre compras).
- Tamaño: Kelly fraccional, con tope de contratos y dólares por compra. Stop-loss opcional: vende si el precio de su lado cae X%.
- Cuentas: Simulado (precios reales de Kalshi, dinero ficticio), Demo (cuenta de prueba de Kalshi, precios poco realistas) y Real (solo si ALLOW_REAL=si en Cloudflare).
- Hay dos bots: el del celular (solo con la app abierta) y el de la nube (Cloudflare, cada minuto, 24/7). No deben operar la misma cuenta a la vez.
- Laboratorio: la nube prueba 27 estrategias virtuales a la vez (inicio en minuto 5/7/9 × ventaja 2/4/6% × precio máximo 60/75/85¢), 1 contrato cada una, calificadas con el resultado oficial. "Necesita" = % de aciertos para no perder (costo promedio). Con menos de 30 operaciones no hay conclusión.
- Dos salidas: cada prueba mide a la vez mantener hasta el cierre y vender en la toma de ganancia. "Aplicar la confirmada" solo se activa cuando una estrategia gana también en 100 operaciones nuevas, posteriores a elegirla.
- Corrección del modelo: el bot anota la probabilidad de cada señal. Si en un rango exagera (30+ casos), baja esa probabilidad; nunca la sube. Se apaga en Ajustes.
- El día y sus límites se reinician a la medianoche de Houston.
- Prueba de filtros en papel: compara tu estrategia contra dos filtros (impulso de 3 min a favor; pausa si un lado acapara 8 de las últimas 10 señales). No afecta ninguna compra.
- El bot no compra si el último precio tiene más de 120 s. Una venta solo se da por hecha si Kalshi la confirma; si no se llena, reintenta cada minuto.
- Si se corta la conexión al comprar o vender, la orden queda "en duda": el bot le pregunta a Kalshi si se hizo y no compra nada más en esa cuenta hasta aclararlo.
- Modo meta por hora (opcional): tamaño fijo por precio para que el plan de 6 ganadas y 2 perdidas por hora deje la meta ($9/h, mínimo $7/h). Nunca aumenta el tamaño después de perder y siempre respeta los límites. Resumen cada 15 min en el registro. Freno de cuenta: si el saldo cae X% desde que se encendió, vende lo abierto y se apaga.
- Dónde se cambia cada cosa: Ajustes → Estrategia / Límites de riesgo; selector "Ventaja mínima" arriba; tarjeta ☁️ Nube → "Enviar mis ajustes" para pasarlos a la nube; Historial → 🧪 Laboratorio → "Aplicar la confirmada".`;
function chatContext(env, B, local) {
  const s = summary(env, B), envLab = s.mode === 'demo' ? 'demo' : 'real';
  const L = B.state.labs && B.state.labs[envLab];
  const rep = Core.labReport(L ? { st: L.st, bySym: L.bySym, pend: L.pend } : null, 30);
  const c = s.cfg || {};
  const lines = [];
  lines.push('AHORA: ' + hora(Date.now()) + ' (hora de Houston).');
  lines.push('BOT DE LA NUBE: ' + (s.run ? 'ENCENDIDO' : 'APAGADO') + ', cuenta ' + s.mode + ', saldo ' + money(s.balance || 0) + ', última revisión ' + hora(s.lastRun) + (s.lastErr ? ', último error: ' + s.lastErr : '') + '.');
  lines.push('Activos marcados en la nube: ' + Object.keys(s.assets || {}).filter((k) => s.assets[k]).join(', '));
  lines.push('Ajustes de la nube: inicio minuto ' + c.startMin + ', ventaja mínima ' + Math.round((c.minEdge || 0) * 1000) / 10 + '%, confianza mínima ' + Math.round((c.minConfidence || 0) * 100) + '%, precio ' + c.minPrice + '–' + c.maxPrice + ', compras por ventana ' + c.maxPerWindow + ', espera ' + c.cooldownSec + ' s, Kelly ' + c.kelly + ', máx. $' + c.maxPerTrade + ' por compra, exposición máx. $' + c.maxExposure + ', pérdida diaria máx. $' + c.maxDailyLoss + ', posiciones máx. ' + c.maxPositions + ', racha máx. ' + c.maxLossStreak + ', toma de ganancia ' + (c.tpOn ? c.tpPct + '% neto' : 'apagada') + ', stop-loss ' + (c.stopLossOn ? c.stopLossPct + '%' : 'apagado') + ', al terminar REAL sigue en ' + (c.afterReal || 'demo') + (Number(c.realGoalDay) > 0 ? ', meta del día en real $' + c.realGoalDay : '') + '.');
  const t = s.today; lines.push('Hoy en la nube (' + s.mode + '): neto ' + money(t.pnl) + ', ganado ' + money(t.won) + ', perdido ' + money(t.lost) + ', ganadas ' + t.nWon + ', perdidas ' + t.nLost + ', compras ' + t.trades + '.');
  if (s.goal) lines.push('META POR HORA: modo meta ' + (c.goalOn ? 'ACTIVO' : 'apagado') + ' (meta $' + c.goalHour + '/h, mínimo $' + c.goalMinHour + '/h, plan ' + c.goalWins + ' ganadas/' + c.goalLosses + ' perdidas por hora). Última hora: ' + money(s.goal.lastHour) + '. Promedio por hora desde que se encendió hoy: ' + (s.goal.perHour == null ? '—' : money(s.goal.perHour)) + ' en ' + (s.goal.hours || 0) + ' h. Freno de cuenta: −' + c.accountStopPct + '% desde ' + money(s.acctStart || 0) + '.');
  (s.cycles || []).slice(0, 6).forEach((r) => lines.push('- ciclo ' + hora(r.t - 900000) + ': neto ' + money(r.net) + ' (' + r.won + 'G/' + r.lost + 'P), aciertos del día ' + (r.wrDay == null ? '—' : Math.round(r.wrDay * 100) + '%') + ', saldo ' + money(r.balance)));
  lines.push('LO QUE VE LA NUBE AHORA (por activo):');
  Object.values(s.view || {}).forEach((v) => lines.push('- ' + v.sym + ': ' + (v.err ? 'error ' + v.err : 'precio ' + v.spot + (v.strike ? ', strike ' + v.strike : '') + (v.secsLeft != null ? ', faltan ' + v.secsLeft + ' s' : '') + (v.pYes != null ? ', prob. SÍ ' + Math.round(v.pYes * 100) + '%' : '') + (v.yesAsk != null ? ', SÍ ' + v.yesAsk + ' / NO ' + v.noAsk : '') + ', decisión: ' + v.dec)));
  lines.push('OPERACIONES ABIERTAS DE LA NUBE: ' + (s.positions.length ? s.positions.map((p) => p.sym + ' ' + lado(p.side) + ' ×' + p.n + ' a $' + p.price + ' (strike ' + p.strike + ', cierra ' + hora(p.closeMs) + ', ' + p.mode + ')').join('; ') : 'ninguna'));
  if (s.dudas) lines.push('ÓRDENES EN DUDA: ' + s.dudas + '. Se cortó la respuesta de Kalshi; el bot pregunta cada minuto y no compra hasta aclararlo.');
  lines.push('ÚLTIMAS OPERACIONES CERRADAS DE LA NUBE (más reciente primero):');
  s.history.slice(0, 25).forEach((h) => lines.push('- ' + hora(h.at) + ' ' + h.sym + ' ' + lado(h.side) + ' ×' + h.n + ' a $' + h.price + ', invertido ' + money(h.inv) + ', resultado ' + money(h.pnl) + ' (' + h.why + ', ' + h.mode + ', ' + h.ticker + ')'));
  if (!s.history.length) lines.push('- (sin operaciones todavía)');
  lines.push('REGISTRO RECIENTE DE LA NUBE:'); s.log.slice(0, 15).forEach((l) => lines.push('- ' + hora(l.t) + ' ' + l.m));
  lines.push('LABORATORIO (' + envLab + '): ' + rep.total + ' pruebas calificadas, ' + rep.pending + ' esperando resultado.' + (rep.best ? ' Mejor con datos suficientes: inicio min ' + rep.best.startMin + ', ventaja ≥' + Math.round(rep.best.minEdge * 100) + '%, precio ≤' + Math.round(rep.best.maxPrice * 100) + '¢.' : ' Aún no hay estrategia con 30+ operaciones.'));
  rep.rows.slice(0, 8).forEach((r) => r.n && lines.push('- min ' + r.startMin + ' · ≥' + Math.round(r.minEdge * 100) + '% · ≤' + Math.round(r.maxPrice * 100) + '¢: ' + r.n + ' ops, aciertos ' + Math.round(r.wr * 100) + '% (necesita ' + Math.round(r.need * 100) + '%), resultado ' + money(r.pnl) + ', z=' + r.z.toFixed(2) + ', por activo ' + Object.entries(r.sym).map(([k, u]) => k + ' ' + u[1] + '/' + u[0] + ' ' + money(u[2])).join(', ')));
  if (L && L.conf) { const v = Core.labVariant(L.conf.v); lines.push('CANDIDATA: min ' + v.startMin + ', ventaja ≥' + Math.round(v.minEdge * 100) + '%, precio ≤' + Math.round(v.maxPrice * 100) + '¢, ' + Core.salidaTxt(L.conf.x, c.tpPct) + ': ' + (L.conf.ok ? 'CONFIRMADA' : 'sin confirmar') + ', ' + L.conf.t[0] + ' de ' + Core.CONF_N + ' operaciones nuevas, ' + money(L.conf.t[1]) + '.'); }
  const cal = Core.calInforme(L && L.cal); if (cal.length) lines.push('¿EL MODELO ACIERTA LO QUE DICE?: ' + cal.map((r) => 'dice ' + Math.round(r.dice * 100) + '%, acierta ' + Math.round(r.acierta * 100) + '% (' + r.n + ' casos' + (r.corrige ? ', corregido' : '') + ')').join('; ') + '.');
  lines.splice(4, 0, filtTexto(L && L.filt));
  if (local && typeof local === 'object') {
    lines.push('BOT DEL CELULAR: cuenta ' + local.mode + ', ' + (local.running ? 'INICIADO' : 'en pausa') + '.');
    (local.positions || []).slice(0, 10).forEach((p) => lines.push('- abierta en celular: ' + p.sym + ' ' + lado(p.side) + ' ×' + p.n + ' a $' + p.price + ' (' + p.mode + ')'));
    (local.history || []).slice(0, 15).forEach((h) => lines.push('- cerrada en celular: ' + hora(h.at) + ' ' + h.sym + ' ' + lado(h.side) + ' ×' + h.n + ' a $' + h.price + ', resultado ' + money(h.pnl) + ' (' + h.why + ', ' + h.mode + ')'));
  }
  return lines.join('\n').slice(0, 14000);
}
async function chatAnswer(env, B, body) {
  if (!env.AI) return { error: 'Falta el enlace de Workers AI llamado AI en el Worker (Settings → Bindings → Add → Workers AI).' };
  const q = String(body.q || '').slice(0, 1500).trim(); if (!q) return { error: 'Escribe una pregunta.' };
  const sys = 'Eres el asistente de "Kalshi Bot 15m", la app de trading de contratos de 15 minutos de Kalshi del usuario. Respondes SIEMPRE en español, claro y sencillo (el usuario no es programador), con frases cortas y viñetas cuando ayuden. ' +
    'Usa SOLO los datos de abajo para hablar de operaciones, ajustes y resultados; si algo no está en los datos, dilo. No inventes números. ' +
    'Puedes explicar por qué el bot compró o no compró, analizar operaciones, comparar estrategias con el laboratorio y evaluar propuestas del usuario: da pros, contras y riesgos, y dile exactamente qué ajuste cambiar y dónde. ' +
    'Tú no puedes cambiar ajustes ni hacer operaciones; el usuario los cambia en la app. No prometas ganancias: esto es un estudio con datos pasados, no eres un asesor financiero con licencia. Si propone usar dinero real, recomienda montos mínimos y solo con evidencia del laboratorio (30+ operaciones y que acierte más de lo que necesita).\n\n' + GUIA + '\n\nDATOS ACTUALES:\n' + chatContext(env, B, body.local);
  const msgs = [{ role: 'system', content: sys }];
  (Array.isArray(body.hist) ? body.hist.slice(-6) : []).forEach((m) => { if (m && (m.role === 'user' || m.role === 'assistant')) msgs.push({ role: m.role, content: String(m.content || '').slice(0, 1500) }); });
  msgs.push({ role: 'user', content: q });
  let lastErr = '';
  for (const model of CHAT_MODELS) {
    try {
      const r = await env.AI.run(model, { messages: msgs, max_tokens: 700, temperature: 0.3 });
      const text = typeof r === 'string' ? r : r && (r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content));
      if (text) return { answer: String(text).trim(), model };
      lastErr = 'respuesta vacía';
    } catch (e) { lastErr = String(e.message || e); if (/neuron|quota|limit|4006/i.test(lastErr)) return { error: 'Se acabó la cuota gratis de IA de hoy en Cloudflare. Vuelve a intentar mañana.' }; }
  }
  return { error: 'La IA no respondió: ' + lastErr.slice(0, 200) };
}

export default {
  async scheduled(event, env, ctx) {
    if (!env.BOT) return;
    const B = await load(env);
    if (!B.settings.run && B.settings.lab === false && !(B.state.positions || []).some((p) => !p.done) && !B.state.dudas.length) { B.state.lastRun = Date.now(); await env.BOT.put('state', JSON.stringify(B.state)); return; }
    const bot = makeBot(env, B);
    try { await bot.tick(); } catch (e) { B.state.lastErr = String(e.message || e); }
    await saveAll(env, B);
  },
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    if (!env.BOT) return json({ error: 'Falta el enlace KV llamado BOT en el Worker' }, 500);
    if (u.pathname === '/' ) return json({ ok: true, bot: 'kalshi-bot-nube', version: VERSION });
    if (!(await authed(req, env))) return json({ error: 'Clave (CONTROL_TOKEN) incorrecta o no configurada' }, 401);
    const B = await load(env);
    if (u.pathname === '/estado') return json(summary(env, B));
    if (u.pathname === '/control' && req.method === 'POST') {
      let body = {}; try { body = await req.json(); } catch (e) {}
      const S = B.settings;
      if (body.mode) {
        if (!['sim', 'demo', 'real'].includes(body.mode)) return json({ error: 'Cuenta inválida' }, 400);
        if (body.mode === 'real' && env.ALLOW_REAL !== 'si') return json({ error: 'El Worker no permite dinero real (ALLOW_REAL no es "si")' }, 403);
        if (body.mode !== 'sim' && !(env['KALSHI_KEY_ID_' + body.mode.toUpperCase()] && env['KALSHI_PRIVATE_KEY_' + body.mode.toUpperCase()])) return json({ error: 'Faltan los secretos de la llave ' + body.mode.toUpperCase() + ' en el Worker' }, 400);
        if (body.mode !== S.mode) S.run = false;
        S.mode = body.mode;
      }
      if (body.assets && typeof body.assets === 'object') S.assets = body.assets;
      if (body.cfg && typeof body.cfg === 'object') S.cfg = Object.assign({}, Core.defaults, S.cfg, body.cfg);
      if (typeof body.run === 'boolean') { if (body.run && !S.run && B.state.acct) B.state.acct[S.mode] = 0; S.run = body.run; } // al encender, el saldo actual es el nuevo saldo inicial
      if (typeof body.lab === 'boolean') S.lab = body.lab;
      B.state.log.unshift({ t: Date.now(), m: 'Ajustes desde la app: ' + (S.run ? 'ENCENDIDO' : 'APAGADO') + ' · ' + S.mode.toUpperCase(), c: 'warn' });
      await saveAll(env, B);
      return json(summary(env, B));
    }
    if (u.pathname === '/chat' && req.method === 'POST') {
      let body = {}; try { body = await req.json(); } catch (e) {}
      const r = await chatAnswer(env, B, body); return json(r, r.error ? 400 : 200);
    }
    if (u.pathname === '/lab') { // laboratorio de la fuente de precios actual
      const env_ = makeBot(env, B).labEnv(), L = (B.state.labs && B.state.labs[env_]) || { since: null, pend: [], st: {}, bySym: {} };
      return json({ env: env_, on: B.settings.lab !== false, since: L.since, pend: L.pend.length, st: L.st, bySym: L.bySym, sal: L.sal || {}, conf: L.conf || null, fallos: L.fallos || [], cal: L.cal || {}, tpPct: B.settings.cfg.tpPct, filt: L.filt ? { since: L.filt.since, pend: L.filt.pend.length, st: L.filt.st } : null });
    }
    if (u.pathname === '/lab-reset' && req.method === 'POST') {
      const env_ = makeBot(env, B).labEnv(); if (B.state.labs) delete B.state.labs[env_];
      B.state.log.unshift({ t: Date.now(), m: 'Laboratorio reiniciado (' + env_ + ')', c: 'warn' }); await saveAll(env, B);
      return json({ ok: true });
    }
    if (u.pathname === '/ahora' && req.method === 'POST') { // revisar ya, sin esperar al minuto
      const bot = makeBot(env, B);
      try { await bot.tick(); } catch (e) { B.state.lastErr = String(e.message || e); }
      await saveAll(env, B);
      return json(summary(env, B));
    }
    if (u.pathname === '/probar-llave' && req.method === 'POST') {
      const bot = makeBot(env, B);
      try { const bal = await bot.getBalance(); return json({ ok: true, mode: bot.mode(), balance: bal }); } catch (e) { return json({ ok: false, error: String(e.message || e) }); }
    }
    return json({ error: 'Ruta no encontrada' }, 404);
  },
};
