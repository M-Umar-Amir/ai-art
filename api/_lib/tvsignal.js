// TradingView signals for Chart reader A+ V2 (user, 27 Dec 2026: "trading view alert sirf website bot pakrega a+ v2 aur uss ke
// mutabiq trades lega"). The user draws their own analysis on TradingView and sets an alert with trigger "Only once". The alert's
// text does not matter: market and side are in the webhook link itself, one link per market and side:
//   POST https://www.epical.art/api/tv-signal?m=BTC&s=buy&k=<signature>
// k signs that one market and side (HMAC of TV_HOOK_KEY), so a leaked link can only repeat its own signal.
//
// What happens: A+ V2 opens a paper trade at XM's price now, 0.5% risk (the smallest lot may risk up to 1%), stop behind the last
// 1-hour swing (0.8 to 4 average candles away, else 1.5), and then manages it as its own trades: Wilder's exit, break-even at
// +1R, step lock, 10 pm close. Marked tv: true: it never goes to MT5 (sbmirror.js), and the losing-streak brake and the
// bot's own setups ignore it. One trade per market and side; the same link again within 10 minutes is dropped.
//
// The user's own lines (27 Dec, from their BTC chart: "sell risk high", "key1 - pre-confirmation", "key2 - sell scalp quick",
// "key3 - buy now"): each line is saved in Redis (hash tv:plans, POST op=tv-plan) with its own link, ?p=<id>&k=<signature>:
//   { id, name, mk, kind: sell | buy | note, line, stop, target, basis, risk, flip, when, until }
// line, stop and target are prices on the user's chart; basis is added to put them on XM's price (their chart is a perpetual
// future). A line works once and until its end date. note = phone alert only. flip = first check the open trades, then close the
// opposite trades from the user's alerts on this market. These trades keep a fixed stop and target (no Wilder's exit, no
// break-even); the 10 pm close and the 48-hour limit still apply.
const crypto = require('crypto');
const { db } = require('./store');
const versions = require('./versions');
const own = require('./ownsignals');
const chartread = require('./chartread');
const experiment = require('./experiment');
const registry = require('./registry');
const xmspread = require('./xmspread');
const { INSTRUMENTS } = require('./instruments');

const BOT = 'apv2', RISK = 0.5, MAX_RISK = 1, HOUR = 3600000, AGAIN_S = 600;
const FEED = { BTC: 'BTC-USD', ETH: 'ETH-USD' };   // Coinbase candles for lines the site watches itself
const PLANS = 'tv:plans', MAX_STOP = 0.05;
const round = (x, n) => Number(Number(x).toFixed(n));
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const SIDES = { buy: 'BUY', sell: 'SELL' };
// the markets A+ V2 trades (no currencies)
const markets = () => Object.keys(own.V2).filter((mk) => own.ALL[mk] && !own.skip41(own.ALL[mk].group));

