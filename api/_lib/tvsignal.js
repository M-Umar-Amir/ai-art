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

async function open(mk, s, { fetchChart = versions.memoChart(require('./market').fetchChart), nowMs = Date.now() } = {}) {
  const side = SIDES[s], m = own.ALL[mk];
  if (!side || !m || !markets().includes(mk)) return { error: 'unknown market or side' };
  const id = `${BOT}-${mk}-H1-${nowMs}-tv`, at = new Date(nowMs).toISOString();
  const e = { id, at, sym: m.symbol, market: m.name, side, tf: 'H1', tv: true };
  const log = async (x) => { await db().lpush(versions.X.log(BOT), { ...e, ...x }); await db().ltrim(versions.X.log(BOT), 0, 199); };
  const out = await versions.withLock(async () => {
    const no = async (why) => { await log({ act: 'blocked', why: `your TradingView alert: ${why}` }); return { error: why, market: m.name, side }; };
    const positions = Object.values((await db().hgetall(versions.X.pos(BOT))) || {}).map(parse);
    if (positions.some((p) => p.tv && p.x && p.x.mk === mk && p.direction === side)) return no('a trade from your alerts is already open on this market and side');
    let hourly, price, spread = null, src = 'XM';
    try {
      const h = await fetchChart(m.yahoo, '60m', '3mo');
      hourly = h.candles.filter((q) => q.t + HOUR <= nowMs && q.h >= q.l).map((q) => [q.t, q.o, q.h, q.l, q.c]);
      const q = await versions.xmQuote({ x: { mk, yahoo: m.yahoo, off: 0 } }, fetchChart, nowMs);
      if (q) { price = q.bid; spread = q.spread; } else { price = (await fetchChart(m.yahoo, '60m', '1d')).price; src = 'Yahoo'; }
    } catch (err) { return no(`no prices right now (${err.message})`); }
    if (!(price > 0)) return no('no price right now');
    const cand = own.latestCandle(hourly, 60, nowMs, 0);
    if (!cand || cand.none) return no('not enough candles to set a stop');
    const atr = chartread.atr(cand.window);
    if (!(atr > 0)) return no('the candles have no range');
    const { stop, how } = stopOf(cand.window, side, price, atr);
    await registry.ready([m.symbol]);
    let sym = m.symbol;
    try { const r = await registry.ensure(m.symbol, { ref: price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
    const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
    if (spread == null) { const LS = await xmspread.load([sym], { nowMs }); spread = LS[sym] != null ? LS[sym] : m.spread != null ? m.spread : (m.bp || 0) / 1e4 * price; }
    spread = round(spread, dg);
    const bal = await db().get(versions.X.bal(BOT)), snap = (await db().get(versions.X.snap)) || {};
    const size = experiment.sizeCore({ balance: bal == null ? versions.V[BOT].start : Number(bal), positions }, snap.marks || {}, { sym, label: m.name, direction: side, en: price, sl: stop, tp: null,
      spread, sellSpreadInRisk: false, rules: versions.rulesFor(RISK, MAX_RISK) }, new Date(nowMs));
    if (!size.ok) return no(size.why);
    const F = versions.fibSwing(cand.window, side === 'BUY' ? 1 : -1, atr, price), ex = versions.V[BOT].exit, pl = versions.planOf(ex, F);
    const p = { id, symbol: sym, market: m.name, direction: side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
      target: versions.EXIT_NAMES[ex], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: at, tf: 'H1', spread, tv: true,
      x: { mk, yahoo: m.yahoo, tf: 60, off: 0, candle: at, exit: ex, runner: pl.runner, be: pl.be, ...(pl.step ? { step: true } : {}), sl0: round(stop, dg), atr: Number(atr.toPrecision(8)),
        takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nowMs + own.HOLD * HOUR, fib: F.map((v) => round(v, dg)) },
      why: `your TradingView alert (${s}); stop ${how}; ${src} price` };
    await db().hset(versions.X.pos(BOT), { [id]: p });
    await log({ act: 'took', risk_usd: p.risk_amount, stop: p.sl, entry: p.entry, why: p.why });
    return { ok: true, position: p };
  });
  if (out.error && !out.market) await log({ act: 'blocked', why: `your TradingView alert: ${out.error}` });   // the bots' check held the lock too long
  return out;
}

// the webhook: answers at once (TradingView waits about 3 seconds), the trade is opened right after
function handler(deps) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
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
module.exports = { BOT, RISK, markets, sign, valid, links, stopOf, open, handler };
