(function () {
  const $ = (id) => document.getElementById(id);
  const ASSETS = Core.ASSETS, byS = {}; ASSETS.forEach((a) => (byS[a.sym] = a));
  const BASE = { demo: 'https://external-api.demo.kalshi.co', real: 'https://api.elections.kalshi.com' }; // igual que proxy-worker.js
  const store = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };

  let S = Object.assign({ mode: 'sim', keyId: '', pem: '', proxy: '', assets: { BTC: true, ETH: true }, sound: true, vib: true, cfg: {} }, store.get('kbot.settings', {}));
  S.cfg = Object.assign({}, Core.defaults, S.cfg);
  // Llaves separadas para Demo y Real (las de versiones anteriores se copian a las dos)
  if (!S.keys) S.keys = { demo: { id: S.keyId || '', pem: S.pem || '' }, real: { id: S.keyId || '', pem: S.pem || '' } };
  delete S.keyId; delete S.pem;
  const keyOf = (env) => S.keys[env] || { id: '', pem: '' };
  const hasKey = (env) => !!(keyOf(env).id && keyOf(env).pem);
  if (S.mode === 'real') S.mode = 'sim'; // el modo real siempre se confirma de nuevo al abrir la app
  let D = store.get('kbot.data', { simBalance: 100, positions: [], day: '', dayPnl: {}, tradesToday: 0, lossStreak: 0, windows: {} });
  if (typeof D.dayPnl !== 'object') D.dayPnl = {};
  // Contadores por cuenta (sim / demo / real), para que los límites de REAL no frenen la demo y al revés
  if (typeof D.tradesToday !== 'object' || !D.tradesToday) D.tradesToday = {};
  if (typeof D.lossStreak !== 'object' || !D.lossStreak) D.lossStreak = {};
  let lastOk = 0, hiddenAt = 0, bgNote = '', audio = null;
  // Resaltado de eventos: azul al comprar, amarillo si ganó, rojo si perdió
  // Se guarda en el teléfono para que no se pierda al cerrar o recargar la app
  const FLASH_MS = 10 * 60000, BLINK_MS = 8000;
  const fkey = (sym) => S.mode + '|' + sym;
  function mark(sym, kind, text) {
    if (typeof D.flash !== 'object' || !D.flash) D.flash = {};
    const e = { sym, kind, text, at: Date.now(), mode: S.mode }; D.flash[fkey(sym)] = e; D.lastEvt = e; save();
  }
  const flashOf = (sym) => { const e = D.flash && D.flash[fkey(sym)]; return e && Date.now() - e.at < FLASH_MS ? e : null; };
  const hace = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min'; };
  let view = 'BTC', running = false, busy = false, keyObj = {}, lastErr = {}, wake = null, view_ = {};
  const today = () => Core.dia(); // día de Houston
  const save = () => store.set('kbot.data', D);
  const pnlToday = () => D.dayPnl[S.mode] || 0;
  const cnt = (k, m) => D[k][m || S.mode] || 0;
  const addPnl = (x) => {
    D.dayPnl[S.mode] = pnlToday() + x;
    const k = x >= 0 ? 'dayWon' : 'dayLost', n = x >= 0 ? 'nWon' : 'nLost';
    if (typeof D[k] !== 'object') D[k] = {}; if (typeof D[n] !== 'object') D[n] = {};
    D[k][S.mode] = (D[k][S.mode] || 0) + Math.abs(x); D[n][S.mode] = (D[n][S.mode] || 0) + 1;
  };
  const dayOf = (k) => (D[k] && D[k][S.mode]) || 0;
  const log = (t, cls) => { const el = $('log'); const d = document.createElement('div'); if (cls) d.className = cls; d.textContent = new Date().toLocaleTimeString() + '  ' + t; el.prepend(d); while (el.children.length > 80) el.removeChild(el.lastChild); };
  const money = (x) => (x < 0 ? '-$' : '$') + Math.abs(x).toFixed(2);
  const tag = () => (S.mode === 'sim' ? '[SIM] ' : S.mode === 'demo' ? '[DEMO] ' : '[REAL] ');
  const saveS = () => store.set('kbot.settings', Object.assign({}, S, { mode: S.mode === 'real' ? 'sim' : S.mode }));

  function beep(freq, ms, delay) {
    try {
      if (!S.sound) return; audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const t = audio.currentTime + (delay || 0), o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = freq; g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
      o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + ms / 1000 + 0.02);
    } catch (e) {}
  }
  function alertUser(kind) {
    if (kind === 'buy') { beep(660, 140); beep(880, 140, 0.18); try { if (S.vib && navigator.vibrate) navigator.vibrate(120); } catch (e) {} }
    else if (kind === 'win') { beep(784, 150); beep(988, 150, 0.2); beep(1175, 250, 0.4); try { if (S.vib && navigator.vibrate) navigator.vibrate([100, 60, 100, 60, 200]); } catch (e) {} }
    else { beep(300, 450); beep(220, 500, 0.5); try { if (S.vib && navigator.vibrate) navigator.vibrate([400, 100, 400]); } catch (e) {} }
  }
  function rollDay() {
    // El día guardado antes estaba en UTC: se convierte sin borrar los límites ya usados
    if (!D.diaHouston) { if (D.day === new Date().toISOString().slice(0, 10)) D.day = today(); D.diaHouston = true; save(); }
    if (D.day !== today()) { D.day = today(); D.dayPnl = {}; D.dayWon = {}; D.dayLost = {}; D.nWon = {}; D.nLost = {}; D.tradesToday = {}; D.lossStreak = {}; D.windows = {}; save(); }
  }

  // ---------- Kalshi ----------
  const envOf = () => (S.mode === 'real' ? 'real' : 'demo');
  const urlOf = (env, path) => (S.proxy ? S.proxy.replace(/\/$/, '') : BASE[env]) + path;
  async function kreq(method, path, body, signed, envOver) {
    const env = envOver || envOf(), headers = { 'Content-Type': 'application/json' };
    if (S.proxy) headers['x-kalshi-env'] = env;
    if (signed) {
      const k = keyOf(env);
      if (!keyObj[env]) { if (!k.pem || !k.id) throw new Error('Falta Key ID o llave privada de ' + env.toUpperCase()); keyObj[env] = await Core.importKey(k.pem); }
      Object.assign(headers, await Core.signHeaders(keyObj[env], k.id, method, path));
    }
    const r = await fetch(urlOf(env, path), { method, headers, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    if (!r.ok) throw new Error('Kalshi ' + r.status + ': ' + txt.slice(0, 160));
    return txt ? JSON.parse(txt) : {};
  }
  const pubEnv = () => (S.mode === 'demo' ? 'demo' : 'real');
  async function pub(path) {
    const env = pubEnv();
    const r = await fetch(urlOf(env, path), { headers: S.proxy ? { 'x-kalshi-env': env } : {} });
    if (!r.ok) throw new Error('Kalshi ' + r.status);
    return r.json();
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
    if (S.mode === 'sim') return D.simBalance;
    const j = await kreq('GET', '/trade-api/v2/portfolio/balance', null, true);
    return (j.balance || 0) / 100;
  }
  // Precios de 1 minuto: Coinbase primero; si el teléfono no llega, prueba Kraken, Binance US y Bitstamp
  const lastSrc = {};
  const SOURCES = {
    Coinbase: async (a) => {
      const r = await fetch('https://api.exchange.coinbase.com/products/' + a.cb + '/candles?granularity=60'); if (!r.ok) throw new Error(r.status);
      return (await r.json()).map((x) => [x[0], x[4]]);
    },
    Kraken: async (a) => {
      const pair = (a.sym === 'BTC' ? 'XBT' : a.sym === 'DOGE' ? 'XDG' : a.sym) + 'USD';
      const r = await fetch('https://api.kraken.com/0/public/OHLC?pair=' + pair + '&interval=1'); if (!r.ok) throw new Error(r.status);
      const j = await r.json(); if (j.error && j.error.length) throw new Error(j.error[0]);
      const k = Object.keys(j.result).find((x) => x !== 'last'); return j.result[k].map((x) => [x[0], parseFloat(x[4])]);
    },
    'Binance US': async (a) => {
      const r = await fetch('https://api.binance.us/api/v3/klines?symbol=' + a.sym + 'USDT&interval=1m&limit=60'); if (!r.ok) throw new Error(r.status);
      return (await r.json()).map((x) => [Math.floor(x[0] / 1000), parseFloat(x[4])]);
    },
    Bitstamp: async (a) => {
      const r = await fetch('https://www.bitstamp.net/api/v2/ohlc/' + a.sym.toLowerCase() + 'usd/?step=60&limit=60'); if (!r.ok) throw new Error(r.status);
      return ((await r.json()).data.ohlc || []).map((x) => [Number(x.timestamp), parseFloat(x.close)]);
    },
  };
  // Materias primas: Kalshi liquida con Pyth, pero Pyth ya cobra por sus datos.
  // El precio sale gratis de Hyperliquid (sin proxy) y se ajusta al nivel de Pyth con el strike.
  async function getHL(a) {
    const now = Date.now();
    const r = await fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'candleSnapshot', req: { coin: a.hl, interval: '1m', startTime: now - 5400000, endTime: now } }) });
    if (!r.ok) throw new Error('Hyperliquid ' + r.status);
    return Core.hlCloses(await r.json());
  }
  async function getCloses(a) {
    if (a.nofeed) throw new Error('Sin fuente gratis de precio para ' + a.name + ' (Pyth cobra)');
    if (a.hl) {
      const c = (await getHL(a)).filter((x) => isFinite(x[1]) && x[1] > 0).sort((x, y) => x[0] - y[0]);
      if (c.length < 20) throw new Error('Sin precio de ' + a.sym + ' en Hyperliquid (¿mercado cerrado?)');
      const t = c.slice(-40); return { closes: t.map((x) => x[1]), t: t.map((x) => x[0]), src: 'Hyperliquid' };
    }
    const names = Object.keys(SOURCES), first = lastSrc[a.sym];
    const order = first ? [first].concat(names.filter((n) => n !== first)) : names;
    const fails = [];
    for (const n of order) {
      try {
        const c = (await SOURCES[n](a)).filter((x) => isFinite(x[1]) && x[1] > 0).sort((x, y) => x[0] - y[0]);
        if (c.length < 20) throw new Error('pocos datos');
        if (lastSrc[a.sym] !== n) { if (n !== 'Coinbase') log('Precio de ' + a.sym + ' desde ' + n + ' (Coinbase no respondió).', 'warn'); lastSrc[a.sym] = n; }
        const t = c.slice(-40); return { closes: t.map((x) => x[1]), t: t.map((x) => x[0]), src: n };
      } catch (e) { fails.push(n + ': ' + (e.message || e)); }
    }
    throw new Error('Sin precio de ' + a.sym + ' (' + fails.join(' · ') + ')');
  }

  // ---------- Resolución y stop-loss ----------
  function finish(p, pnl, why) {
    if (!Array.isArray(D.history)) D.history = [];
    D.history.unshift({ at: p.at || (p.closeMs - 900000), end: Date.now(), sym: p.sym, side: p.side, n: p.n, price: p.price, inv: +(p.n * p.price + Core.fee(p.price, p.n)).toFixed(2), pnl: +pnl.toFixed(2), why, mode: p.mode, ticker: p.ticker, prob: p.prob, probModelo: p.probModelo });
    if (D.history.length > 1000) D.history.length = 1000;
    p.done = true; p.pnl = pnl; addPnl(pnl); D.lossStreak[p.mode] = pnl < 0 ? cnt('lossStreak', p.mode) + 1 : 0;
    if (p.mode === 'sim') D.simBalance += pnl;
    const won = pnl >= 0, txt = why + ' ' + p.sym + ' ' + p.side.toUpperCase() + ' ' + money(pnl);
    mark(p.sym, won ? 'win' : 'loss', (won ? '✅ ' : '❌ ') + 'VENDIÓ · ' + txt);
    log(tag() + txt, won ? 'hl-win' : 'hl-loss'); alertUser(won ? 'win' : 'loss'); save();
  }
  async function manage() {
    const mine = D.positions.filter((p) => !p.done && p.mode === S.mode);
    for (const p of mine) {
      try {
        const a = byS[p.sym];
        if (Date.now() >= p.closeMs + 15000) { // liquidación
          let won = null;
          if (p.mode === 'sim' && !a.hl) {
            const { closes, t } = await getCloses(a); let idx = -1; for (let i = 0; i < t.length; i++) if (t[i] * 1000 < p.closeMs) idx = i;
            if (idx < 0) continue; const yes = closes[idx] >= p.strike; won = p.side === 'yes' ? yes : !yes;
          } else {
            const j = await pub('/trade-api/v2/markets/' + p.ticker); const res = j.market && j.market.result;
            if (res !== 'yes' && res !== 'no') continue; won = p.side === res;
          }
          finish(p, Core.pnlExit(p.price, won ? 1 : 0, p.n) + (won ? Core.fee(1, p.n) : 0), won ? 'GANÓ' : 'PERDIÓ');
        } else if ((S.cfg.stopLossOn || S.cfg.tpOn) && Date.now() < p.closeMs - 20000) { // toma de ganancia y stop-loss opcionales
          const j = await pub('/trade-api/v2/markets/' + p.ticker); const m = j.market || {};
          const bid = px(m, p.side + '_bid');
          if (S.cfg.tpOn && Core.tpHit(p.price, bid, p.n, S.cfg.tpPct)) {
            let n = p.n;
            if (p.mode !== 'sim') {
              const r = await kreq('POST', ORDERS_V2, orderV2(p.ticker, 'sell', p.side, p.n, bid), true);
              const o = r.order || r || {};
              const filled = o.fill_count != null ? parseFloat(o.fill_count) : (o.fill_count_fp != null ? parseFloat(o.fill_count_fp) : null);
              if (filled === 0) continue; // no se vendió: sigue abierta y lo intenta en el próximo ciclo
              if (filled != null && filled > 0 && filled < p.n) { // venta parcial: registra lo vendido y deja el resto abierto
                const rest = Object.assign({}, p, { n: p.n - filled }); D.positions.push(rest); n = filled; p.n = filled;
              }
            }
            finish(p, Core.pnlExit(p.price, bid, n), 'TOMA DE GANANCIA');
            // la compra cerrada con ganancia no cuenta para el límite por ventana: queda libre para otra entrada (la espera entre compras sigue)
            const w = winOf(p.ticker); if (w.n > 0) { D.windows[p.ticker] = { n: w.n - 1, last: w.last }; save(); log(tag() + p.sym + ': vendida con ganancia, queda libre para otra compra en esta ventana.'); }
          } else if (S.cfg.stopLossOn && bid > 0 && Core.stopHit(p.price, bid, S.cfg.stopLossPct)) {
            if (p.mode !== 'sim') {
              const body = orderV2(p.ticker, 'sell', p.side, p.n, Math.max(0.01, bid - 0.01));
              await kreq('POST', ORDERS_V2, body, true);
            }
            finish(p, Core.pnlExit(p.price, bid, p.n), 'STOP-LOSS');
          }
        }
      } catch (e) { note('manage', e.message); }
    }
    D.positions = D.positions.filter((p) => !p.done || Date.now() - p.closeMs < 3600e3);
    Object.keys(D.windows).forEach((k) => { const w = D.windows[k]; if ((typeof w === 'number' ? w : w.last) < Date.now() - 86400e3) delete D.windows[k]; });
  }
  const note = (k, msg) => { if (lastErr[k] !== msg) log('Error ' + k + ': ' + msg, 'bad'); lastErr[k] = msg; };

  // ---------- Ciclo principal ----------
  // Varias compras por ventana: máximo cfg.maxPerWindow, con una espera de cfg.cooldownSec entre compras
  const winOf = (tk) => { const w = D.windows[tk]; return typeof w === 'number' ? { n: 1, last: w } : (w || { n: 0, last: 0 }); };
  function winBlock(tk) {
    const w = winOf(tk), max = Math.max(1, Number(S.cfg.maxPerWindow) || 1), cd = Math.max(0, Number(S.cfg.cooldownSec) || 0);
    if (w.n >= max) return 'Ya hizo ' + w.n + ' compra(s) en esta ventana (máx. ' + max + ')';
    const wait = Math.ceil((w.last + cd * 1000 - Date.now()) / 1000);
    if (w.n > 0 && wait > 0) return 'Espera ' + wait + ' s antes de otra compra en esta ventana';
    return '';
  }
  async function evalAsset(a, balance) {
    const { closes, t, src } = await getCloses(a);
    let f = Core.features(closes);
    const m = await getMarket(a);
    const out = { sym: a.sym, spot: f.last, src, tk: m ? m.ticker : 'sin mercado abierto' };
    if (!m) return out;
    const strike = m.floor_strike != null ? Number(m.floor_strike) : (m.cap_strike != null ? Number(m.cap_strike) : NaN);
    const closeMs = new Date(m.close_time).getTime(), secsLeft = (closeMs - Date.now()) / 1000, minLeft = secsLeft / 60, elapsed = 15 - minLeft;
    const yesAsk = px(m, 'yes_ask'), noAsk = px(m, 'no_ask');
    Object.assign(out, { strike, secsLeft, elapsed, phase: Core.phase(elapsed).name, yesAsk, noAsk, yesBid: px(m, 'yes_bid'), noBid: px(m, 'no_bid') });
    if (isNaN(strike)) { out.dec = 'Sin strike: no opero'; return out; }
    if (a.hl) { // ajusta Hyperliquid al nivel de Pyth usando el strike
      const rb = Core.rebase(closes, t, strike, closeMs - 900000);
      if (!rb.ok) { out.dec = 'No opero: ' + rb.why; return out; }
      f = Core.features(rb.closes); out.spot = f.last;
    }
    const pr = Core.probYes(f, strike, minLeft); out.pm = pr.p;
    const open = D.positions.filter((p) => !p.done && p.mode === S.mode);
    const state = { dayPnl: pnlToday(), exposure: open.reduce((s, p) => s + p.n * p.price, 0), openPositions: open.length, tradesToday: cnt('tradesToday'), lossStreak: cnt('lossStreak'), windowBlock: winBlock(m.ticker) };
    // la corrección se aprende en la nube; aquí se usa si viene de la misma fuente de precios
    const corr = cloudState && cloudState.corrEnv === (S.mode === 'demo' ? 'demo' : 'real') ? cloudState.corr : null;
    const d = Core.decide({ pYes: pr.p, confidence: pr.confidence, yesAsk, noAsk, elapsedMin: elapsed, secsLeft, state, balance, corr }, S.cfg);
    const e = d.edge || Core.edge(pr.p, yesAsk, noAsk); out.edge = e;
    out.dec = d.action === 'buy' ? 'COMPRAR ' + d.side.toUpperCase() + ' x' + d.contracts : d.reason;
    if (running && S.assets[a.sym] && d.action === 'buy' && !(S.mode === 'real' && realEnd)) await place(a, m, d, strike, closeMs);
    return out;
  }
  async function tick() {
    if (busy) return; busy = true;
    try {
      rollDay();
      let balance = 0, balOk = false; try { balance = await getBalance(); balOk = true; } catch (e) { note('saldo', e.message); }
      const syms = ASSETS.filter((a) => S.assets[a.sym] || a.sym === view);
      for (const a of syms) {
        try { view_[a.sym] = await evalAsset(a, balance); lastErr[a.sym] = ''; track(view_[a.sym]); } catch (e) { note(a.sym, e.message); view_[a.sym] = { sym: a.sym, err: e.message }; }
      }
      await manage();
      checkRealEnd(balance, balOk);
      lastOk = Date.now(); paint(balance);
    } finally { busy = false; }
  }
  // ---------- Fin de la sesión REAL → sigue en Demo / Simulado ----------
  // Cuando REAL termina (meta del día, pérdida diaria, racha, límite de operaciones, saldo mínimo o freno de cuenta),
  // deja de comprar, espera que cierren las posiciones reales y pasa solo a Demo (o Simulado) para seguir juntando resultados.
  let realEnd = '', realStart = null, realWaitLog = 0;
  function realEndReason(balance, balOk) {
    const c = S.cfg, pnl = pnlToday();
    if (Number(c.realGoalDay) > 0 && pnl >= Number(c.realGoalDay)) return 'meta del día cumplida (' + money(pnl) + ')';
    if (pnl <= -c.maxDailyLoss) return 'pérdida diaria máxima (' + money(pnl) + ')';
    if (cnt('lossStreak') >= c.maxLossStreak) return cnt('lossStreak') + ' pérdidas seguidas';
    if (cnt('tradesToday') >= c.maxTradesPerDay) return 'límite de ' + c.maxTradesPerDay + ' operaciones del día';
    if (balOk && balance > 0 && balance < c.minBalance) return 'saldo bajo el mínimo (' + money(balance) + ')';
    const pct = Number(c.accountStopPct) || 0;
    if (balOk && pct > 0 && realStart > 0 && balance < realStart * (1 - pct / 100)) return 'freno de cuenta (−' + pct + '% desde ' + money(realStart) + ')';
    return '';
  }
  function checkRealEnd(balance, balOk) {
    if (S.mode !== 'real' || !running) { realEnd = ''; realStart = null; return; }
    if (balOk && balance > 0 && realStart == null) realStart = balance;
    const after = S.cfg.afterReal || 'demo';
    if (after === 'off') return;
    if (!realEnd) {
      realEnd = realEndReason(balance, balOk);
      if (!realEnd) return;
      log('🏁 REAL terminó: ' + realEnd + '. Ya no compro más en real.', 'warn'); alertUser(pnlToday() >= 0 ? 'win' : 'loss');
    }
    const open = D.positions.filter((p) => !p.done && p.mode === 'real').length;
    if (open > 0) { if (Date.now() - realWaitLog > 60000) { realWaitLog = Date.now(); log('Espero que cierren ' + open + ' posición(es) REAL antes de pasar a ' + (after === 'sim' ? 'Simulado' : 'Demo') + '.'); } return; }
    const to = after === 'demo' && hasKey('demo') ? 'demo' : 'sim';
    if (after === 'demo' && to === 'sim') log('No hay llave DEMO guardada: paso a Simulado.', 'warn');
    const why = realEnd; realEnd = ''; realStart = null;
    setMode(to);
    log('🔁 Cambio automático: REAL terminó (' + why + '). Sigo en ' + (to === 'demo' ? 'DEMO' : 'SIMULADO') + ' para juntar más resultados.', 'ok');
    setTimeout(() => { if (!running && S.mode === to) $('start').onclick(); }, 1500);
  }
  async function place(a, m, d, strike, closeMs) {
    const w0 = winOf(m.ticker); D.windows[m.ticker] = { n: w0.n + 1, last: Date.now() };
    const pos = { sym: a.sym, ticker: m.ticker, side: d.side, price: d.price, n: d.contracts, strike, closeMs, mode: S.mode, done: false, at: Date.now(), prob: +d.edge.p.toFixed(3), probModelo: +(d.edge.pModelo || d.edge.p).toFixed(3) };
    try {
      if (S.mode !== 'sim') {
        const body = orderV2(m.ticker, 'buy', d.side, d.contracts, d.price);
        const j = await kreq('POST', ORDERS_V2, body, true);
        const o = j.order || j || {}; pos.orderId = o.order_id;
        const filled = o.fill_count != null ? parseFloat(o.fill_count) : (o.fill_count_fp != null ? parseFloat(o.fill_count_fp) : null);
        // IOC: lo que no se llenó lo cancela Kalshi solo
        if (filled != null && filled > 0 && filled < d.contracts) log(tag() + 'Se llenaron ' + filled + ' de ' + d.contracts + '; el resto lo canceló Kalshi.', 'warn');
        if (filled === 0) { log(tag() + 'La orden no se llenó; no abrí posición.', 'warn'); save(); return; }
        if (filled != null && filled > 0) pos.n = filled;
      }
      D.positions.push(pos); D.tradesToday[pos.mode] = cnt('tradesToday', pos.mode) + 1; save();
      alertUser('buy');
      mark(a.sym, 'buy', '🛒 COMPRÓ ' + a.sym + ' ' + d.side.toUpperCase() + ' ×' + pos.n + ' a $' + d.price.toFixed(2));
      log(tag() + 'Compra ' + a.sym + ' ' + d.side.toUpperCase() + ' x' + pos.n + ' @ ' + d.price.toFixed(2) + ' (' + d.reason + ')', 'hl-buy');
    } catch (e) { log('Orden falló: ' + e.message, 'bad'); save(); }
  }

  // ---------- Gráfica de cada ventana (solo en memoria, máx. ~160 puntos por mercado) ----------
  const hist = {};
  const midOf = (b, k) => (b > 0 && k > 0 ? (b + k) / 2 : k > 0 ? k : b > 0 ? b : null);
  function track(v) {
    if (!v || !v.tk || v.yesAsk == null) return;
    const y = midOf(v.yesBid, v.yesAsk); if (y == null) return;
    const h = hist[v.tk] || (hist[v.tk] = []);
    h.push([15 - v.secsLeft / 60, y, v.pm != null ? v.pm : null]);
    if (h.length > 160) h.shift();
    Object.keys(hist).forEach((k) => { if (k !== v.tk && k.split('-')[0] === v.tk.split('-')[0]) delete hist[k]; }); // borra ventanas viejas
  }
  // Barra SÍ / NO: cuánto paga el mercado por cada lado ahora mismo
  function yesNoBar(v) {
    const y = midOf(v.yesBid, v.yesAsk), n = midOf(v.noBid, v.noAsk); if (y == null || n == null) return null;
    const pct = Math.round(Math.max(0, Math.min(1, y / (y + n))) * 100);
    const box = document.createElement('div'); box.className = 'ynb';
    box.innerHTML = '<div class="ynl"><span class="ok">SÍ ' + Math.round(y * 100) + '¢</span>' + (v.pm != null ? '<span class="mut">bot: ' + Math.round(v.pm * 100) + '% SÍ</span>' : '') + '<span class="bad">NO ' + Math.round(n * 100) + '¢</span></div>' +
      '<div class="ynbar"><i style="width:' + pct + '%"></i></div>';
    return box;
  }
  // Precio actual contra la meta (strike)
  function goalLine(v) {
    if (!(v.spot > 0) || !(v.strike > 0)) return null;
    const d = v.spot - v.strike, up = d >= 0, f = (x) => x.toLocaleString(undefined, { maximumFractionDigits: v.strike < 10 ? 4 : 2 });
    const el = document.createElement('div'); el.className = 'goal ' + (up ? 'ok' : 'bad');
    el.textContent = (up ? '▲ ' : '▼ ') + 'Precio ' + f(v.spot) + ' vs meta ' + f(v.strike) + ' (' + (up ? '+' : '−') + f(Math.abs(d)) + ', ' + (up ? 'gana SÍ' : 'gana NO') + ')';
    return el;
  }
  // Gráfica SVG: línea verde = precio del SÍ, punteada azul = probabilidad del bot, gris = tu entrada
  function sparkSvg(tk, poss) {
    const h = hist[tk] || []; if (h.length < 2) return null;
    const W = 300, H = 70, X = (m) => (Math.max(0, Math.min(15, m)) / 15) * W, Y = (p) => H - 4 - p * (H - 8);
    const path = (i) => h.filter((r) => r[i] != null).map((r, j) => (j ? 'L' : 'M') + X(r[0]).toFixed(1) + ' ' + Y(r[i]).toFixed(1)).join('');
    let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" class="spark" role="img" aria-label="Precio del SÍ durante la ventana">';
    s += '<line x1="0" x2="' + W + '" y1="' + Y(0.5) + '" y2="' + Y(0.5) + '" class="g50"/>';
    poss.forEach((p) => { const e = p.side === 'yes' ? p.price : 1 - p.price; s += '<line x1="0" x2="' + W + '" y1="' + Y(e).toFixed(1) + '" y2="' + Y(e).toFixed(1) + '" class="gin"/>'; });
    s += '<path d="' + path(2) + '" class="gpm"/><path d="' + path(1) + '" class="gys"/>';
    const last = h[h.length - 1]; s += '<circle cx="' + X(last[0]).toFixed(1) + '" cy="' + Y(last[1]).toFixed(1) + '" r="3" class="gdot"/></svg>';
    const box = document.createElement('div'); box.className = 'sparkbox';
    box.innerHTML = s + '<div class="lab"><span>min 0</span><span><i class="k ys"></i>SÍ <i class="k pm"></i>bot <i class="k in"></i>tu entrada</span><span>15</span></div>';
    return box;
  }

  // ---------- UI ----------
  function paint(balance) {
    const v = view_[view] || {};
    $('spot').textContent = view + (v.spot ? ' $' + v.spot.toLocaleString(undefined, { maximumFractionDigits: 4 }) : ' —');
    $('tk').textContent = v.err ? 'error' : (v.tk || '—') + (v.src ? ' · precio: ' + v.src : '');
    $('strike').textContent = v.strike != null ? (isNaN(v.strike) ? 'no disponible' : '$' + v.strike.toLocaleString(undefined, { maximumFractionDigits: 4 })) : '—';
    $('left').textContent = v.secsLeft != null ? Math.floor(v.secsLeft / 60) + ':' + String(Math.floor(v.secsLeft % 60)).padStart(2, '0') : '—';
    $('phase').textContent = v.phase || '—';
    $('pm').textContent = v.pm != null ? (v.pm * 100).toFixed(0) + '%' : '—';
    $('ask').textContent = v.yesAsk != null ? v.yesAsk.toFixed(2) + ' / ' + v.noAsk.toFixed(2) : '—';
    $('edge').textContent = v.edge ? (v.edge.net * 100).toFixed(1) + '% (' + v.edge.side.toUpperCase() + ')' : '—';
    $('dec').textContent = v.err || v.dec || '—';
    $('bal').textContent = money(balance);
    const p = pnlToday(); $('pnl').textContent = money(p); $('pnl').className = p < 0 ? 'bad' : 'ok';
    $('won').textContent = '+' + money(dayOf('dayWon')); $('lost').textContent = '-' + money(dayOf('dayLost'));
    $('nw').textContent = dayOf('nWon'); $('nl').textContent = dayOf('nLost');
    $('pos').textContent = D.positions.filter((x) => !x.done && x.mode === S.mode).length; $('nt').textContent = cnt('tradesToday');
    cardsPaint(); paintLive();
  }
  const FASES = [[7, 'Observación'], [9, 'Confirmación'], [12, 'Activa'], [14, 'Tardía'], [15, 'Final']];
  function paintLive() {
    const st = $('status'), ago = lastOk ? Math.round((Date.now() - lastOk) / 1000) : null;
    const errs = ASSETS.filter((a) => (S.assets[a.sym] || a.sym === view) && view_[a.sym] && view_[a.sym].err);
    const on = ASSETS.filter((a) => S.assets[a.sym]).map((a) => a.sym).join(', ') || 'ningún activo';
    let cls, t, sub;
    if (ago != null && ago > 20) { cls = 'err'; t = 'SIN REVISAR'; sub = 'Hace ' + ago + ' s que no reviso. ' + (document.visibilityState === 'hidden' ? 'La app está en segundo plano.' : 'Revisa tu internet.') + bgNote; }
    else if (errs.length && errs.length === ASSETS.filter((a) => S.assets[a.sym] || a.sym === view).length) { cls = 'err'; t = 'ERROR'; sub = errs[0].sym + ': ' + String(view_[errs[0].sym].err).slice(0, 90) + (/fetch/i.test(view_[errs[0].sym].err) ? ' · Sin conexión con Coinbase o Kalshi: revisa internet, DNS privado o bloqueador.' : ''); }
    else if (running) { cls = 'run'; t = 'TRABAJANDO'; sub = 'Buscando entrada en ' + on + (ago != null ? ' · revisó hace ' + ago + ' s' : '') + bgNote; }
    else { cls = 'pause'; t = 'PAUSADO'; sub = 'Solo observo, no opero' + (ago != null ? ' · revisó hace ' + ago + ' s' : ''); }
    st.className = 'status ' + cls; $('stTxt').textContent = t; $('stSub').textContent = sub;
    const ev = $('evt');
    const le = D.lastEvt;
    if (le && le.mode === S.mode && Date.now() - le.at < FLASH_MS) { ev.hidden = false; ev.className = 'evt f-' + le.kind + (Date.now() - le.at < BLINK_MS ? ' blink' : ''); ev.textContent = le.text + ' · hace ' + hace(le.at); }
    else ev.hidden = true;
    const v = view_[view] || {}; $('wsym').textContent = view;
    if (v.secsLeft != null) {
      const el = Math.max(0, Math.min(15, v.elapsed)); $('wmark').style.left = 'calc(' + (el / 15 * 100) + '% - 1px)';
      const s = Math.max(0, Math.floor(v.secsLeft - (Date.now() - lastOk) / 1000)); $('wleft').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') + ' restantes · ' + v.phase;
      const w = 9 - el - (Date.now() - lastOk) / 60000; const ph = Core.phase(el);
      $('wenter').textContent = ph.trade ? 'Ahora (fase ' + ph.name.toLowerCase() + ')' : (w > 0 ? Math.floor(w) + ':' + String(Math.floor((w % 1) * 60)).padStart(2, '0') : 'próxima ventana');
    }
  }
  function cardsPaint() {
    const el = $('cards'); el.textContent = '';
    ASSETS.filter((a) => S.assets[a.sym]).forEach((a) => {
      const v = view_[a.sym] || {}, c = document.createElement('div'); c.className = 'card acard';
      // operaciones abiertas del celular + las de la nube (marcadas con ☁️)
      const cposs = ((cloudState && cloudState.positions) || []).filter((p) => !p.done && p.sym === a.sym).map((p) => Object.assign({ cloud: true }, p));
      const poss = D.positions.filter((p) => !p.done && p.mode === S.mode && p.sym === a.sym).concat(cposs), pos = poss[0];
      let tag = 't3', tt = 'SIN DATOS', line = v.err || 'Cargando…';
      if (v.err) { tag = 't4'; tt = 'ERROR'; }
      else if (pos) {
        const nTot = poss.reduce((s, p) => s + p.n, 0);
        tag = 't2'; tt = (cposs.length ? '☁️ ' : '') + 'COMPRÓ ×' + nTot + (poss.length > 1 ? ' (' + poss.length + ')' : '');
        let pl = 0, known = false;
        poss.forEach((p) => { const bid = v.tk === p.ticker ? (p.side === 'yes' ? v.yesBid : v.noBid) : null; if (bid) { pl += (bid - p.price) * p.n; known = true; } });
        line = poss.map((p) => (p.cloud ? '☁️ Nube ' + (p.mode || '').toUpperCase() + ': ' : '') + (p.side === 'yes' ? 'SÍ' : 'NO') + ' ×' + p.n + ' a $' + p.price.toFixed(2)).join(' · ') + (known ? ' · ahora ' + (pl >= 0 ? '+' : '-') + '$' + Math.abs(pl).toFixed(2) : '');
      } else if (v.dec) {
        line = v.dec; tag = v.dec.indexOf('COMPRAR') === 0 ? 't2' : (v.dec.indexOf('Fase') === 0 ? 't3' : 't1'); tt = v.dec.indexOf('COMPRAR') === 0 ? 'ENTRANDO' : (v.dec.indexOf('Fase') === 0 ? 'OBSERVANDO' : 'ESPERANDO');
      }
      const fl = flashOf(a.sym), fresh = fl && Date.now() - fl.at < BLINK_MS;
      if (pos && !v.err) { // compra activa: azul todo el tiempo que siga abierta
        c.className += ' f-buy' + (fresh && fl.kind === 'buy' ? ' blink' : ''); tag = 'tf-buy';
      } else if (fl && fl.kind !== 'buy' && !v.err) { // resultado: amarillo si ganó, rojo si perdió (10 min)
        c.className += ' f-' + fl.kind + (fresh ? ' blink' : ''); tag = 'tf-' + fl.kind; tt = fl.kind === 'win' ? 'GANÓ' : 'PERDIÓ'; line = fl.text + ' · hace ' + hace(fl.at);
      }
      const top = document.createElement('div'); top.className = 'a';
      const b = document.createElement('b'); b.textContent = a.sym + (v.spot ? ' $' + v.spot.toLocaleString(undefined, { maximumFractionDigits: 4 }) : '');
      const g = document.createElement('span'); g.className = 'tag ' + tag; g.textContent = tt; top.appendChild(b); top.appendChild(g);
      const d = document.createElement('div'); d.className = 'mut'; d.style.fontSize = '13px'; d.textContent = line;
      c.appendChild(top); c.appendChild(d);
      if (!v.err && v.tk) {
        const gl = goalLine(v); if (gl) c.appendChild(gl);
        const yb = yesNoBar(v); if (yb) c.appendChild(yb);
        if (pos) { const sp = sparkSvg(v.tk, poss.filter((p) => p.ticker === v.tk)); if (sp) c.appendChild(sp); }
      }
      el.appendChild(c);
    });
  }
  function chips() {
    const el = $('chips'); el.textContent = '';
    ASSETS.forEach((a) => {
      const c = document.createElement('div'); c.className = 'chip' + (a.sym === view ? ' on' : '');
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!S.assets[a.sym]; cb.id = 'cb_' + a.sym; cb.setAttribute('aria-label', 'Operar ' + a.sym);
      cb.onchange = () => { S.assets[a.sym] = cb.checked; saveS(); };
      const sp = document.createElement('span'); sp.textContent = a.sym; sp.onclick = () => { view = a.sym; chips(); tick(); };
      c.appendChild(cb); c.appendChild(sp); el.appendChild(c);
    });
  }
  function paintMode() {
    const t = $('modeTag'); t.textContent = S.mode === 'sim' ? 'SIMULADO' : S.mode === 'demo' ? 'DEMO KALSHI' : 'DINERO REAL';
    t.className = 'pill ' + (S.mode === 'sim' ? 'sim' : S.mode === 'demo' ? 'demo' : 'real'); $('modeTop').value = S.mode;
  }
  function stopBot(msg, keep) { running = false; if (!keep) { S.autoRun = false; saveS(); } $('start').textContent = 'Iniciar bot'; if (wake) { try { wake.release(); } catch (e) {} wake = null; } if (msg) log(msg, 'warn'); }
  function setMode(m) { stopBot(); S.mode = m; view_ = {}; saveS(); paintMode(); log('Cuenta: ' + (m === 'sim' ? 'simulada' : m === 'demo' ? 'demo de Kalshi' : 'DINERO REAL') + '. El bot quedó en pausa.', m === 'real' ? 'bad' : ''); tick(); }
  $('modeTop').onchange = () => {
    const m = $('modeTop').value;
    if (m === 'real') { $('realBox').hidden = false; $('modeTop').value = S.mode; return; }
    $('realBox').hidden = true; setMode(m);
  };
  $('realBtn').onclick = () => {
    if ($('realOk').value.trim() !== 'REAL') { log('Escribe REAL (mayúsculas) para confirmar.', 'warn'); return; }
    if (!hasKey('real')) { log('Primero guarda tu llave REAL en Ajustes → Conectar con Kalshi.', 'bad'); show(1); return; }
    $('realOk').value = ''; $('realBox').hidden = true; setMode('real');
  };
  $('edgeTop').onchange = () => { S.cfg.minEdge = Number($('edgeTop').value) / 100; saveS(); log('Ventaja mínima: ' + $('edgeTop').value + '%'); };

  const CFG = [ // [campo, escala mostrada]
    ['startMin', 1], ['goalHour', 1], ['goalMinHour', 1], ['accountStopPct', 1], ['maxPerWindow', 1], ['cooldownSec', 1], ['minConfidence', 100], ['minPrice', 1], ['maxPrice', 1], ['maxPositions', 1], ['maxLossStreak', 1], ['kelly', 1], ['minBalance', 1],
    ['maxPerTrade', 1], ['maxExposure', 1], ['maxDailyLoss', 1], ['maxContracts', 1], ['maxTradesPerDay', 1], ['stopLossPct', 1], ['realGoalDay', 1], ['tpPct', 1]];
  function loadForm() {
    $('s_sound').value = S.sound ? '1' : '0'; $('s_vib').value = S.vib ? '1' : '0'; $('proxy').value = S.proxy; $('edgeTop').value = String(Math.round(S.cfg.minEdge * 100));
    ['demo', 'real'].forEach((env) => { $('kid_' + env).value = keyOf(env).id; $('pem_' + env).value = keyOf(env).pem; $('st_' + env).textContent = hasKey(env) ? 'Llave guardada. Toca Probar conexión.' : 'Sin llave.'; });
    const c = S.cfg; CFG.forEach(([k, m]) => { const el = $('c_' + k); if (el) el.value = Math.round(c[k] * m * 1000) / 1000; });
    $('c_minEdge').value = Math.round(c.minEdge * 1000) / 10; $('c_stopLossOn').value = c.stopLossOn ? '1' : '0'; $('c_tpOn').value = c.tpOn ? '1' : '0'; $('c_corrOn').value = c.corrOn !== false ? '1' : '0'; $('c_goalOn').value = c.goalOn ? '1' : '0'; $('c_afterReal').value = c.afterReal || 'demo';
    $('howto').open = !hasKey('demo') && !hasKey('real');
    $('h_mode').value = S.mode; $('cloudUrl').value = cloudCfg().url; $('cloudTok').value = cloudCfg().token;
  }
  function readKeys(env) { S.keys[env] = { id: $('kid_' + env).value.trim(), pem: $('pem_' + env).value.trim() }; keyObj[env] = null; }
  $('save').onclick = () => {
    S.sound = $('s_sound').value === '1'; S.vib = $('s_vib').value === '1'; if (S.sound) beep(880, 120); try { if (S.vib && navigator.vibrate) navigator.vibrate(80); } catch (e) {}
    S.proxy = $('proxy').value.trim(); readKeys('demo'); readKeys('real');
    const c = Object.assign({}, S.cfg);
    CFG.forEach(([k, m]) => { const el = $('c_' + k); if (!el) return; const x = Number(el.value); if (el.value !== '' && isFinite(x)) c[k] = x / m; });
    const me = Number($('c_minEdge').value); if (isFinite(me) && me > 0) c.minEdge = me / 100;
    c.stopLossOn = $('c_stopLossOn').value === '1'; c.tpOn = $('c_tpOn').value === '1'; c.corrOn = $('c_corrOn').value === '1'; c.goalOn = $('c_goalOn').value === '1'; c.afterReal = $('c_afterReal').value; c.maxExposure = Math.min(c.maxExposure, 100); c.maxPerWindow = Math.max(1, Math.round(c.maxPerWindow));
    if (c.minPrice >= c.maxPrice) { log('El precio mínimo debe ser menor que el máximo. No guardé.', 'bad'); return; }
    S.cfg = c; saveS(); loadForm(); show(0);
    log('Ajustes guardados. Hasta ' + c.maxPerWindow + ' compra(s) por ventana, espera ' + c.cooldownSec + ' s. Toma de ganancia: ' + (c.tpOn ? c.tpPct + '%' : 'apagada') + '. Stop-loss: ' + (c.stopLossOn ? c.stopLossPct + '%' : 'apagado'));
  };
  $('diag').onclick = async () => {
    const out = $('diagOut'); out.textContent = 'Probando…';
    const cb = byS.BTC || ASSETS[0];
    const tests = Object.keys(SOURCES).map((n) => [n, () => SOURCES[n](cb).then((c) => c.length + ' velas')]);
    tests.push(['Kalshi directo', () => fetch(BASE.real + '/trade-api/v2/markets?series_ticker=KXBTC15M&limit=1').then((r) => { if (!r.ok) throw new Error(r.status); return 'OK'; })]);
    if (S.proxy) tests.push(['Kalshi por proxy', () => fetch(S.proxy.replace(/\/$/, '') + '/trade-api/v2/markets?series_ticker=KXBTC15M&limit=1', { headers: { 'x-kalshi-env': 'real' } }).then((r) => { if (!r.ok) throw new Error(r.status); return 'OK'; })]);
    const res = await Promise.all(tests.map(async ([n, f]) => { try { return '✅ ' + n + ': ' + (await f()); } catch (e) { return '❌ ' + n + ': ' + (e.message || e); } }));
    const ua = navigator.userAgent, br = /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /EdgA/.test(ua) ? 'Edge' : /Brave/.test(ua) || navigator.brave ? 'Brave' : /OPR|Opera/.test(ua) ? 'Opera' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : 'otro';
    out.textContent = res.join('\n') + '\nNavegador: ' + br + (window.matchMedia('(display-mode: standalone)').matches ? ' (app instalada)' : '') + ' · Proxy: ' + (S.proxy || 'vacío');
  };
  $('c_reset').onclick = () => { S.cfg = Object.assign({}, Core.defaults); saveS(); loadForm(); log('Valores de fábrica restaurados.', 'warn'); };
  ['demo', 'real'].forEach((env) => {
    $('file_' + env).onchange = (ev) => { const f = ev.target.files[0]; if (!f) return; const r = new FileReader(); r.onload = () => { $('pem_' + env).value = String(r.result).trim(); $('st_' + env).textContent = 'Archivo cargado: ' + f.name + '. Ahora toca Probar conexión.'; }; r.readAsText(f); };
    $('test_' + env).onclick = async () => {
      readKeys(env); saveS(); const st = $('st_' + env);
      if (!hasKey(env)) { st.className = 'note bad'; st.textContent = 'Falta el Key ID o la llave privada.'; return; }
      st.className = 'note'; st.textContent = 'Probando…';
      try {
        const j = await kreq('GET', '/trade-api/v2/portfolio/balance', null, true, env);
        st.className = 'note ok'; st.textContent = '✅ Conectado a ' + env.toUpperCase() + '. Saldo: ' + money((j.balance || 0) / 100);
      } catch (e) {
        const m = String(e.message || e); let tip = '';
        if (/401|403|UNAUTHORIZED|signature/i.test(m)) tip = ' · La llave o el Key ID no coinciden, o es una llave de ' + (env === 'demo' ? 'REAL' : 'DEMO') + '.';
        else if (/fetch|network|CORS/i.test(m)) tip = ' · El navegador no llegó a Kalshi: pon la dirección de tu proxy abajo y prueba de nuevo.';
        else if (/leer la llave/i.test(m)) tip = ' · Copia la llave completa, con las líneas BEGIN y END.';
        st.className = 'note bad'; st.textContent = '❌ ' + m.slice(0, 120) + tip;
      }
    };
  });
  function show(i) { [0, 1, 2, 3].forEach((k) => { $('p' + (k + 1)).hidden = i !== k; $('t' + (k + 1)).className = i === k ? 'on' : ''; }); if (i === 2) { paintHist(); labLoad(); } }
  // ---------- Laboratorio (asesor de pruebas) ----------
  let labRep = null;
  const pc = (x) => Math.round(x * 100) + '%';
  const vName = (r) => 'min ' + r.startMin + ' · ≥' + Math.round(r.minEdge * 100) + '% · ≤' + Math.round(r.maxPrice * 100) + '¢';
  async function labLoad() {
    const adv = $('labAdv');
    if (!cloudCfg().url || !cloudCfg().token) { adv.textContent = 'Conecta el bot de la nube en Ajustes para usar el laboratorio.'; return; }
    adv.textContent = 'Leyendo el laboratorio…';
    try { const L = await cloud('/lab'); labRep = Core.labReport(L, 30); labRep.env = L.env; labRep.L = L; labRep.on = L.on; paintLab(); }
    catch (e) { adv.textContent = 'No pude leer el laboratorio: ' + e.message + ' (¿actualizaste el Worker?)'; }
  }
  function paintLab() {
    const R = labRep, adv = $('labAdv'), body = $('labBody'); body.textContent = ''; $('labSyms').textContent = '';
    const src = R.env === 'demo' ? 'precios de la Demo de Kalshi (pueden ser poco realistas)' : 'precios reales de Kalshi';
    const items = [];
    if (!R.on) items.push('⏸️ El laboratorio está apagado en la nube.');
    items.push('Fuente: ' + src + '. Operaciones de prueba calificadas: <b>' + R.total + '</b> · esperando resultado: ' + R.pending + (R.since ? ' · desde ' + new Date(R.since).toLocaleDateString() : '') + '.');
    const b = R.best;
    if (!b) {
      const top = R.rows[0];
      items.push('🔎 Todavía estoy recolectando datos. Necesito al menos ' + R.minN + ' operaciones de una misma estrategia para opinar' + (top && top.n ? ' (la que más lleva tiene ' + top.n + ').' : '.'));
      items.push('Déjalo correr: con varios activos marcados, en 1 o 2 días suele haber suficientes datos.');
    } else {
      const lvl = ['l0', 'falta confirmar'];
      items.push('🏆 <b>Primera del ranking (hasta el cierre):</b> empezar en el minuto ' + b.startMin + ', pedir ventaja de ' + Math.round(b.minEdge * 100) + '% o más y pagar hasta ' + Math.round(b.maxPrice * 100) + '¢. <span class="lvl ' + lvl[0] + '">' + lvl[1] + '</span>');
      items.push('Acertó ' + b.w + ' de ' + b.n + ' (' + pc(b.wr) + '). Para no perder necesita ' + pc(b.need) + '. Resultado: ' + money(b.pnl) + ' por contrato en total, ' + money(b.avg) + ' por operación, rendimiento ' + pc(b.roi) + '.');
      if (b.pnl <= 0) items.push('⚠️ Ninguna estrategia con datos suficientes está ganando. Mi recomendación: <b>no pasar a dinero real</b> todavía.');
      else items.push('⚠️ Ser la primera de 27 puede ser suerte. Lo que cuenta es la confirmación de abajo.');
      const syms = Object.entries(b.sym).map(([s, v]) => ({ s, n: v[0], w: v[1], pnl: v[2] })).sort((x, y) => y.pnl - x.pnl);
      const bad = syms.filter((x) => x.n >= 10 && x.pnl < 0).map((x) => x.s);
      if (bad.length) items.push('🚫 Con esta estrategia pierden: <b>' + bad.join(', ') + '</b>. Te sugiero desmarcarlos.');
      $('labSyms').textContent = 'Por activo (mejor estrategia): ' + syms.map((x) => x.s + ' ' + x.w + '/' + x.n + ' ' + money(x.pnl)).join(' · ');
    }
    // Dos salidas, confirmación y calibración (datos nuevos desde nube-8)
    const L = R.L || {}, pct = L.tpPct || 10, pares = Core.LAB.filter((v) => L.sal && L.sal[v.id]).map((v) => ({ v, s: L.sal[v.id] }));
    if (!L.sal) items.push('ℹ️ Actualiza el Worker a nube-8 para comparar salidas y confirmar estrategias.');
    else {
      pares.sort((x, y) => Math.max(y.s.h[1], y.s.t[1]) - Math.max(x.s.h[1], x.s.t[1])).slice(0, 3).forEach((q) => items.push('⚖️ ' + vName(q.v) + ' (' + q.s.h[0] + ' ops): hasta el cierre <b>' + money(q.s.h[1]) + '</b> · vendiendo en +' + pct + '% <b>' + money(q.s.t[1]) + '</b>'));
      const c = L.conf;
      if (!c) items.push('🔎 Todavía no hay candidata: hace falta una con ' + Core.CONF_MIN + '+ operaciones y ganancia.');
      else items.push((c.ok ? '✅ <b>CONFIRMADA:</b> ' : '⏳ <b>Candidata en prueba:</b> ') + vName(Core.labVariant(c.v)) + ' · ' + Core.salidaTxt(c.x, pct) + '. Operaciones nuevas: ' + c.t[0] + (c.ok ? '' : ' de ' + Core.CONF_N) + ', resultado ' + money(c.t[1]) + '.');
      if (L.fallos && L.fallos.length) items.push('🗑️ Candidatas descartadas: ' + L.fallos.length + '. Cuantas más se prueban, más fácil es que una pase por suerte.');
      Core.calInforme(L.cal).forEach((r) => items.push('🎯 Cuando dice ' + pc(r.dice) + ', acierta ' + pc(r.acierta) + ' (' + r.n + ' casos)' + (r.n < 30 ? ' · pocos datos' : r.corrige ? ' · <b>exagera</b>' + (S.cfg.corrOn === false ? '' : ', el bot lo corrige') : ' · sin corrección')));
    }
    adv.innerHTML = '<ul>' + items.map((t) => '<li>' + t + '</li>').join('') + '</ul>';
    R.rows.slice(0, 10).forEach((r, i) => {
      const tr = document.createElement('tr'); tr.className = r === b ? 'best' : r.n < R.minN ? 'few' : '';
      [String(i + 1), vName(r), String(r.n), r.n ? pc(r.wr) + ' / ' + pc(r.need) : '—', r.n ? money(r.pnl) : '—'].forEach((t) => { const td = document.createElement('td'); td.textContent = t; tr.appendChild(td); });
      body.appendChild(tr);
    });
    $('labApply').disabled = !(L.conf && L.conf.ok);
  }
  $('labRef').onclick = labLoad;
  $('labApply').onclick = async () => {
    const cf = labRep && labRep.L && labRep.L.conf; if (!cf || !cf.ok) return;
    const b = Core.labVariant(cf.v), pct = labRep.L.tpPct || 10;
    if (!confirm('¿Usar esta estrategia en el bot?\nEmpezar en minuto ' + b.startMin + ', ventaja ≥' + Math.round(b.minEdge * 100) + '%, precio ≤' + Math.round(b.maxPrice * 100) + '¢.\nSalida: ' + Core.salidaTxt(cf.x, pct) + '.\nNo cambia tu cuenta (Simulado/Demo/Real).')) return;
    Object.assign(S.cfg, { startMin: b.startMin, minEdge: b.minEdge, maxPrice: b.maxPrice, tpOn: cf.x === 't' }); if (cf.x === 't') S.cfg.tpPct = pct; saveS(); loadForm();
    try { cloudState = await cloud('/control', { cfg: S.cfg }); log('🧪 Estrategia del laboratorio aplicada aquí y en la nube: ' + vName(b) + '.', 'ok'); }
    catch (e) { log('🧪 Estrategia aplicada en este celular. La nube no respondió: ' + e.message, 'warn'); }
  };
  $('labReset').onclick = async () => {
    if (!confirm('¿Borrar todos los resultados del laboratorio y empezar de cero?')) return;
    try { await cloud('/lab-reset', {}); log('🧪 Laboratorio reiniciado.', 'warn'); labLoad(); } catch (e) { log('No pude reiniciar: ' + e.message, 'bad'); }
  };
  // ---------- Bot en la nube ----------
  let cloudState = null, cloudErr = '';
  const cloudCfg = () => S.cloud || { url: '', token: '' };
  const cloudOn = () => !!(cloudState && cloudState.run);
  async function cloud(path, body) {
    const c = cloudCfg(); if (!c.url || !c.token) throw new Error('Falta la dirección o la clave de la nube en Ajustes');
    const r = await fetch(c.url.replace(/\/$/, '') + path, { method: body ? 'POST' : 'GET', headers: { 'x-token': c.token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || ('Error ' + r.status)); return j;
  }
  async function cloudPoll() {
    if (!cloudCfg().url || !cloudCfg().token) { cloudState = null; paintCloud(); return; }
    try { cloudState = await cloud('/estado'); cloudErr = ''; } catch (e) { cloudErr = e.message; }
    paintCloud(); if (!$('p3').hidden) paintHist();
  }
  function paintCloud() {
    const box = $('cloudBox'); const conf = !!(cloudCfg().url && cloudCfg().token); box.hidden = !conf; if (!conf) return;
    const c = cloudState, st = $('cloudSt');
    if (cloudErr && !c) { st.className = 'bad'; st.textContent = '☁️ Nube: sin conexión · ' + cloudErr; return; }
    if (!c) { st.textContent = '☁️ Nube: cargando…'; return; }
    const ago = c.lastRun ? Math.round((Date.now() - c.lastRun) / 1000) : null;
    const stale = ago == null || ago > 150;
    st.className = c.run ? (stale ? 'bad' : 'ok') : 'warn';
    st.textContent = '☁️ Nube: ' + (c.run ? 'TRABAJANDO' : 'APAGADO') + ' · ' + c.mode.toUpperCase() + (ago != null ? ' · revisó hace ' + (ago < 120 ? ago + ' s' : Math.round(ago / 60) + ' min') : ' · aún no revisa') + (c.run && stale ? ' · revisa el Cron Trigger' : '');
    $('cloudNums').textContent = 'Saldo ' + (c.balance != null ? money(c.balance) : '—') + ' · Ganado +' + money(c.today.won) + ' · Perdido -' + money(c.today.lost) + ' · Neto ' + money(c.today.pnl) + ' · Abiertas ' + c.positions.filter((p) => p.mode === c.mode).length;
    const g = c.goal, cy = (c.cycles || [])[0];
    $('cloudGoal').hidden = !g;
    if (g) {
      const meta = c.cfg && c.cfg.goalHour || 9, min = c.cfg && c.cfg.goalMinHour || 7, pct = Math.max(0, Math.min(1, (g.lastHour || 0) / meta));
      $('cloudGoalTxt').textContent = 'Última hora ' + money(g.lastHour || 0) + ' · meta $' + meta + ' (mín. $' + min + ')' + (g.perHour != null ? ' · promedio ' + money(g.perHour) + '/h' : '') + (c.cfg && c.cfg.goalOn ? ' · modo meta ON' : '') + (c.acctStart ? ' · freno si baja de ' + money(c.acctStart * (1 - (c.cfg.accountStopPct || 0) / 100)) : '');
      const bar = $('cloudGoalBar'); bar.style.width = Math.round(pct * 100) + '%'; bar.style.background = (g.lastHour || 0) >= meta ? 'var(--ok)' : (g.lastHour || 0) >= min ? 'var(--warn)' : 'var(--bad)';
      $('cloudCycle').textContent = cy ? 'Último ciclo: neto ' + money(cy.net) + ' (' + cy.won + 'G/' + cy.lost + 'P) · aciertos hoy ' + (cy.wrDay == null ? '—' : Math.round(cy.wrDay * 100) + '%') + ' · saldo ' + money(cy.balance) : 'Resumen de ciclo: aparece al terminar la próxima ventana de 15 min.';
    }
    $('cloudLog').textContent = (c.log || []).slice(0, 6).map((l) => new Date(l.t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) + '  ' + l.m).join('\n') + (c.lastErr ? '\n⚠️ ' + c.lastErr : '');
    $('cloudRun').textContent = c.run ? 'Apagar nube' : 'Encender nube'; $('cloudRun').className = c.run ? 'stop' : 'go';
    if ($('cloudMode') !== document.activeElement) $('cloudMode').value = c.mode;
  }
  $('cloudRun').onclick = async () => {
    try {
      if (!cloudOn()) {
        const m = $('cloudMode').value;
        if (running && m === S.mode) stopBot('Pausé el bot del celular para que la nube opere sola en esta cuenta.');
        if (m === 'real' && !confirm('El bot de la NUBE va a operar con DINERO REAL las 24 horas, aunque el celular esté apagado. ¿Seguro?')) return;
        cloudState = await cloud('/control', { run: true, mode: m, assets: S.assets, cfg: S.cfg });
        log('☁️ Nube encendida (' + m.toUpperCase() + ') con tus ajustes y activos de este celular.', 'ok');
      } else { cloudState = await cloud('/control', { run: false }); log('☁️ Nube apagada.', 'warn'); }
    } catch (e) { log('☁️ ' + e.message, 'bad'); }
    paintCloud();
  };
  $('cloudSync').onclick = async () => { try { cloudState = await cloud('/control', { assets: S.assets, cfg: S.cfg }); log('☁️ Ajustes y activos enviados a la nube.', 'ok'); } catch (e) { log('☁️ ' + e.message, 'bad'); } paintCloud(); };
  $('cloudNow').onclick = async () => { $('cloudNow').disabled = true; try { cloudState = await cloud('/ahora', {}); } catch (e) { log('☁️ ' + e.message, 'bad'); } $('cloudNow').disabled = false; paintCloud(); };
  $('cloudTest').onclick = async () => {
    S.cloud = { url: $('cloudUrl').value.trim(), token: $('cloudTok').value.trim() }; saveS(); const st = $('cloudTestSt'); st.className = 'note'; st.textContent = 'Probando…';
    try {
      const s = await cloud('/estado'); cloudState = s;
      st.className = 'note ok'; st.textContent = '✅ Conectado a la nube (' + s.version + '). Llaves: Demo ' + (s.hasKeys.demo ? '✅' : '—') + ' · Real ' + (s.hasKeys.real ? '✅' : '—') + ' · Dinero real ' + (s.allowReal ? 'permitido' : 'bloqueado');
    } catch (e) { st.className = 'note bad'; st.textContent = '❌ ' + e.message + (/fetch/i.test(e.message) ? ' · Revisa la dirección del Worker.' : ''); }
    paintCloud();
  };
  // ---------- Historial ----------
  const hh = (t) => { const d = new Date(t); return d.toLocaleDateString(undefined, { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); };
  function histRows() {
    const per = $('h_per').value, md = $('h_mode').value, now = new Date(), src = $('h_src').value === 'nube' && cloudState ? cloudState.history : (D.history || []);
    const from = per === 'hoy' ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() : per === '7d' ? Date.now() - 7 * 86400e3 : 0;
    return src.filter((r) => r.end >= from && (md === 'todas' || r.mode === md));
  }
  function paintHist() {
    const rows = histRows(), md = $('h_mode').value;
    const open = ($('h_src').value === 'nube' && cloudState ? cloudState.positions : D.positions).filter((p) => !p.done && (md === 'todas' || p.mode === md));
    const w = rows.filter((r) => r.pnl >= 0), l = rows.filter((r) => r.pnl < 0);
    const sum = (xs, f) => xs.reduce((s, r) => s + f(r), 0);
    const inv = sum(rows, (r) => r.inv), net = sum(rows, (r) => r.pnl);
    $('h_ops').textContent = rows.length; $('h_rate').textContent = rows.length ? Math.round(w.length / rows.length * 100) + '%' : '—';
    $('h_inv').textContent = money(inv); $('h_won').textContent = '+' + money(sum(w, (r) => r.pnl)); $('h_lost').textContent = '-' + money(-sum(l, (r) => r.pnl));
    $('h_net').textContent = money(net); $('h_net').className = net < 0 ? 'bad' : 'ok';
    $('h_roi').textContent = inv > 0 ? (net / inv * 100).toFixed(1) + '%' : '—';
    const tb = $('h_body'); tb.textContent = '';
    const tr = (cells, cls) => { const r = document.createElement('tr'); if (cls) r.className = cls; cells.forEach((c) => { const td = document.createElement('td'); td.textContent = c; r.appendChild(td); }); tb.appendChild(r); };
    open.forEach((p) => tr([hh(p.at || Date.now()), p.sym + ' ' + p.side.toUpperCase() + ' ×' + p.n + ' @' + p.price.toFixed(2), money(p.n * p.price), 'ABIERTA'], 'r-open'));
    rows.forEach((r) => tr([hh(r.at), r.sym + ' ' + r.side.toUpperCase() + ' ×' + r.n + ' @' + r.price.toFixed(2) + (r.why === 'STOP-LOSS' ? ' · stop' : '') + (md === 'todas' ? ' · ' + r.mode : ''), money(r.inv), (r.pnl >= 0 ? '+' : '') + money(r.pnl)], r.pnl >= 0 ? 'r-win' : 'r-loss'));
    $('h_empty').hidden = rows.length + open.length > 0;
  }
  $('t3').onclick = () => show(2); $('h_per').onchange = paintHist; $('h_mode').onchange = paintHist; $('h_src').onchange = () => { if ($('h_src').value === 'nube') { if (cloudState) $('h_mode').value = cloudState.mode; cloudPoll(); } paintHist(); };
  $('h_csv').onclick = () => {
    const rows = histRows(); const head = 'inicio,fin,cuenta,activo,lado,contratos,precio,invertido,resultado,ganancia_perdida';
    const csv = [head].concat(rows.map((r) => [new Date(r.at).toISOString(), new Date(r.end).toISOString(), r.mode, r.sym, r.side, r.n, r.price, r.inv, r.why, r.pnl].join(','))).join('\n');
    const u = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const lk = document.createElement('a'); lk.href = u; lk.download = 'historial-kalshi-bot.csv'; lk.click(); setTimeout(() => URL.revokeObjectURL(u), 2000);
  };
  $('h_clear').onclick = () => { if (!confirm('¿Borrar todo el historial de operaciones? No se puede deshacer.')) return; D.history = []; save(); paintHist(); };
  $('t1').onclick = () => show(0); $('t2').onclick = () => show(1); $('t4').onclick = () => { show(3); chatPaint(); };
  // ---------- Chat con el asistente (IA de Cloudflare, en tu Worker) ----------
  let chatHist = store.get('kbot.chat', []), chatBusy = false;
  const SUG = ['¿Por qué no ha comprado?', 'Explícame la última operación', '¿Qué estrategia va ganando en el laboratorio?', 'Propuesta: subir el precio máximo a 0.75. ¿Qué opinas?'];
  // La IA escribe con asteriscos (Markdown): lo paso a viñetas simples para que se lea limpio
  const limpio = (t) => String(t).replace(/\*\*(.+?)\*\*/g, '$1').replace(/ \*\s{2,}/g, '\n   • ').replace(/^\s*[*-]\s+/gm, '• ').replace(/^#+\s*/gm, '');
  function chatPaint(waiting) {
    const el = $('chatLog'); el.textContent = '';
    if (!chatHist.length) { const d = document.createElement('div'); d.className = 'msg a'; d.textContent = 'Hola 👋 Pregúntame lo que quieras sobre el bot: por qué hizo o no hizo una operación, cómo van los resultados o qué opino de un cambio que quieras probar.'; el.appendChild(d); }
    chatHist.forEach((m) => { const d = document.createElement('div'); d.className = 'msg ' + (m.role === 'user' ? 'u' : m.err ? 'e' : 'a'); d.textContent = m.role === 'user' ? m.content : limpio(m.content); el.appendChild(d); });
    if (waiting) { const d = document.createElement('div'); d.className = 'msg a wait'; d.textContent = 'Pensando…'; el.appendChild(d); }
    el.scrollTop = el.scrollHeight;
    const sg = $('chatSug'); sg.textContent = '';
    SUG.forEach((t) => { const c = document.createElement('button'); c.type = 'button'; c.className = 'chip sug'; c.textContent = t; c.onclick = () => chatSend(t); sg.appendChild(c); });
  }
  async function chatSend(q) {
    q = String(q || '').trim(); if (!q || chatBusy) return;
    if (!cloudCfg().url || !cloudCfg().token) { chatHist.push({ role: 'assistant', content: 'Para usar el chat conecta el bot de la nube en Ajustes (dirección y clave).', err: true }); chatPaint(); return; }
    chatBusy = true; $('chatSend').disabled = true; $('chatIn').value = '';
    const hist = chatHist.filter((m) => !m.err).slice(-6).map((m) => ({ role: m.role, content: m.content }));
    chatHist.push({ role: 'user', content: q }); chatPaint(true);
    try {
      const local = { mode: S.mode, running, positions: D.positions.filter((p) => !p.done), history: (D.history || []).slice(0, 15) };
      const r = await cloud('/chat', { q, hist, local });
      chatHist.push({ role: 'assistant', content: r.answer || '(sin respuesta)' });
    } catch (e) { chatHist.push({ role: 'assistant', content: '⚠️ ' + e.message, err: true }); }
    if (chatHist.length > 40) chatHist = chatHist.slice(-40);
    store.set('kbot.chat', chatHist); chatBusy = false; $('chatSend').disabled = false; chatPaint();
  }
  $('chatForm').onsubmit = (ev) => { ev.preventDefault(); chatSend($('chatIn').value); };
  $('chatIn').onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); chatSend($('chatIn').value); } };
  $('chatClear').onclick = () => { if (!confirm('¿Borrar la conversación?')) return; chatHist = []; store.set('kbot.chat', chatHist); chatPaint(); };
  $('start').onclick = async () => {
    if (running) { stopBot('Bot en pausa (solo observa).'); return; }
    if (S.mode !== 'sim' && !hasKey(envOf())) { log('Falta la llave ' + envOf().toUpperCase() + ' en Ajustes → Conectar con Kalshi.', 'bad'); show(1); return; }
    if (!Object.keys(S.assets).some((k) => S.assets[k])) { log('Marca al menos un activo (casilla).', 'warn'); return; }
    if (cloudOn() && cloudState.mode === S.mode) { log('El bot de la nube ya está TRABAJANDO en ' + S.mode.toUpperCase() + '. Apágalo primero (Panel → ☁️ Nube) o usa otra cuenta aquí, para no operar dos veces en la misma.', 'bad'); return; }
    running = true; S.autoRun = S.mode !== 'real'; saveS(); $('start').textContent = 'Pausar bot'; beep(660, 100); try { if (S.vib && navigator.vibrate) navigator.vibrate(60); } catch (e) {} paintLive(); log(tag() + 'Bot iniciado. Mantén la app abierta con la pantalla encendida.', 'ok');
    try { if (navigator.wakeLock) wake = await navigator.wakeLock.request('screen'); } catch (e) { log('No pude mantener la pantalla encendida: actívalo tú en Android.', 'warn'); }
  };
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
    if (running && hiddenAt && Date.now() - hiddenAt > 15000) { const s = Math.round((Date.now() - hiddenAt) / 1000); bgNote = ' · estuvo fuera de pantalla ' + s + ' s'; log('La app estuvo en segundo plano ' + s + ' s: el bot no revisó en ese tiempo.', 'warn'); alertUser('loss'); setTimeout(() => { bgNote = ''; }, 60000); }
    hiddenAt = 0;
    if (running && document.visibilityState === 'visible' && navigator.wakeLock) { try { wake = await navigator.wakeLock.request('screen'); } catch (e) {} tick(); } });
  $('kill').onclick = () => stopBot('PARADO. No se enviarán más órdenes.');

  loadForm(); chips(); paintMode(); rollDay(); show(0);
  if (S.autoRun && S.mode !== 'real') { log('El bot estaba encendido: lo reactivo solo.', 'ok'); setTimeout(() => { if (!running) $('start').onclick(); }, 1500); }
  else log('Listo. Cuenta ' + S.mode + '. Solo opera tras pulsar Iniciar.');
  tick(); setInterval(tick, 6000); setInterval(paintLive, 1000);
  cloudPoll(); setInterval(() => { if (document.visibilityState === 'visible') cloudPoll(); }, 20000);
})();