const sign = (mk, s, secret) => crypto.createHmac('sha256', String(secret)).update(`tv-signal|${mk}|${s}`).digest('hex').slice(0, 32);
function valid(mk, s, k, secret) {
  if (!secret || !k || !SIDES[s]) return false;
  const a = Buffer.from(String(k)), b = Buffer.from(sign(mk, s, secret));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function links(secret, base = 'https://www.epical.art') {
  if (!secret) return { error: 'the TradingView key is not set on the server' };
  const u = (mk, s) => `${base}/api/tv-signal?m=${mk}&s=${s}&k=${sign(mk, s, secret)}`;
  return { markets: markets().map((mk) => ({ mk, name: own.ALL[mk].name, buy: u(mk, 'buy'), sell: u(mk, 'sell') })), risk: RISK, max_risk: MAX_RISK };
}

// the stop: behind the last closed swing on the 1-hour chart, a quarter candle further
function stopOf(window, side, price, atr) {
  const s = side === 'BUY' ? 1 : -1, type = s > 0 ? 'L' : 'H', zz = chartread.zigzag(window, 1.5 * atr);
  const all = [...zz.pivots, ...(zz.open && zz.open.type === type ? [zz.open] : [])].filter((p) => p.type === type);
  for (const p of all.reverse()) {
    const stop = p.p - s * 0.25 * atr, d = s * (price - stop);
    if (d < 0.8 * atr) continue;                 // too close (or already broken): the swing before it
    if (d > 4 * atr) break;
    return { stop, how: 'behind the last 1-hour swing' };
  }
  return { stop: price - s * 1.5 * atr, how: '1.5 average candles away (no usable swing near)' };
}

// ---- the user's lines ----
const loadPlans = async () => Object.values((await db().hgetall(PLANS)) || {}).map(parse);
const planSign = (id, secret) => sign('plan', id, secret);
function cleanPlan(b, nowMs = Date.now()) {
  const id = String(b.id || ''), kind = String(b.kind || ''), mk = String(b.mk || '').toUpperCase(), num = (v) => (v == null || v === '' ? null : Number(v));
  if (!/^[a-z0-9-]{4,40}$/.test(id)) return { error: 'id: small letters, digits and dashes' };
  if (!['buy', 'sell', 'note'].includes(kind)) return { error: 'kind must be buy, sell or note' };
  if (!markets().includes(mk)) return { error: 'A+ V2 does not trade this market' };
  const line = num(b.line), stop = num(b.stop), target = num(b.target), basis = num(b.basis) || 0, until = Date.parse(b.until);
  if (!(line > 0)) return { error: 'line price missing' };
  if (!(until > nowMs && until < nowMs + 31 * 86400000)) return { error: 'until must be within the next 31 days' };
  const p = { id, name: String(b.name || id).replace(/[<>]/g, '').slice(0, 60), mk, kind, line, basis, when: b.when === 'close' ? 'close' : 'touch', until: new Date(until).toISOString(), saved_at: new Date(nowMs).toISOString() };
  // watch (27 Dec, user cannot set TradingView alerts now): the site looks at the price itself every minute (api/tv-watch.mjs)
  if (b.watch === true) {
    if (!FEED[mk]) return { error: 'the site can only watch Bitcoin and Ethereum by itself' };
    if (!['up', 'down'].includes(b.dir)) return { error: 'dir must be up or down (which way the price crosses the line)' };
    Object.assign(p, { watch: true, dir: b.dir, watch_from: nowMs });
  }
  if (kind === 'note') return p;
  const s = kind === 'buy' ? 1 : -1, risk = num(b.risk);
  if (!(s * (line - stop) > 0) || !(s * (target - line) > 0)) return { error: 'the stop and the target must be on opposite sides of the line' };
  if (Math.abs(line - stop) > MAX_STOP * line || Math.abs(basis) > 0.01 * line) return { error: 'the stop or the price gap is too far from the line' };
  if (!(risk > 0 && risk <= MAX_RISK)) return { error: `risk must be up to ${MAX_RISK}%` };
  return { ...p, stop, target, risk, flip: b.flip === true, ...(b.nostop === true ? { nostop: true } : {}) };   // nostop (27 Dec, user): the stop price only sets the lot size
}
async function savePlans(list) {
  if (!Array.isArray(list) || !list.length || list.length > 12) return { error: 'send 1 to 12 lines' };
  const out = list.map((b) => cleanPlan(b || {})), bad = out.find((p) => p.error);
  if (bad) return bad;
  await db().hset(PLANS, Object.fromEntries(out.map((p) => [p.id, p])));
  await Promise.all(out.map((p) => db().del(`tv:plan:${p.id}`)));     // a saved line can be used (again)
  return { ok: true, saved: out.map((p) => p.id) };
}
async function planLinks(secret, nowMs = Date.now(), base = 'https://www.epical.art') {
  const list = (await loadPlans()).filter((p) => Date.parse(p.until) > nowMs - 3 * 86400000);
  return list.sort((a, b) => b.line - a.line).map((p) => ({ ...p, state: p.used ? 'used' : Date.parse(p.until) <= nowMs ? 'ended' : 'waiting', link: `${base}/api/tv-signal?p=${p.id}&k=${planSign(p.id, secret)}` }));
}
// before a flip: the bots' check books stops and targets that were already hit, then what is still open the other way is closed
async function flip(plan, { fetchChart, nowMs = Date.now(), check = (o) => versions.run(o), waitMs = 5000 } = {}) {
  const other = plan.kind === 'buy' ? 'SELL' : 'BUY';
  const list = async () => Object.values((await db().hgetall(versions.X.pos(BOT))) || {}).map(parse).filter((p) => p.tv && p.x && p.x.mk === plan.mk && p.direction === other);
  if (!(await list()).length) return { closed: 0 };
  for (let i = 0; i < 6; i++) {
    const r = await check({ fetchChart, nowMs: undefined }).catch((e) => ({ error: e.message }));
    if (!(r && r.skipped)) break;
    await new Promise((ok) => setTimeout(ok, waitMs));
  }
  let closed = 0;
  for (const p of await list()) { const r = await versions.closeManual(BOT, { id: p.id }, { fetchChart, nowMs }); if (r.error || (r.failed && r.failed.length)) return { error: `the open ${other.toLowerCase()} could not be closed first` }; closed++; }
  return { closed };
}

async function open(mk, s, { plan = null, fetchChart = versions.memoChart(require('./market').fetchChart), nowMs = Date.now() } = {}) {
  const side = SIDES[s], m = own.ALL[mk];
  if (!side || !m || !markets().includes(mk)) return { error: 'unknown market or side' };
  const id = `${BOT}-${mk}-H1-${nowMs}-tv`, at = new Date(nowMs).toISOString();
  const e = { id, at, sym: m.symbol, market: m.name, side, tf: 'H1', tv: true };
  const log = async (x) => { await db().lpush(versions.X.log(BOT), { ...e, ...x }); await db().ltrim(versions.X.log(BOT), 0, 199); };
  const out = await versions.withLock(async () => {
    const no = async (why) => { await log({ act: 'blocked', why: `your TradingView alert: ${why}` }); return { error: why, market: m.name, side }; };
    const positions = Object.values((await db().hgetall(versions.X.pos(BOT))) || {}).map(parse);
    if (positions.some((p) => p.tv && p.x && p.x.mk === mk && p.direction === side && (p.plan || null) === (plan ? plan.id : null))) return no('a trade from your alerts is already open on this market and side');
    let hourly, price, spread = null, src = 'XM', gap = 0;
    try {
      const h = await fetchChart(m.yahoo, '60m', '3mo');
      hourly = h.candles.filter((q) => q.t + HOUR <= nowMs && q.h >= q.l).map((q) => [q.t, q.o, q.h, q.l, q.c]);
      const q = await versions.xmQuote({ x: { mk, yahoo: m.yahoo, off: 0 } }, fetchChart, nowMs);
      if (q) { price = q.bid; spread = q.spread; gap = q.gap; } else { price = (await fetchChart(m.yahoo, '60m', '1d')).price; src = 'Yahoo'; }
    } catch (err) { return no(`no prices right now (${err.message})`); }
    if (!(price > 0)) return no('no price right now');
    const cand = own.latestCandle(hourly, 60, nowMs, 0);
    if (!cand || cand.none) return no('not enough candles to set a stop');
    const atr = chartread.atr(cand.window);
    if (!(atr > 0)) return no('the candles have no range');
    const sg = side === 'BUY' ? 1 : -1;
    // a line's stop and target: chart price + basis = XM's price; minus the XM gap = the bots' price scale
    const lv = plan ? { stop: plan.stop + plan.basis - gap, target: plan.target + plan.basis - gap } : null;
    if (lv && !(sg * (price - lv.stop) > 0)) return no('the price is already past your stop');
    if (lv && !(sg * (lv.target - price) >= 0.5 * sg * (price - lv.stop))) return no('the price has moved too far: the target is closer than half the stop distance');
    const { stop, how } = lv ? { stop: lv.stop, how: plan.nostop ? `none (you asked; lot size from ${plan.stop}), target ${plan.target}` : `at your ${plan.stop}, target ${plan.target}` } : stopOf(cand.window, side, price, atr);
    await registry.ready([m.symbol]);
    let sym = m.symbol;
    try { const r = await registry.ensure(m.symbol, { ref: price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
    const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
    if (spread == null) { const LS = await xmspread.load([sym], { nowMs }); spread = LS[sym] != null ? LS[sym] : m.spread != null ? m.spread : (m.bp || 0) / 1e4 * price; }
    spread = round(spread, dg);
    const bal = await db().get(versions.X.bal(BOT)), snap = (await db().get(versions.X.snap)) || {};
    const size = experiment.sizeCore({ balance: bal == null ? versions.V[BOT].start : Number(bal), positions }, snap.marks || {}, { sym, label: m.name, direction: side, en: price, sl: stop, tp: null,
      spread, sellSpreadInRisk: !!plan,   // 27 Dec: a line's sell counts the spread it pays at the close (a buy's fill always has it)
      rules: plan ? versions.rulesFor(plan.risk, Math.min(MAX_RISK, 2 * plan.risk)) : versions.rulesFor(RISK, MAX_RISK) }, new Date(nowMs));
    if (!size.ok) return no(size.why);
    const F = versions.fibSwing(cand.window, side === 'BUY' ? 1 : -1, atr, price), ex = plan ? 'plan' : versions.V[BOT].exit, pl = plan ? { runner: 'none', be: null, takes: [] } : versions.planOf(ex, F);
    const p = { id, symbol: sym, market: m.name, direction: side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: plan && plan.nostop ? null : round(stop, dg), tp: null,
      target: plan ? `your target ${plan.target}, ${plan.nostop ? 'no stop' : `your stop ${plan.stop}`} (on your chart)` : versions.EXIT_NAMES[ex], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: at, tf: 'H1', spread, tv: true, ...(plan ? { plan: plan.id } : {}),
      x: { mk, yahoo: m.yahoo, tf: 60, off: 0, candle: at, exit: ex, runner: pl.runner, be: pl.be, ...(pl.step ? { step: true } : {}), sl0: round(stop, dg), ...(plan && plan.nostop ? { slMan: { none: true, px: null, at: nowMs, from: null } } : {}), atr: Number(atr.toPrecision(8)),
        takes: lv ? [{ px: round(lv.target, dg), share: 1, label: 'your target' }] : pl.takes.map(([l, share]) => ({ px: round(l, dg), share: round(share, 4) })), deadline: nowMs + own.HOLD * HOUR, fib: F.map((v) => round(v, dg)) },
      why: `your TradingView alert (${plan ? `"${plan.name}"` : s}); stop ${how}; ${src} price` };
    await db().hset(versions.X.pos(BOT), { [id]: p });
    await log({ act: 'took', risk_usd: p.risk_amount, stop: p.sl, entry: p.entry, why: p.why });
    return { ok: true, position: p };
  });
  if (out.error && !out.market) await log({ act: 'blocked', why: `your TradingView alert: ${out.error}` });   // the bots' check held the lock too long
  return out;
}

// one line's alert: it works once and until its end date; a temporary problem (no prices, bots busy) leaves the line usable
async function planHit(deps, req, res) {
  const id = String(req.query.p).slice(0, 40);
  const no = (code, why, outcome) => { deps.metric('trade.tvsignal', 1, { outcome }); return res.status(code).json(code === 200 ? { ok: true, ran: false, why } : { error: why }); };
  const a = Buffer.from(String(req.query.k || '')), b = Buffer.from(deps.secret ? planSign(id, deps.secret) : '');
  if (!b.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return no(401, 'not authorised', 'denied');
  const plan = (await loadPlans()).find((p) => p.id === id);
  if (!plan) return no(200, 'this line was removed', 'gone');
  if (Date.parse(plan.until) <= Date.now()) return no(200, 'this line has ended', 'ended');
  if (!(await claim(deps, id))) return no(200, 'this line was already used', 'repeat');
  deps.later(fire(deps, plan));
  return res.status(200).json({ ok: true, ran: true });
}
const claim = (deps, id) => deps.db().set(`tv:plan:${id}`, 1, { nx: true, ex: 32 * 86400 });
async function fire(deps, plan) {
    const id = plan.id;
    let r;
    try {
      if (plan.kind === 'note') r = { note: true };
      else {
        const f = plan.flip ? await deps.flip(plan) : {};
        r = f.error ? { error: f.error } : await deps.open(plan.mk, plan.kind, { plan });
      }
    } catch (err) { console.error('[tv-signal]', err.message); r = { error: 'something went wrong on the server' }; }
    const again = r.error && /no prices right now|no price right now|checking the markets|could not be closed|went wrong/.test(r.error);
    try { if (again) await deps.db().del(`tv:plan:${id}`); else await deps.db().hset(PLANS, { [id]: { ...plan, used: { at: new Date().toISOString(), result: r.ok ? 'trade opened' : r.note ? 'phone alert sent' : r.error } } }); } catch (err) { console.error('[tv-signal] plan', err.message); }
    deps.metric('trade.tvsignal', 1, { outcome: r.ok ? 'opened' : r.note ? 'note' : 'refused' });
    try {
      if (r.ok) await deps.notify();
      else await deps.send(r.note ? { title: `${own.ALL[plan.mk].name} · ${plan.name}`, body: `The price reached your line at ${plan.line}. No trade: this line only warns you.`, url: '/trade' }
        : { title: `${own.ALL[plan.mk].name} · ${plan.name} · no trade`, body: `Your alert arrived, but A+ V2 did not open it: ${r.error}.`, url: '/trade' });
    } catch (err) { console.error('[tv-signal] phone', err.message); }
    return r;
}

// ---- lines the site watches itself, every minute ----
// 1-minute (touch) or 15-minute (close) Coinbase candles since the line was set, the last 10 minutes; candle price - basis = the user's chart
async function feedCandles(mk, step, nowMs) {
  const get = async (what) => {
    const res = await fetch(`https://api.exchange.coinbase.com/products/${FEED[mk]}/${what}`, { headers: { 'User-Agent': 'trade-desk' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`${what.split('?')[0]} HTTP ${res.status}`);
    return res.json();
  };
  // the 1-minute candles arrive 2-3 minutes late: the price right now is added as the newest point (the candles still catch short touches)
  const [list, now] = await Promise.all([get(`candles?granularity=${step}`), step === 60 ? get('ticker').catch(() => null) : null]);
  const bars = list.map(([t, l, h, o, c]) => ({ t: t * 1000, o, h, l, c })).filter((q) => q.t <= nowMs).sort((a, b) => a.t - b.t), px = Number(now && now.price);
  return px > 0 ? [...bars, { t: nowMs, o: px, h: px, l: px, c: px }] : bars;
}
function crossed(plan, bars, nowMs) {
  const s = plan.dir === 'up' ? 1 : -1, line = plan.line + plan.basis;
  if (plan.when === 'close') {           // a finished 15-minute candle closes past the line, the one before it did not
    const M = 15 * 60000, done = bars.filter((b) => b.t + M <= nowMs), i = done.length - 1;
    if (i < 1 || done[i].t + M <= plan.watch_from || nowMs - (done[i].t + M) > 10 * 60000 || done[i].t - done[i - 1].t !== M) return false;
    return s * (done[i].c - line) > 0 && s * (done[i - 1].c - line) <= 0;
  }
  return bars.some((b) => b.t >= plan.watch_from && nowMs - b.t <= 10 * 60000 && s * ((s > 0 ? b.h : b.l) - line) >= 0);
}
// the waiting lines; the one database read of a check (about 2 KB)
const waiting = async (nowMs) => (await loadPlans()).filter((p) => p.watch && !p.used && Date.parse(p.until) > nowMs && FEED[p.mk]);
// 27 Dec (user: "sirf jab alert qareeb ho toh check jaldi rakhlo ... bandwidth"): the job runs every 5 minutes. While the price is within
// NEAR of a waiting line it stays and looks again every 30 seconds until the next run, with the lines kept in memory: no database reads.
const NEAR = 0.002, EVERY = 30000, STAY = 280000;
async function watchNear(deps, { clock = Date.now, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) } = {}) {
  const t0 = clock(), hit = [];
  let list = await waiting(t0), looks = 0;
  while (list.length) {
    let r = null;
    try { r = await watch(deps, clock(), list); looks++; } catch (err) { console.error('[tv-watch]', err.message); }
    if (r) { hit.push(...r.hit); const done = new Set(r.hit.map((h) => h.id)); list = list.filter((p) => !done.has(p.id)); }
    if ((r && !list.some((p) => r.price[p.mk] && Math.abs(r.price[p.mk] - p.line - p.basis) <= NEAR * p.line)) || clock() - t0 + EVERY > STAY) break;
    await sleep(EVERY);
  }
  return { looks, waiting: list.length, hit };
}
async function watch(deps, nowMs = Date.now(), given = null) {
  const list = given || (await waiting(nowMs));
  if (!list.length) return { watching: 0, hit: [], price: {} };
  const memo = {}, get = (mk, step) => (memo[`${mk}${step}`] = memo[`${mk}${step}`] || deps.candles(mk, step, nowMs)), hit = [];
  for (const p of list) if (crossed(p, await get(p.mk, p.when === 'close' ? 900 : 60), nowMs)) hit.push(p);
  hit.sort((a, b) => (a.dir === 'up' ? a.line - b.line : b.line - a.line));       // in the order the price met them
  const out = [];
  for (const p of hit) if (await claim(deps, p.id)) { const r = await fire(deps, p); out.push({ id: p.id, result: r.ok ? 'opened' : r.note ? 'note' : r.error }); }
  const price = {};
  for (const mk of new Set(list.map((p) => p.mk))) { const b = await get(mk, 60); if (b.length) price[mk] = b[b.length - 1].c; }
  return { watching: list.length, hit: out, price };
}

// the webhook: answers at once (TradingView waits about 3 seconds), the trade is opened right after
function handler(deps) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    if (req.query && req.query.p) return planHit(deps, req, res);
    const q = req.query || {}, mk = String(q.m || '').toUpperCase().slice(0, 12), s = String(q.s || '').toLowerCase().slice(0, 5);
    if (!valid(mk, s, q.k, deps.secret) || !markets().includes(mk)) { deps.metric('trade.tvsignal', 1, { outcome: 'denied' }); return res.status(401).json({ error: 'not authorised' }); }
    if (!(await deps.db().set(`tv:sig:${mk}:${s}`, 1, { nx: true, ex: AGAIN_S }))) { deps.metric('trade.tvsignal', 1, { outcome: 'repeat' }); return res.status(200).json({ ok: true, ran: false, why: 'the same signal came less than 10 minutes ago' }); }
    deps.later((async () => {
      let r;
      try { r = await deps.open(mk, s); } catch (err) { console.error('[tv-signal]', err.message); r = { error: 'something went wrong on the server' }; }
      deps.metric('trade.tvsignal', 1, { outcome: r.ok ? 'opened' : 'refused' });
      try {
        if (r.ok) await deps.notify();
        else await deps.send({ title: `${own.ALL[mk].name} · ${s === 'buy' ? 'Buy' : 'Sell'} alert · no trade`, body: `Your TradingView alert arrived, but A+ V2 did not open it: ${r.error}.`, url: '/trade' });
      } catch (err) { console.error('[tv-signal] phone', err.message); }
    })());
    return res.status(200).json({ ok: true, ran: true });
  };
}
module.exports = { watch, watchNear, crossed, feedCandles, cleanPlan, savePlans, planLinks, planSign, flip, PLANS, BOT, RISK, markets, sign, valid, links, stopOf, open, handler };
