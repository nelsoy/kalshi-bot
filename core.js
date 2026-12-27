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
