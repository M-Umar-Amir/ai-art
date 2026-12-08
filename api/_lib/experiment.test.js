// node --test api/_lib/experiment.test.js — the test bots of epical.art/trade/experiment
// (in-memory Redis, stand-in Tradepedia record; the real risk checks, sizing and exit rules).
const test = require('node:test');
const assert = require('node:assert/strict');

// ---- an in-memory Redis with the calls the experiment uses; every write is recorded ----
const mem = new Map();
const writes = [];
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const w = (k) => writes.push(k);
const zget = (k) => mem.get(k) || [];
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  mget: async (...ks) => ks.flat().map((k) => clone(mem.get(k)) ?? null),
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; w(k); mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) { w(k); n += mem.delete(k) ? 1 : 0; } return n; },
  incrbyfloat: async (k, by) => { w(k); const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hset: async (k, obj) => { w(k); const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hdel: async (k, f) => { w(k); const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, ...vs) => { w(k); const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  ltrim: async (k, a, b) => { w(k); mem.set(k, (mem.get(k) || []).slice(a, b + 1)); return 'OK'; },
  zadd: async (k, ...ms) => { w(k); const z = zget(k).filter((x) => !ms.some((m) => m.member === x.member)); z.push(...ms); mem.set(k, z); return ms.length; },
  zrange: async (k, min, max, o = {}) => {
    const z = [...zget(k)].sort((a, b) => a.score - b.score);
    if (!o.byScore) return z.map((x) => x.member);
    const hi = max === '+inf' ? Infinity : Number(max);
    return z.filter((x) => x.score >= Number(min) && x.score <= hi).map((x) => x.member);
  },
  zmscore: async (k, ms) => ms.map((m) => { const x = zget(k).find((y) => y.member === m); return x ? x.score : null; }),
  zremrangebyscore: async (k, a, b) => { w(k); const z = zget(k); mem.set(k, z.filter((x) => x.score < a || x.score > b)); return 0; },
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };

const experiment = require('./experiment');
const { K } = store;
// No network in tests: the dollar reading is passed in (none unless a test gives one).
const runBots = experiment.run;
// and Yahoo (the chart reader's own trades) is offline unless a test gives prices.
experiment.run = (o = {}) => runBots({ dollarLoad: async () => null, fetchChart: async () => { throw new Error('offline'); }, ...o });

// Tradepedia writes its dates in server time (EU, +2 in winter): 12:00 there = 10:00 UTC.
const T = (h, m = 0) => `2026.12.06 ${String(h + 2).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
const U = (h, m = 0) => Date.UTC(2026, 11, 6, h, m);

function card(id, { ev = 1.0, p = 0.1, status = 'skipped', act = T(10), extra = {} } = {}) {
  const raw = { uid: `U${id}`, symbol: 'ETHUSD', timeframe: 'M30', name: 'Bullish Breakout', en: 3000, s2: 2900, t1: 3300, t2: 3400, t3: 3500,
    score: 8, trendQuality: 6, activationDate: act, currentStatus: 'Activated', ...extra };
  return { id: `tp-${id}`, source: 'tradepedia', created_at: new Date(U(10, 1)).toISOString(), status, broker_symbol: 'ETHUSD',
    signal: { symbol: 'ETHUSD', direction: 'BUY', entry: 3000, sl: 2900, tp: 3300, target: 't1', provider_id: raw.uid },
    tp_raw: raw, ml: { p, rr: 3, ev: 0 }, rb: { ev } };
}
function addCard(c) {
  mem.set(K.item(c.id), clone(c));
  const z = zget(K.index); z.push({ score: Date.parse(c.created_at), member: c.id }); mem.set(K.index, z);
}
let record = new Map();   // uid -> Tradepedia detail
const fetchDetail = async (uid) => { if (!record.has(uid)) throw new Error('no record'); return clone(record.get(uid)); };

test('each bot judges by its own learner, after the spread', () => {
  const c = card('A1', { ev: 1.0, p: 0.1 });
  // learned points: (1.0 x 100 - 3) / (100 + 3)
  assert.equal(experiment.edgeOf('lp', c, 3).edge, 0.942);
  // model: 0.1 x (3 x 100 - 3) / 103 - 0.9
  assert.equal(experiment.edgeOf('model', c, 3).edge, -0.612);
  assert.equal(experiment.edgeOf('model', { ...c, ml: { why: 'model not trained yet' } }, 3).edge, null);
});

test('a run: the learned-points bot takes the trade, the model bot no longer reads Tradepedia, nothing of the desk is written', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  // first run starts the experiment: cards from before it are never picked up
  addCard({ ...card('OLD'), created_at: new Date(U(9)).toISOString() });
  const first = await experiment.run({ now: new Date(U(10)), fetchDetail });
  assert.equal(first.signals, 0);

  addCard(card('A1', { ev: 1.0, p: 0.1 }));                                        // lp likes it, model does not
  addCard(card('B2', { status: 'finished' }));                                     // the desk saw it after it ended: never traded
  addCard({ ...card('C3'), id: 'ro1-tp-C3' });                                     // a re-opened desk trade: not the bots' business
  const r = await experiment.run({ now: new Date(U(10, 5)), fetchDetail });
  assert.equal(r.signals, 1);
  assert.equal(r.opened, 1);

  const s = await experiment.state();
  const lp = s.bots.lp, model = s.bots.model;
  assert.equal(lp.open.length, 1);
  assert.equal(model.open.length, 0);
  const p = lp.open[0];
  assert.equal(p.entry, 3003);                     // a buy fills one spread above Tradepedia's entry
  assert.equal(p.opened_at, new Date(U(10)).toISOString());   // at activation
  assert.equal(p.volume, 0.1);                     // 1% of $1,000 on a 103-point stop: 0.1 lot = $10.30
  assert.equal(p.risk_amount, 10.3);
  assert.equal(lp.log[0].act, 'took');
  assert.ok(!model.log.some((e) => e.id === 'tp-A1'), 'the model bot finds its own trades since 7 Dec night');
  assert.deepEqual([lp.stats.seen, lp.stats.taken, model.stats.seen], [1, 1, 0]);
  assert.ok(s.meta.model_own && s.meta.lp_rules);

  // the same card is never judged twice
  const again = await experiment.run({ now: new Date(U(10, 20)), fetchDetail });
  assert.equal(again.signals, 0);

  // only exp:* keys were ever written
  assert.deepEqual([...new Set(writes)].filter((k) => !k.startsWith('exp:')), []);
});

test('a trade closes on Tradepedia\'s record, at the moment it happened', async () => {
  record.set('UA1', { uid: 'UA1', at: U(11), tfSec: 1800, candles: [[U(10), 3000, 3010, 2890, 2895]],
    raw: { ...card('A1').tp_raw, reachedStopDate: T(10, 40), currentStatus: 'Stop' } });
  const r = await experiment.run({ now: new Date(U(11)), fetchDetail });
  assert.equal(r.closed, 1);
  const s = await experiment.state();
  const c = s.bots.lp.closed[0];
  assert.equal(c.exit, 2900);
  assert.equal(c.pnl, -10.3);
  assert.equal(c.reason, 'stop-loss');
  assert.equal(c.closed_at, new Date(U(10, 40)).toISOString());
  assert.equal(s.bots.lp.balance, 989.7);
  assert.equal(s.bots.model.balance, 5000, 'its own-trade account starts with $5,000');
  assert.equal(s.bots.lp.open.length, 0);
});

test('money freed by a close counts before a later signal is judged, not before an earlier one', async (t) => {
  mem.clear(); writes.length = 0; record = new Map();
  // 17 ETH buys: the learned points' limit of 2 crypto trades the same way is lifted for this test
  const limit = experiment.LP.maxSameWayCrypto;
  experiment.LP.maxSameWayCrypto = Infinity;
  t.after(() => { experiment.LP.maxSameWayCrypto = limit; });
  const mk = (id, act) => { const c = card(id, { act }); c.tp_raw.uid = `U${id}`; c.signal.provider_id = `U${id}`; return c; };
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail });
  // 0.1 lot of ETH needs $60 of margin (+20% buffer): 16 trades fit in $1,000, the 17th does not
  for (let i = 0; i < 17; i++) addCard(mk(`M${i}`, T(10)));
  const r1 = await experiment.run({ now: new Date(U(10, 5)), fetchDetail });
  assert.equal(r1.opened, 16);
  let s = await experiment.state();
  assert.equal(s.bots.lp.log.filter((x) => x.act === 'blocked').length, 1);
  assert.match(s.bots.lp.log.find((x) => x.act === 'blocked').why, /margin/);

  // M0 hits its stop at 10:40. X activated at 10:30 (still full), Y at 10:50 (after the close)
  record.set('UM0', { uid: 'UM0', at: U(11), tfSec: 1800, candles: [[U(10), 3000, 3010, 2890, 2895]],
    raw: { ...mk('M0', T(10)).tp_raw, reachedStopDate: T(10, 40), currentStatus: 'Stop' } });
  addCard({ ...mk('X', T(10, 30)), created_at: new Date(U(10, 31)).toISOString() });
  addCard({ ...mk('Y', T(10, 50)), created_at: new Date(U(10, 51)).toISOString() });
  const r2 = await experiment.run({ now: new Date(U(11)), fetchDetail });
  assert.equal(r2.closed, 1);
  s = await experiment.state();
  const act = (id) => s.bots.lp.log.find((x) => x.id === `tp-${id}`).act;
  assert.equal(act('X'), 'blocked');
  assert.equal(act('Y'), 'took');
  assert.equal(s.bots.lp.open.length, 16);
  assert.ok(s.bots.lp.open.every((p) => p.risk_amount >= 8 && p.risk_amount <= 12));
});

test('a sell closes one spread above the level', () => {
  const p = { id: 'x', symbol: 'ETHUSD', direction: 'SELL', volume: 0.1, entry: 3000, sl: 3100, tp: 2700, target: 't1', opened_at: new Date(U(10)).toISOString() };
  const det = { at: U(12), tfSec: 1800, candles: [[U(10), 3000, 3000, 2690, 2700]],
    raw: { en: 3000, s2: 3100, t1: 2700, reachedT1Date: T(11), currentStatus: 'Target 1' } };
  const ex = experiment.exitOf(p, det, U(12));
  assert.equal(ex.price, 2703);
  assert.equal(ex.reason, 'take-profit');
  assert.equal(ex.at, U(11));
});

// ---- the dollar bot (7 Dec) ----
const dollar = require('./dollar');
// A dollar reading: gold moves opposite the dollar (clear link), Bitcoin has none; the dollar fell
// 0.4% in the 24 hours before 10:00 UTC.
function usdSnap() {
  const recent = [];
  for (let h = 40; h >= 0; h--) recent.push([U(10) - h * 3600000, h >= 24 ? 100.4 : 100]);
  return { at: new Date(U(10)).toISOString(), recent,
    markets: { gold: { r30: -0.6, r7: -0.5, beta: -1.5 }, silver: { r30: -0.4, r7: -0.3, beta: -2 },
      btc: { r30: 0.02, r7: 0.1, beta: 0.1 }, nasdaq: { r30: 0.1, r7: 0.2, beta: 0.5 } } };
}
function goldCard(id, dir = 'BUY') {
  const buy = dir === 'BUY';
  const raw = { uid: `U${id}`, symbol: 'GOLD', timeframe: 'H1', name: 'Breakout', en: 3800, s2: buy ? 3792 : 3808, t1: buy ? 3830 : 3770,
    score: 7, trendQuality: 6, activationDate: T(10), currentStatus: 'Activated' };
  return { id: `tp-${id}`, source: 'tradepedia', created_at: new Date(U(10, 1)).toISOString(), status: 'skipped', broker_symbol: 'GOLD',
    signal: { symbol: 'GOLD', direction: dir, entry: 3800, sl: raw.s2, tp: raw.t1, target: 't1', provider_id: raw.uid },
    tp_raw: raw, ml: { p: 0.1, rr: 3.75, ev: 0 }, rb: { ev: -1 } };
}

test('which markets the dollar bot follows', () => {
  assert.equal(dollar.marketOf('GOLD'), 'gold');
  assert.equal(dollar.marketOf('XAUUSD'), 'gold');
  assert.equal(dollar.marketOf('SILVER'), 'silver');
  assert.equal(dollar.marketOf('BTCUSD'), 'btc');
  assert.equal(dollar.marketOf('US100Cash'), 'nasdaq');
  assert.equal(dollar.marketOf('ETHUSD'), null);
  assert.equal(dollar.marketOf('BTCJPY'), null);
});

test('the dollar bot buys gold when the dollar has fallen, passes on a sell, and ignores other markets', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, dollarLoad: async () => usdSnap() });
  addCard(goldCard('G1', 'BUY'));
  addCard({ ...goldCard('G2', 'SELL'), created_at: new Date(U(10, 2)).toISOString() });
  addCard(card('E1'));
  const r = await experiment.run({ now: new Date(U(10, 5)), fetchDetail, dollarLoad: async () => usdSnap() });
  assert.equal(r.signals, 3);
  const s = await experiment.state();
  const usd = s.bots.usd;
  assert.equal(usd.open.length, 1);
  assert.equal(usd.open[0].symbol, 'GOLD');
  assert.equal(usd.open[0].direction, 'BUY');
  assert.equal(usd.open[0].usd.side, 'BUY');
  assert.equal(usd.open[0].usd.points, 0.6);      // -1.5 x -0.4%
  const sell = usd.log.find((x) => x.id === 'tp-G2');
  assert.equal(sell.act, 'passed');
  assert.match(sell.why, /points the other way/);
  assert.equal(usd.log.find((x) => x.id === 'tp-E1'), undefined, 'ETH is not one of its markets');
  assert.deepEqual([usd.stats.seen, usd.stats.taken, usd.stats.passed, usd.stats.other], [2, 1, 1, 1]);
  // the other bots record what the dollar said on gold signals, for later study
  assert.equal(s.bots.lp.log.find((x) => x.id === 'tp-G1').usd.agrees, true);
  assert.equal(s.bots.lp.log.find((x) => x.id === 'tp-G2').usd.agrees, false);
  assert.ok(s.meta.bots_started.usd);
  assert.deepEqual([...new Set(writes)].filter((k) => !k.startsWith('exp:')), []);
});

test('no clear link or no dollar move: the dollar bot waits', () => {
  const snap = usdSnap();
  const flat = { ...snap, recent: snap.recent.map(([t]) => [t, 100]) };
  const it = { ...goldCard('G3'), _act: U(10) };
  assert.match(experiment.dollarJudge(it, flat).pass, /hardly moved/);
  const weak = { ...snap, markets: { ...snap.markets, gold: { r30: -0.2, r7: -0.5, beta: -1 } } };
  assert.match(experiment.dollarJudge(it, weak).pass, /too weak/);
  assert.equal(experiment.dollarJudge(it, null).none, 'the dollar prices could not be read');
  assert.equal(experiment.dollarJudge({ ...card('E2'), _act: U(10) }, snap).mk, null);
});

// ---- the chart reader (7 Dec): $5,000; since the evening of 7 Dec it finds its OWN trades ----
// A quiet range, a first move up, then a half pullback (a likely wave 2); the last candle closes at 10:00 UTC.
function wave2Candles(tfMs, p0, unit, quiet = 25) {
  const candles = [];
  const segs = [...Array.from({ length: quiet }, (_, k) => [2, k % 2 ? -4 * unit : 4 * unit]), [12, 80 * unit], [8, -40 * unit]];
  const nBars = segs.reduce((a, x) => a + x[0], 0);
  let p = p0, t = U(10) - nBars * tfMs;
  for (const [bars, move] of segs) for (let k = 0; k < bars; k++) {
    const o = p, cl = p + move / bars, w = Math.abs(move / bars) * 0.3 + 0.2 * unit;
    candles.push([t, o, Math.max(o, cl) + w, Math.min(o, cl) - w, cl]); p = cl; t += tfMs;
  }
  return { candles, last: p };
}
const HOUR = 3600000;
const own = require('./ownsignals');
// Yahoo, offline: hourly (and five-minute) bars per Yahoo symbol; other markets fail like a dead feed.
function yahoo(feeds) {
  return async (sym, interval) => {
    const f = feeds[sym];
    if (!f) throw new Error('no prices');
    const rows = interval === '5m' ? f.five || [] : f.hourly;
    const candles = rows.map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
    return { price: f.price, time: U(10, 5), candles };
  };
}

// 8 Dec upgrade: the chart reader also needs the daily and 4-hour trends its way, so its gold chart gets 75 days
// of hourly bars rising (rise > 0) or falling (rise < 0) to the pattern's first price before it.
function withHistory(candles, rise, days = 75) {
  const t0 = candles[0][0], p0 = candles[0][1], n = days * 24, out = [];
  for (let k = 0; k < n; k++) {
    const t = t0 - (n - k) * HOUR, o = p0 - rise * (n - k) / n, c = o + rise / n + (k % 10 < 5 ? 1 : -1) * Math.abs(rise) * 0.002;
    out.push([t, o, Math.max(o, c) + Math.abs(rise) * 0.001, Math.min(o, c) - Math.abs(rise) * 0.001, c]);
  }
  return [...out, ...candles];
}
const goldFeeds = (candles, last, rise = 400) => ({ 'GC=F': { hourly: [...withHistory(candles, rise), [U(10), last, last + 1, last - 1, last]], price: last } });

test('own signals: the textbook rule takes a wave 2 with the trend, with its stop below the start of wave 1 and the 1.618 target', () => {
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const j = own.judge(candles.slice(-own.WIN));
  assert.equal(j.take, true, j.why);
  assert.equal(j.side, 'BUY');
  assert.match(j.info.wave, /wave 2/);
  assert.ok(j.info.k >= 0);
  const close = candles[candles.length - 1][4];
  assert.ok(j.stop < close - 30 && j.stop > close - 60, `stop below the start of wave 1, got ${j.stop} from ${close}`);
  assert.ok(j.target > close + 80, `target about 1.618 x the first move above the pullback low, got ${j.target}`);
  // the same chart upside down: a sell on a wave 2 in a downtrend
  const flip = candles.map(([t, o, h, l, c]) => [t, 6000 - o, 6000 - l, 6000 - h, 6000 - c]);
  const s = own.judge(flip.slice(-own.WIN));
  assert.equal(s.take, true, s.why);
  assert.equal(s.side, 'SELL');
  assert.ok(s.stop > 6000 - close && s.target < 6000 - close);
  // a flat market: no trend, no trade
  const flat = Array.from({ length: own.WIN }, (_, k) => [k * HOUR, 100, 100.5, 99.5, k % 2 ? 100.2 : 99.8]);
  const f = own.judge(flat);
  assert.equal(f.take, false);
  // the live price ran past the target since the candle closed: not entered
  assert.match(own.recheck(j, j.target + 1), /moved on/);
  assert.equal(own.recheck(j, close), null);
});

test('own signals: a trade closes at the stop first when one bar reaches both, else at the price 48 candles later', () => {
  const p = { direction: 'BUY', entry: 100, sl: 95, tp: 110, spread: 0, opened_at: new Date(U(10)).toISOString(), own: { mk: 'GOLD', tf: 60 } };
  const hourly = Array.from({ length: 60 }, (_, k) => [U(10) + k * HOUR, 100, 101, 99, 100 + (k === 47 ? 2 : 0)]);
  const both = { hourly, five: [[U(10, 5), 100, 111, 94, 100]], price: 100 };
  assert.match(own.exitOf(p, both, U(20)).reason, /stop/);
  const quiet = { hourly, five: [], price: 100 };
  const ex = own.exitOf(p, quiet, U(10) + 60 * HOUR);
  assert.equal(ex.reason, 'time-limit');
  assert.equal(ex.price, 102);
  assert.equal(ex.at, U(10) + 48 * HOUR);
  assert.equal(own.exitOf(p, quiet, U(10) + 20 * HOUR), null, 'still open before the 48th candle');
  // a sell closes one spread above the level
  const sp = { ...p, direction: 'SELL', sl: 105, tp: 90, spread: 0.35 };
  assert.equal(own.exitOf(sp, { hourly, five: [[U(10, 5), 100, 100, 89, 90]], price: 90 }, U(11)).price, 90.35);
});

test('the chart reader finds its own trade on gold, judges each candle once, ignores Tradepedia signals, and its trailing stop closes it in profit', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  // a Tradepedia gold signal arrives too: the chart reader leaves it to the other bots now
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  const c = card('OWN1'); c.broker_symbol = 'GOLD'; c.signal.symbol = 'GOLD'; c.tp_raw.symbol = 'GOLD'; addCard(c);
  // 10:05: the candle that closed at 10:00 may not be complete at Yahoo yet (its prices run ~10 min late)
  const r0 = await experiment.run({ now: new Date(U(10, 5)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r0.own_checked, 0, 'waits 15 minutes after the close');
  const r = await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r.own_checked, 1, 'the 1-hour candle that closed at 10:00 (the 4-hour one closed at 08:00: too late)');
  let s = await experiment.state();
  const ta = s.bots.ta;
  assert.ok(s.meta.ta_own && s.meta.ta_own.from);
  assert.equal(ta.open.length, 1);
  const p = ta.open[0];
  assert.equal(p.symbol, 'GOLD');
  assert.equal(p.direction, 'BUY');
  assert.equal(p.tf, 'H1');
  assert.equal(p.own.mk, 'GOLD');
  assert.equal(p.target, 'trailing');
  assert.equal(p.tp, null, 'no fixed target since the 8 Dec upgrade');
  assert.ok(p.sl < last);
  assert.deepEqual([p.own.trail.mult, p.own.trail.act, p.own.trail.sl0], [1.5, 1, p.sl]);
  assert.ok(p.own.trail.atr > 0);
  assert.match(p.why, /daily and 4-hour uptrends/);
  assert.match(p.ta.d1, /uptrend/);
  assert.match(p.ta.fibz, /inside the Fibonacci golden zone/);
  assert.ok(p.risk_amount >= 40 && p.risk_amount <= 60, `1% of $5,000, got ${p.risk_amount}`);
  assert.equal(p.entry, Math.round((last + 0.35) * 100) / 100, 'a buy fills one XM spread above the price');
  assert.ok(!ta.log.some((e) => e.id === 'tp-OWN1'), 'no Tradepedia signal in its log');
  assert.equal(ta.log[0].act, 'took');
  assert.equal(ta.stats.seen, 1);
  assert.ok(s.bots.lp.log.some((e) => e.id === 'tp-OWN1'), 'the other bots still see it');
  assert.equal(s.own_rule.trades, 164, 'the test of the rule with the spread limit (8 Dec evening)');
  assert.ok(s.meta.ta_fix && s.meta.ta_fix.maxSpreadOfStop === 0.1 && s.meta.ta_fix.skip41.includes('fx'));
  assert.ok(s.meta.ta41_aplus && s.meta.ta41_aplus.markets.length === 20);
  assert.ok(s.meta.ta_top && s.meta.ta_top.trail.mult === 1.5);

  assert.ok(s.meta.ta_settle && s.meta.ta_settle.wait_min === 15);
  // the next run: the same candle is not judged again, no second trade
  const r2 = await experiment.run({ now: new Date(U(10, 35)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r2.own_checked, 0);
  assert.equal((await experiment.state()).bots.ta.open.length, 1);

  // the price climbs for two and a half hours (five-minute bars after the trade opened): no target to stop it;
  // once it is one stop distance in profit, the stop follows 1.5 average candles behind the best price at each
  // hourly close (11:00 and 12:00 here) and is saved with the trade
  const five = Array.from({ length: 30 }, (_, k) => { const o = last + k * 6; return [U(10, 25) + k * 300000, o, o + 6.5, o - 0.5, o + 6]; });
  feeds['GC=F'].five = five;
  feeds['GC=F'].price = last + 180;
  await experiment.run({ now: new Date(U(13)), fetchDetail, fetchChart: yahoo(feeds) });
  s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 1, 'still open: it lets the profit run');
  const moved = s.bots.ta.open[0];
  const best12 = Math.max(...five.filter((b) => b[0] + 300000 <= U(12)).map((b) => b[2]));
  assert.equal(moved.sl, Number((best12 - 1.5 * p.own.trail.atr).toPrecision(8)), 'the stop trails 1.5 average candles behind the best price at 12:00');
  assert.ok(moved.sl > p.entry, 'the stop is now in profit');
  // then the price turns and falls through the trailing stop
  const top = five[29][4];
  feeds['GC=F'].five = [...five, ...Array.from({ length: 12 }, (_, k) => { const o = top - k * 20; return [U(13) + k * 300000, o, o + 0.5, o - 20.5, o - 20]; })];
  feeds['GC=F'].price = top - 240;
  await experiment.run({ now: new Date(U(14)), fetchDetail, fetchChart: yahoo(feeds) });
  s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 0);
  const done = s.bots.ta.closed[0];
  assert.equal(done.reason, 'trailing-stop');
  assert.equal(done.exit, moved.sl);
  const want = Math.round((moved.sl - p.entry) * 100 * p.volume * 100) / 100;
  assert.equal(done.pnl, want);
  assert.ok(done.pnl > 0);
  assert.equal(s.bots.ta.balance, Math.round((5000 + want) * 100) / 100);
});

test('the chart reader passes when the daily and 4-hour charts do not agree, and says so; trades opened before the upgrade keep their target', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  // the same 1-hour wave 2, but after 75 days of falling prices: the big picture is down
  const feeds = goldFeeds(candles, last, -400);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  const ta = (await experiment.state()).bots.ta;
  assert.equal(ta.open.length, 0);
  assert.equal(ta.log[0].act, 'passed');
  assert.match(ta.log[0].why, /big picture does not agree: daily chart .*downtrend/);
  // an older trade (no trail): Elliott target and fixed stop as before
  const old = { direction: 'BUY', entry: 100, sl: 95, tp: 110, spread: 0, opened_at: new Date(U(10)).toISOString(), own: { mk: 'GOLD', tf: 60 } };
  const bars = { hourly: [[U(10), 100, 111, 99, 108]], five: [], price: 108 };
  assert.equal(own.exitOf(old, bars, U(12)).reason, 'elliott-target');
  // an upgraded one ignores that price level, and a stop that never moved is reported as the plain stop
  const up = { ...old, tp: null, own: { mk: 'GOLD', tf: 60, trail: { mult: 1.5, act: 1, atr: 2, sl0: 95 } } };
  assert.deepEqual(own.walk(up, bars, U(12)), { sl: 108 }, 'at the 11:00 close the best price (111) is over one stop distance (5) in profit: the stop moves to 111 - 1.5 x 2');
});

// ---- open profit on pairs not priced in dollars (7 Dec: GBPJPY showed $0 / blank on the page) ----
test('the page shows the dollar profit of a GBPJPY trade, and "unknown" (not $0) when there is no yen rate', async () => {
  const I = require('./instruments'), market = require('./market');
  const realRate = market.usdRate;
  mem.clear();
  const pos = { id: 'tp-GJ', symbol: 'GBPJPY', direction: 'BUY', volume: 0.51, entry: 208.925, sl: 208.76752, tp: 209.11444,
    risk_amount: 49.96, opened_at: new Date(U(6, 15)).toISOString(), uid: 'GJ', tf: 'M15' };
  mem.set(experiment.X.pos('ta'), { 'tp-GJ': pos });
  mem.set(experiment.X.snap, { at: new Date(U(6, 40)).toISOString(), marks: { 'tp-GJ': 208.815 } });
  // GBPJPY's spec lives in the dynamic registry (Redis inst:dyn) on the site
  I.register('GBPJPY', { cls: 'fx', digits: 3, tick: 0.001, contract: 100000, min: 0.01, max: 50, step: 0.01, leverage: 100, base: 'GBP', quote: 'JPY', spread: 0.045 });
  try {
    delete I.RATES.JPY;
    market.usdRate = async () => { throw new Error('offline'); };
    let p = (await experiment.state()).bots.ta.open[0];
    assert.equal(p.pnl, null, 'no rate: unknown, not $0');
    market.usdRate = async () => 1 / 160;
    p = (await experiment.state()).bots.ta.open[0];
    assert.ok(Math.abs(p.pnl - (208.815 - 208.925) * 51000 / 160) < 0.01, `about -$35, got ${p.pnl}`);
  } finally { market.usdRate = realRate; }
});

// ---- 7 Dec night: the learned points' two limits, sells sized with the spread, the model bot's own trades ----
test('the learned-points bot skips a signal whose spread eats over a quarter of the stop, and a third crypto trade the same way', async () => {
  const acct = { balance: 1000, positions: [] };
  const c = card('L1');
  assert.equal(experiment.lpLimit(acct, c, 3), null, 'a 3-point spread on a 100-point stop is fine');
  assert.match(experiment.lpLimit(acct, { ...c, tp_raw: { ...c.tp_raw, s2: 2990 } }, 3), /spread is 30% of the stop/);
  const two = { balance: 1000, positions: [{ symbol: 'ETHUSD', direction: 'BUY' }, { symbol: 'ETHUSD', direction: 'BUY' }] };
  assert.match(experiment.lpLimit(two, c, 3), /already 2 crypto buys open/);
  const sell = { ...c, signal: { ...c.signal, direction: 'SELL' } };
  assert.equal(experiment.lpLimit(two, sell, 3), null, 'the other way is a different bet');

  mem.clear(); writes.length = 0; record = new Map();
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail });
  for (const id of ['E1', 'E2', 'E3']) { const k = card(id); k.tp_raw.uid = `U${id}`; addCard(k); }
  await experiment.run({ now: new Date(U(10, 5)), fetchDetail });
  const lp = (await experiment.state()).bots.lp;
  assert.equal(lp.open.length, 2);
  assert.match(lp.log.find((e) => e.act === 'passed').why, /already 2 crypto buys open/);
});

test('a sell is sized with the spread it pays at the stop; a buy and the chart reader\'s sizing are unchanged', () => {
  const acct = { balance: 1000, positions: [] }, now = new Date(U(10));
  const sell = { sym: 'GOLD', direction: 'SELL', en: 3800, sl: 3808, tp: 3770, spread: 0.35 };
  const a = experiment.sizeCore(acct, {}, sell, now), b = experiment.sizeCore(acct, {}, { ...sell, sellSpreadInRisk: false }, now);
  assert.ok(a.ok && b.ok);
  assert.equal(a.volume, b.volume);
  assert.ok(Math.abs(a.riskAmount - b.riskAmount - 0.35 * 100 * a.volume) < 1e-6, `the spread is now part of the risk: ${a.riskAmount} vs ${b.riskAmount}`);
  const buy = { sym: 'GOLD', direction: 'BUY', en: 3800, sl: 3792, tp: 3830, spread: 0.35 };
  assert.equal(experiment.sizeCore(acct, {}, buy, now).riskAmount, experiment.sizeCore(acct, {}, { ...buy, sellSpreadInRisk: false }, now).riskAmount);
});

const ownmodel = require('./ownmodel');
// a stand-in model: no readings matter, the intercept sets the chance (+5: about 99%, -5: about 1%)
const fixedModel = (z) => ({ ready: true, kind: ownmodel.KIND, trained_at: new Date(U(9)).toISOString(), n: 1000, from: '', to: '',
  mu: new Array(30).fill(0), sd: new Array(30).fill(1), miss: [], w: [z, ...new Array(30).fill(0)] });

test('the model bot finds its own wave setup on gold when its model expects enough, with the chart reader\'s Elliott stop and target', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  mem.set(experiment.X.ownModel, fixedModel(5));
  const c = card('MG1'); c.broker_symbol = 'GOLD'; c.signal.symbol = 'GOLD'; c.tp_raw.symbol = 'GOLD'; addCard(c);
  await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  const s = await experiment.state();
  const model = s.bots.model, ta = s.bots.ta;
  assert.equal(model.stats.seen, 1);
  assert.equal(model.open.length, 1, JSON.stringify(model.log.slice(0, 3)));
  assert.equal(s.starts.model, 5000);
  const p = model.open[0];
  assert.equal(p.id, `mdl-GOLD-H1-${U(10)}`);
  assert.equal(p.direction, 'BUY');
  assert.equal(p.own.wave, 2);
  assert.ok(p.edge >= 0.15 && p.p > 0.9);
  assert.ok(p.risk_amount >= 40 && p.risk_amount <= 60, `1% of $5,000, got ${p.risk_amount}`);
  assert.equal(ta.open.length, 1, 'the chart reader takes the same candle on its own account');
  assert.equal(p.sl, ta.open[0].sl, 'the same Elliott stop');
  assert.equal(ta.open[0].tp, null, 'the chart reader trails its stop instead of a target (8 Dec)');
  assert.ok(!model.log.some((e) => e.id === 'tp-MG1'), 'no Tradepedia signal');
  assert.equal(s.learners.model.own, true);
  assert.equal(s.learners.model.lab.trades, 306);

  // a model that expects little passes, and says what it expected
  mem.clear(); writes.length = 0;
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  mem.set(experiment.X.ownModel, fixedModel(-5));
  await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  const m2 = (await experiment.state()).bots.model;
  assert.equal(m2.open.length, 0);
  assert.equal(m2.log[0].act, 'passed');
  assert.ok(m2.log[0].edge < 0.15);

  // no model yet (and no prices to train on): it says so and waits
  mem.clear(); writes.length = 0;
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  const m3 = (await experiment.state()).bots.model;
  assert.equal(m3.log[0].act, 'no-score');
  assert.match(m3.log[0].why, /not trained/);
});

test('the model is a ridge logistic regression that learns which readings win', () => {
  // 600 past setups: the stronger the trend, the more often it won
  let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const rows = Array.from({ length: 600 }, (_, i) => {
    const trend = 1 + (i % 2), x = [i % 5, 60, 1, trend, 0, 1, i % 2, 0.5, i % 24, i % 7, 0.3, 0.5, 1, 2, 0.6, 12, 1.5, 2, 0.02, 0.01];
    return { t: i, x, r: rnd() < (trend === 2 ? 0.6 : 0.3) ? 1.5 : -1 };
  });
  const m = ownmodel.train(rows, { now: U(10) });
  assert.equal(m.ready, true);
  assert.equal(m.w.length, 1 + 30);
  const strong = ownmodel.expectR(m, rows[1].x), mild = ownmodel.expectR(m, rows[0].x);
  assert.ok(strong.p > mild.p, `a strong trend should win more often: ${strong.p} vs ${mild.p}`);
  assert.equal(ownmodel.train(rows.slice(0, 100)).ready, false, 'too few setups to train');
});

test('"Why this trade?" redraws the chart the chart reader read: the waves it counted, its levels and what came after', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  const p = (await experiment.state()).bots.ta.open[0];
  const x = await experiment.explain({ bot: 'ta', id: p.id, fetchChart: yahoo(feeds), nowMs: U(10, 30) });
  assert.equal(x.kind, 2);
  assert.deepEqual(x.waves.map((w) => w.label), ['0', '1', '2']);
  assert.ok(x.waves.every((w) => w.i >= 0 && w.i <= x.decision.index));
  assert.ok(x.waves[1].p > x.waves[0].p && x.waves[2].p < x.waves[1].p, 'up to the top of wave 1, then the pullback');
  assert.ok(x.candles.length >= 48);
  assert.equal(x.candles[x.decision.index][0] + HOUR, U(10), 'the decision candle closed at 10:00');
  assert.equal(x.ema20.length, x.decision.index + 1);
  assert.equal(x.replay.same, true, 'the same reading as when it traded');
  assert.equal(x.sl, p.sl);
  assert.ok(x.wave1 > 0);
  // the golden-ratio check (8 Dec night): measured at the drawn swings; the bot's own reading is the close
  const [w0, w1, w2] = x.waves;
  assert.equal(x.fibo.kind, 2);
  assert.ok(Math.abs(x.fibo.w2 - (w1.p - w2.p) / (w1.p - w0.p)) < 1e-3, 'wave 2 as a share of wave 1, at its lowest');
  assert.ok(Math.abs(x.fibo.w2close - x.replay.fib) < 1e-3, 'at the close it is what the bot read');
  assert.equal(x.fibo.beyond, w2.p <= w0.p);
  assert.deepEqual(x.fibo.t, [w1.i - w0.i, w2.i - w1.i]);
  assert.deepEqual(x.zone.z, [0.5, 0.65]);
  assert.ok(x.zone.p[0] < w1.p && x.zone.p[1] < x.zone.p[0] && x.zone.from === w1.i, 'the zone hangs below the top of wave 1');
  assert.equal((await experiment.explain({ bot: 'ta', id: 'nope' })).status, 404);
  mem.set(experiment.X.pos('ta'), { 'tp-OLD': { id: 'tp-OLD', symbol: 'GBPJPY', direction: 'BUY', ta: { trend: 'strong uptrend' } } });
  assert.equal((await experiment.explain({ bot: 'ta', id: 'tp-OLD' })).legacy, true);
});

test('the switch: the model bot\'s Tradepedia trades still open close at the latest price, then its own account starts at $5,000', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  // an experiment from before the switch: the model bot has $863.32 and one ETH trade open
  mem.set(experiment.X.meta, { started_at: new Date(U(8)).toISOString(), start_balance: 1000, rules: {}, ta_own: { from: new Date(U(8)).toISOString() }, bots_started: { usd: new Date(U(8)).toISOString(), ta: new Date(U(8)).toISOString() } });
  mem.set(experiment.X.bal('model'), 863.32);
  const pos = { id: 'tp-OPEN', symbol: 'ETHUSD', direction: 'BUY', volume: 0.1, entry: 3003, sl: 2900, tp: 3300, target: 't1', risk_amount: 10.3, opened_at: new Date(U(9)).toISOString(), uid: 'UOPEN', tf: 'M30' };
  mem.set(experiment.X.pos('model'), { 'tp-OPEN': pos });
  record.set('UOPEN', { uid: 'UOPEN', at: U(10), tfSec: 1800, candles: [[U(9, 30), 3000, 3030, 2995, 3020]], raw: { en: 3000, s2: 2900, t1: 3300, currentStatus: 'Activated' } });
  await experiment.run({ now: new Date(U(10, 5)), fetchDetail });
  const s = await experiment.state();
  const m = s.bots.model;
  assert.equal(m.open.length, 0);
  assert.equal(m.closed[0].reason, 'switched to its own trades');
  assert.equal(m.closed[0].exit, 3020);
  assert.equal(m.closed[0].pnl, 1.7);
  assert.equal(m.balance, 5000);
  assert.equal(s.meta.model_own.before.end, 865.02);
  assert.equal(s.meta.bots_started.model, s.meta.model_own.from);
  assert.equal(s.starts.model, 5000);
  // the next run changes nothing more
  await experiment.run({ now: new Date(U(10, 20)), fetchDetail });
  assert.equal((await experiment.state()).bots.model.balance, 5000);
});

test('both own-trade bots wait 15 minutes after a candle closes (Yahoo\'s futures prices run about 10 minutes late) and judge it once, up to 45 minutes', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  mem.set(experiment.X.ownModel, fixedModel(5));
  const r1 = await experiment.run({ now: new Date(U(10, 5)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r1.own_checked, r1.model_checked], [0, 0], 'too early at 10:05');
  const r2 = await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r2.own_checked, r2.model_checked], [1, 1]);
  const r3 = await experiment.run({ now: new Date(U(10, 40)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r3.own_checked, r3.model_checked], [0, 0], 'judged once');
  const s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 1);
  assert.equal(s.bots.model.open.length, 1);
});

test('a candle first seen more than 45 minutes after its close is too late for both bots', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  mem.set(experiment.X.ownModel, fixedModel(5));
  const r = await experiment.run({ now: new Date(U(10, 50)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r.own_checked, r.model_checked], [0, 0]);
  const s = await experiment.state();
  assert.equal(s.bots.ta.open.length + s.bots.model.open.length, 0);
});

// ---- 8 Dec: version 2 of the chart reader ("ta41"): the same rule on all 41 markets of api/_lib/universe41.js ----
test('version 2 takes the same gold trade as version 1 on its own $5,000, and an A+ US stock on its half-past-the-hour candles that version 1 never trades', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  mem.set('tp:catalog', { at: Date.now(), map: { Apple: ['5.Equities/US', 2] } });   // XM's symbol list (Redis on the site)
  const g = wave2Candles(HOUR, 2900, 1, 60), gl = g.candles[g.candles.length - 1][4];
  const feeds = goldFeeds(g.candles, gl);
  // Apple: the same chart at a tenth of the size; its hourly bars start at :30, the last one closes at 10:30
  const t = wave2Candles(HOUR, 300, 0.1, 60), half = 30 * 60000;
  const tc = withHistory(t.candles.map(([tm, o, h, l, c]) => [tm + half, o, h, l, c]), 40), tl = tc[tc.length - 1][4];
  feeds.AAPL = { hourly: [...tc, [U(10, 30), tl, tl + 0.1, tl - 0.1, tl]], price: tl };
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  const r1 = await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r1.own_checked, r1.own41_checked], [1, 1], 'gold for both (Apple\'s candle that closed at 09:30 is too late)');
  let s = await experiment.state();
  assert.equal(s.starts.ta41, 5000);
  assert.ok(s.meta.bots_started.ta41);
  const v1 = s.bots.ta.open[0], v2 = s.bots.ta41.open[0];
  assert.equal(s.bots.ta41.open.length, 1);
  assert.match(v2.id, /^o41-GOLD-H1-/);
  assert.deepEqual([v2.entry, v2.sl, v2.volume, v2.spread, v2.target], [v1.entry, v1.sl, v1.volume, v1.spread, 'trailing'], 'the same trade on its own account');
  assert.equal(s.bots.ta41.log[0].act, 'took');
  // 10:50: Apple's candle that closed at 10:30 (20 minutes ago)
  const r2 = await experiment.run({ now: new Date(U(10, 50)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r2.own_checked, r2.own41_checked], [0, 1]);
  s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 1, 'version 1 does not trade Apple');
  const ts = s.bots.ta41.open.find((p) => p.own.mk === 'AAPL');
  assert.ok(ts, JSON.stringify(s.bots.ta41.log.slice(0, 2)));
  assert.equal(ts.symbol, 'Apple');
  assert.equal(ts.market, 'Apple');
  assert.equal(ts.direction, 'BUY');
  assert.equal(ts.own.off, half);
  assert.equal(ts.own.candle, new Date(U(10, 30)).toISOString());
  assert.equal(ts.spread, Math.round(6.01 / 1e4 * tl * 100) / 100, "XM's spread as a share of the price");
  assert.ok(ts.risk_amount >= 40 && ts.risk_amount <= 60, `1% of $5,000, got ${ts.risk_amount}`);
  assert.equal(s.own_rule41.groups.length, 6);
  // "Why this trade?" rebuilds Apple's chart on the same half-hour candles
  const x = await experiment.explain({ bot: 'ta41', id: ts.id, fetchChart: yahoo(feeds), nowMs: U(11) });
  assert.equal(x.kind, 2);
  assert.equal(x.candles[x.decision.index][0] + HOUR, U(10, 30), 'the decision candle closed at 10:30');
  assert.equal(x.replay.same, true);
});

test('version 2 reads only the 20 markets ChatGPT graded A+ (user, 8 Dec night): Tesla (grade A) is not read', () => {
  assert.equal(Object.keys(own.V2).length, 20);
  assert.ok(!own.V2.TSLA && own.ALL.TSLA, 'Tesla stays known, so its earlier trades can still be explained');
  for (const k of Object.keys(own.MARKETS)) assert.ok(own.V2[k], k + ' of version 1 is A+');
  assert.equal(own.BACKTEST41.grade, 'A+');
});

test('the golden-ratio check flags a wave 4 that runs into wave 1 and a wave 2 past the start of wave 1', () => {
  const { ratiosOf } = require('./explaintrade');
  const sell = ratiosOf(4, [{ i: 0, p: 47.2 }, { i: 5, p: 45.6 }, { i: 8, p: 46.3 }, { i: 17, p: 44.8 }, { i: 22, p: 45.7 }], -1, 45.3);
  assert.equal(sell.overlap, true); assert.equal(sell.w2beyond, false);
  assert.ok(Math.abs(sell.w3 - 1.5 / 1.6) < 1e-3 && Math.abs(sell.w4 - 0.9 / 1.5) < 1e-3 && Math.abs(sell.w4close - 0.5 / 1.5) < 1e-3);
  const buy = ratiosOf(2, [{ i: 0, p: 100 }, { i: 1, p: 140 }, { i: 4, p: 97 }], 1, 120);
  assert.equal(buy.beyond, true); assert.equal(buy.w2, 1.075); assert.equal(buy.w2close, 0.5); assert.deepEqual(buy.t, [1, 3]);
});

// ---- the fix (user, 8 Dec evening: "below expectation ... please fix") ----
test('the spread limit: no trade when XM\'s spread is more than 10% of the stop distance from the live price', () => {
  const buy = { side: 'BUY', stop: 100 }, sell = { side: 'SELL', stop: 100 };
  assert.equal(own.spreadCheck(buy, 101, 0.1), null, 'exactly 10% is allowed');
  assert.match(own.spreadCheck(buy, 101, 0.11), /XM's spread would be 11% of the stop distance \(the limit is 10%\)/);
  assert.match(own.spreadCheck(buy, 100.5, 0.1), /20%/, 'the price moved toward the stop: the same spread is a bigger share');
  assert.equal(own.spreadCheck(sell, 98, 0.15), null);
  assert.match(own.spreadCheck(sell, 99.5, 0.15), /30%/);
  assert.equal(own.spreadCheck(buy, 101, 0), null);
  assert.equal(own.skip41('fx'), 'it does not trade currencies: they lost in both test periods');
  assert.equal(own.skip41('index'), null);
  assert.equal(own.BACKTEST41.all.n, 16);
  assert.equal(own.BACKTEST41.groups.find((g) => g.key === 'fx').skipped, true);
});

test('version 1 passes on a gold setup whose stop is so tight that the spread would be over 10% of it, and says why', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 0.05, 60);      // the same chart at a twentieth of the size: a ~2-dollar stop
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last, 20);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  const r = await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r.own_checked, 1);
  const s = await experiment.state();
  const e = s.bots.ta.log.find((x) => /^own-GOLD-H1-/.test(x.id));
  assert.ok(e, JSON.stringify(s.bots.ta.log.slice(0, 2)));
  assert.equal(e.act, 'passed', JSON.stringify(e));
  assert.match(e.why, /XM's spread would be \d+% of the stop distance \(the limit is 10%\)/);
  assert.equal(s.bots.ta.open.length, 0);
  assert.equal(s.bots.ta41.open.length, 0, 'version 2 pays the same spread on gold: it passes too');
});

test('version 2 reads a currency setup but does not trade it; version 1 never sees currencies', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const fx = wave2Candles(HOUR, 1.1, 0.001, 60), fl = fx.candles[fx.candles.length - 1][4];
  const feeds = { 'EURUSD=X': { hourly: [...withHistory(fx.candles, 0.4), [U(10), fl, fl + 0.001, fl - 0.001, fl]], price: fl } };
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  const r = await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.deepEqual([r.own_checked, r.own41_checked], [0, 1]);
  const s = await experiment.state();
  const e = s.bots.ta41.log.find((x) => /^o41-EURUSD-H1-/.test(x.id));
  assert.ok(e, JSON.stringify(s.bots.ta41.log.slice(0, 2)));
  assert.equal(e.act, 'passed');
  assert.equal(e.why, 'it does not trade currencies: they lost in both test periods');
  assert.match(e.ta.wave, /wave 2/, 'it still shows what it read');
  assert.equal(s.bots.ta41.open.length, 0);
});

test('the chart reader reads hourly bars that start at :30 on that offset, and moves a trailing stop at those closes', () => {
  const half = 30 * 60000, bars = Array.from({ length: 10 }, (_, k) => [U(1) + half + k * HOUR, 1, 2, 0.5, 1.5]);
  assert.equal(own.offsetOf(bars), half);
  assert.equal(own.offsetOf(bars.map((b) => [b[0] - half, ...b.slice(1)])), 0);
  const h4 = own.resample(bars, 240, half);
  assert.deepEqual(h4.map((c) => new Date(c[0]).toISOString().slice(11, 16)), ['00:30', '04:30', '08:30']);
  const c = own.latestCandle(bars, 60, U(11), half);
  assert.equal(c.t, U(10, 30), 'the 1-hour candle that closed at 10:30');
  // a buy at 100 with a stop at 95 (trail 1.5 x 2): it moves only at the :30 hourly closes
  const p = { direction: 'BUY', entry: 100, sl: 95, tp: null, spread: 0, opened_at: new Date(U(10, 30)).toISOString(),
    own: { mk: 'TSLA', tf: 60, off: half, trail: { mult: 1.5, act: 1, atr: 2, sl0: 95 } } };
  const five = [[U(10, 30), 100, 106, 100, 106], [U(10, 55), 106, 111, 106, 110], [U(11, 25), 110, 110.5, 109, 110]];
  assert.deepEqual(own.walk(p, { hourly: [], five, price: 110 }, U(11, 40)), { sl: 108 }, 'moved at 11:30 to 111 - 3');
  assert.deepEqual(own.walk(p, { hourly: [], five: five.slice(0, 2), price: 110 }, U(11, 10)), { sl: 95 }, 'not at 11:00');
});
