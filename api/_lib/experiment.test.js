// node --test api/_lib/experiment.test.js — the test bots of epical.art/trade/experiment
require('./session').state.off = true;   // 18 Dec: these tests use gold at hours outside its session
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

// ---- the dollar bot (7 Dec); since 8 Dec night the only bot that reads the desk's Tradepedia signals ----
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
const usdRun = (o) => experiment.run({ fetchDetail, dollarLoad: async () => usdSnap(), followsTp: ['usd'], ...o });   // the old Tradepedia path (off live since 15 Dec)
function goldCard(id, dir = 'BUY', act = T(10)) {
  const buy = dir === 'BUY';
  const raw = { uid: `U${id}`, symbol: 'GOLD', timeframe: 'H1', name: 'Breakout', en: 3800, s2: buy ? 3792 : 3808, t1: buy ? 3830 : 3770,
    score: 7, trendQuality: 6, activationDate: act, currentStatus: 'Activated' };
  return { id: `tp-${id}`, source: 'tradepedia', created_at: new Date(U(10, 1)).toISOString(), status: 'skipped', broker_symbol: 'GOLD',
    signal: { symbol: 'GOLD', direction: dir, entry: 3800, sl: raw.s2, tp: raw.t1, target: 't1', provider_id: raw.uid },
    tp_raw: raw, ml: { p: 0.1, rr: 3.75, ev: 0 }, rb: { ev: -1 } };
}

test('a run: three bots (the model and learned-points bots were removed 8 Dec night); the dollar bot reads the desk\'s new signals once; nothing of the desk is written', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  // first run starts the experiment: cards from before it are never picked up
  addCard({ ...goldCard('OLD'), created_at: new Date(U(9)).toISOString() });
  const first = await usdRun({ now: new Date(U(10)) });
  assert.equal(first.signals, 0);

  addCard(goldCard('A1'));                                                         // the dollar fell: a gold buy fits
  addCard({ ...goldCard('B2'), status: 'finished' });                              // the desk saw it after it ended: never traded
  addCard({ ...goldCard('C3'), id: 'ro1-tp-C3' });                                 // a re-opened desk trade: not the bots' business
  const r = await usdRun({ now: new Date(U(10, 5)) });
  assert.equal(r.signals, 1);
  assert.equal(r.opened, 1);

  const s = await experiment.state();
  assert.deepEqual(Object.keys(s.bots).sort(), ['ta', 'ta41', 'usd']);
  assert.equal(s.learners, undefined);
  const p = s.bots.usd.open[0];
  assert.equal(p.opened_at, new Date(U(10)).toISOString());   // at activation
  assert.ok(p.entry > 3800, 'a buy fills one spread above Tradepedia\'s entry');
  assert.ok(p.risk_amount >= 32 && p.risk_amount <= 48, `about 2% of $2,000 (since 18 Dec), got ${p.risk_amount}`);
  assert.equal(s.bots.usd.log[0].act, 'took');
  assert.ok(s.meta.bots_removed && s.meta.bots_removed.bots.join() === 'lp,model');

  // the same card is never judged twice
  const again = await usdRun({ now: new Date(U(10, 20)) });
  assert.equal(again.signals, 0);

  // only exp:* keys were ever written
  assert.deepEqual([...new Set(writes)].filter((k) => !k.startsWith('exp:')), []);
});

test('a trade closes on Tradepedia\'s record, at the moment it happened', async () => {
  const p0 = (await experiment.state()).bots.usd.open[0];
  record.set('UA1', { uid: 'UA1', at: U(11), tfSec: 3600, candles: [[U(10), 3800, 3805, 3790, 3791]],
    raw: { ...goldCard('A1').tp_raw, reachedStopDate: T(10, 40), currentStatus: 'Stop' } });
  const r = await usdRun({ now: new Date(U(11)) });
  assert.equal(r.closed, 1);
  const s = await experiment.state();
  const c = s.bots.usd.closed[0];
  assert.equal(c.exit, 3792);
  assert.equal(c.reason, 'stop-loss');
  assert.equal(c.closed_at, new Date(U(10, 40)).toISOString());
  assert.ok(c.pnl < 0 && Math.abs(c.pnl) <= p0.risk_amount + 0.01, `the planned loss, got ${c.pnl}`);
  assert.equal(s.bots.usd.balance, Math.round((2000 + c.pnl) * 100) / 100);
  assert.equal(s.bots.usd.open.length, 0);
});

test('money freed by a close counts before a later signal is judged, not before an earlier one', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  await usdRun({ now: new Date(U(9, 55)) });
  // more gold buys than the $1,000 account can hold: the risk limits block the rest
  for (let i = 0; i < 40; i++) addCard(goldCard(`M${i}`));
  const r1 = await usdRun({ now: new Date(U(10, 5)) });
  let s = await experiment.state();
  const blocked = s.bots.usd.log.filter((x) => x.act === 'blocked').length;
  assert.ok(r1.opened > 0 && blocked > 0 && r1.opened + blocked === 40, `opened ${r1.opened}, blocked ${blocked}`);

  // M0 hits its stop at 10:40. X activated at 10:30 (still full), Y at 10:50 (after the close)
  record.set('UM0', { uid: 'UM0', at: U(11), tfSec: 3600, candles: [[U(10), 3800, 3805, 3790, 3791]],
    raw: { ...goldCard('M0').tp_raw, reachedStopDate: T(10, 40), currentStatus: 'Stop' } });
  addCard({ ...goldCard('X', 'BUY', T(10, 30)), created_at: new Date(U(10, 31)).toISOString() });
  addCard({ ...goldCard('Y', 'BUY', T(10, 50)), created_at: new Date(U(10, 51)).toISOString() });
  const r2 = await usdRun({ now: new Date(U(11)) });
  assert.equal(r2.closed, 1);
  s = await experiment.state();
  const act = (id) => s.bots.usd.log.find((x) => x.id === `tp-${id}`).act;
  assert.equal(act('X'), 'blocked');
  assert.equal(act('Y'), 'took');
  assert.equal(s.bots.usd.open.length, r1.opened);
});

test('the model bot and the learned-points bot were removed: their open paper trades close once at the last price seen, then nothing reads or writes them', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  // as on the site before the removal: an existing experiment with both bots holding trades
  mem.set(experiment.X.meta, { started_at: new Date(U(8)).toISOString(), bots_started: { usd: new Date(U(8)).toISOString(), ta: new Date(U(8)).toISOString(), ta41: new Date(U(8)).toISOString() } });
  mem.set(experiment.X.bal('lp'), 856.32);
  mem.set(experiment.X.pos('lp'), { 'tp-L': { id: 'tp-L', symbol: 'GOLD', direction: 'SELL', volume: 0.01, entry: 3800, sl: 3808, risk_amount: 8, opened_at: new Date(U(9)).toISOString(), uid: 'UL' } });
  mem.set(experiment.X.bal('model'), 4950.2);
  mem.set(experiment.X.pos('model'), { 'mdl-B': { id: 'mdl-B', symbol: 'GOLD', direction: 'BUY', volume: 0.02, entry: 3800, sl: 3790, risk_amount: 20, spread: 0.35, opened_at: new Date(U(9)).toISOString(), own: { mk: 'GOLD', tf: 60 } } });
  mem.set(experiment.X.snap, { at: new Date(U(9, 45)).toISOString(), marks: { 'tp-L': 3790, 'mdl-B': 3810 } });
  const r = await experiment.run({ now: new Date(U(10)), fetchDetail });
  assert.equal(r.removed.lp.closed, 1); assert.equal(r.removed.model.closed, 1);
  assert.equal(r.removed.lp.balance, 865.97, 'the sell closes one spread above the last price: +$9.65');
  assert.equal(r.removed.model.balance, 4970.2, 'the buy at the last price: +$20');
  assert.equal(mem.get(experiment.X.closed('lp'))[0].reason, 'bot removed');
  assert.equal(mem.get(experiment.X.pos('model'))['mdl-B'], undefined);
  const meta = mem.get(experiment.X.meta);
  assert.deepEqual(meta.bots_removed.bots, ['lp', 'model']);
  // the next run leaves them alone
  writes.length = 0;
  const r2 = await experiment.run({ now: new Date(U(10, 20)), fetchDetail });
  assert.equal(r2.removed, undefined);
  assert.ok(![...new Set(writes)].some((k) => /^exp:(lp|model):/.test(k)), 'nothing of theirs is written again');
  const st = await experiment.state();
  assert.deepEqual(Object.keys(st.bots).sort(), ['ta', 'ta41', 'usd']);
  assert.equal(st.starts.model, undefined);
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
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, dollarLoad: async () => usdSnap(), followsTp: ['usd'] });
  addCard(goldCard('G1', 'BUY'));
  addCard({ ...goldCard('G2', 'SELL'), created_at: new Date(U(10, 2)).toISOString() });
  addCard(card('E1'));
  const r = await experiment.run({ now: new Date(U(10, 5)), fetchDetail, dollarLoad: async () => usdSnap(), followsTp: ['usd'] });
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
  assert.ok(s.meta.bots_started.usd);
  assert.deepEqual([...new Set(writes)].filter((k) => !k.startsWith('exp:')), []);
});

test('no clear link or no dollar move: the dollar bot waits', () => {
  const snap = usdSnap();
  const flat = { ...snap, recent: snap.recent.map(([t]) => [t, 100]) };
  const it = { ...goldCard('G3'), _act: U(10) };
  assert.match(experiment.dollarJudge(it, flat).pass, /hardly moved/);
  const weak = { ...snap, markets: { ...snap.markets, gold: { r30: -0.15, r7: -0.5, beta: -1 } } };   // under 0.2 (since 10 Dec)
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

test('the chart reader finds its own trade on gold, judges each candle once, ignores Tradepedia signals, and Wilder\'s volatility exit closes it in profit', async () => {
  mem.clear(); mem.set(experiment.X.bal('ta'), 5000);   // 23 Dec: at 1% (2% at most) the smallest gold lot needs more than $2,000 here
  writes.length = 0; record = new Map();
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
  assert.equal(p.target, 'volatility', "version 1 exits on Wilder's Volatility System since 9 Dec");
  assert.equal(p.tp, null, 'no fixed target since the 8 Dec upgrade');
  assert.ok(p.sl < last);
  assert.deepEqual([p.own.vol.C, p.own.vol.n, p.own.vol.sl0, p.own.vol.at], [3, 7, p.sl, null]);
  assert.equal(p.own.trail, undefined);
  assert.ok(p.levels && p.levels.invalid < last && p.levels.confirm > last && p.levels.target > p.levels.confirm, "KG's levels: invalidation, confirmation, target");
  assert.ok(Math.abs(p.levels.invalid - p.sl) < 1, 'the stop sits just beyond the invalidation');
  assert.match(p.why, /daily and 4-hour uptrends/);
  assert.match(p.ta.d1, /uptrend/);
  assert.match(p.ta.fibz, /inside the Fibonacci golden zone/);
  assert.ok(p.risk_amount >= 40 && p.risk_amount <= 100, `1% of $5,000 (23 Dec), 2% at most, got ${p.risk_amount}`);
  assert.equal(p.entry, Math.round((last + 0.35) * 100) / 100, 'a buy fills one XM spread above the price');
  assert.ok(!ta.log.some((e) => e.id === 'tp-OWN1'), 'no Tradepedia signal in its log');
  assert.equal(ta.log[0].act, 'took');
  assert.equal(ta.stats.seen, 1);
  assert.ok(!s.bots.usd.log.some((e) => e.id === 'tp-OWN1'), 'since 15 Dec the dollar bot ignores Tradepedia too');
  assert.equal(s.own_rule.trades, 164, 'the test of the rule with the spread limit (8 Dec evening)');
  assert.ok(s.meta.ta_fix && s.meta.ta_fix.maxSpreadOfStop === 0.1 && s.meta.ta_fix.skip41.includes('fx'));
  assert.ok(s.meta.ta41_aplus && s.meta.ta41_aplus.markets.length === 20);
  assert.ok(s.meta.ta_top && s.meta.ta_top.trail.mult === 1.5);
  assert.ok(s.meta.ta_books && s.meta.ta_books.v1.exit === 'volatility' && s.meta.ta_books.v1.C === 3);
  assert.equal(s.books.v1.after.test, 4.21);
  // version 2 took the same trade on its own account, with the trailing stop and the break-even lock
  const p2 = s.bots.ta41.open[0];
  assert.equal(p2.target, 'trailing');
  assert.deepEqual([p2.own.trail.mult, p2.own.trail.act, p2.own.trail.sl0, p2.own.trail.be], [1.5, 1, p2.sl, true]);

  assert.ok(s.meta.ta_settle && s.meta.ta_settle.wait_min === 15);
  // the next run: the same candle is not judged again, no second trade
  const r2 = await experiment.run({ now: new Date(U(10, 35)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r2.own_checked, 0);
  assert.equal((await experiment.state()).bots.ta.open.length, 1);

  // the price climbs for two and a half hours (five-minute bars after the trade opened; Yahoo's hourly bars follow them):
  // after each closed 1-hour candle the volatility exit moves to the best close minus 3 x the chart's 7-candle Wilder ATR
  const hourlyOf = (five) => { const h = new Map(); for (const [t, o, hi, lo, c] of five) { const k = Math.floor(t / HOUR) * HOUR, b = h.get(k);
    h.set(k, b ? [k, b[1], Math.max(b[2], hi), Math.min(b[3], lo), c] : [k, o, hi, lo, c]); } return [...h.values()]; };
  const base = feeds['GC=F'].hourly.slice(0, -1);
  const five = Array.from({ length: 32 }, (_, k) => { const o = last + k * 6; return [U(10, 20) + k * 300000, o, o + 6.5, o - 0.5, o + 6]; });
  feeds['GC=F'].five = five;
  feeds['GC=F'].hourly = [...base, ...hourlyOf(five)];
  feeds['GC=F'].price = last + 192;
  await experiment.run({ now: new Date(U(13)), fetchDetail, fetchChart: yahoo(feeds) });
  s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 1, 'still open: it lets the profit run');
  const moved = s.bots.ta.open[0];
  // 16 Dec: step lock from +2R (own.step): the stop moved to a whole number of stop distances in profit, 1 behind the best
  const side = moved.direction === 'BUY' ? 1 : -1, sd = Math.abs(moved.entry - moved.own.vol.sl0), lockedR = side * (moved.sl - moved.entry) / sd;
  assert.equal(moved.own.step, true);
  assert.ok(lockedR >= 1 && Math.abs(lockedR - Math.round(lockedR)) < 1e-6, `the step lock holds a whole number of stop distances (${lockedR})`);
  assert.ok(side * (feeds['GC=F'].price - moved.sl) > 0, 'the locked stop is behind the price');
  const cs = own.resample(feeds['GC=F'].hourly, 60), a7 = own.atrWilder(cs, 7), q12 = cs.findIndex((c) => c[0] === U(12));
  assert.equal(moved.own.vol.at, Number((cs[q12][4] - 3 * a7[q12]).toPrecision(8)), 'the 13:00 close minus 3 x ATR(7)');
  assert.ok(moved.own.vol.at > p.entry, 'the exit level is now in profit');
  // then the price turns: the 13:00-14:00 candle closes below the exit level, which closes the trade at that close
  const top = five[31][4];
  const fall = Array.from({ length: 12 }, (_, k) => { const o = top - k * 10; return [U(13) + k * 300000, o, o + 0.5, o - 10.5, o - 10]; });
  feeds['GC=F'].five = [...five, ...fall];
  feeds['GC=F'].hourly = [...base, ...hourlyOf([...five, ...fall])];
  feeds['GC=F'].price = top - 120;
  await experiment.run({ now: new Date(U(14)), fetchDetail, fetchChart: yahoo(feeds) });
  s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 0);
  const done = s.bots.ta.closed[0];
  // 16 Dec: the step lock is hit on the way down before a candle closes through Wilder's level: out at the locked stop,
  // more than the volatility exit's close (top - 120) would have kept
  assert.equal(done.reason, 'trailing-stop');
  assert.ok(done.exit >= moved.sl, 'at the locked stop (or a higher one)');
  assert.ok(done.exit > top - 120, 'keeps more than the old exit at the candle close');
  const want = Math.round((done.exit - p.entry) * 100 * p.volume * 100) / 100;
  assert.equal(done.pnl, want);
  assert.ok(done.pnl > 0);
  assert.equal(s.bots.ta.balance, Math.round((5000 + want) * 100) / 100);
});

test("version 1's volatility exit acts on closes only and moves one way; version 2 locks break-even after the spread at +1R", () => {
  // twenty quiet hours (true range 2: ATR(7) = 2), then a buy at 100 with its wave-count stop at 90
  const hist = Array.from({ length: 20 }, (_, k) => [U(10) - (20 - k) * HOUR, 100, 101, 99, 100]);
  const up = [[U(10), 100, 102, 100, 101], [U(11), 101, 104, 102, 103], [U(12), 103, 106, 104, 105]];
  const p = { direction: 'BUY', entry: 100, sl: 90, tp: null, spread: 0, opened_at: new Date(U(10)).toISOString(), own: { mk: 'GOLD', tf: 60, vol: { C: 3, n: 7, sl0: 90 } } };
  const open = own.walk(p, { hourly: [...hist, ...up], five: [], price: 105 }, U(13));
  // closes 101, 103, 105 with ATR 2, 2.142857, 2.265306: the level 95, 96.571429, 98.204082
  assert.equal(open.sl, 90);
  assert.equal(open.vstop, 98.204082);
  // a candle whose low goes below the level but closes above it does not close the trade
  const dip = [U(13), 105, 105, 97, 98.5];
  assert.equal(own.walk(p, { hourly: [...hist, ...up, dip], five: [], price: 98.5 }, U(14)).exit, undefined);
  const brk = [U(13), 105, 105, 97, 97.5];
  assert.deepEqual(own.walk(p, { hourly: [...hist, ...up, brk], five: [], price: 97.5 }, U(14)).exit, { price: 97.5, reason: 'volatility-stop', at: U(14) });
  // the wave-count stop is still checked on every bar
  const crash = [U(13), 105, 105, 89, 92];
  assert.equal(own.walk(p, { hourly: [...hist, ...up, crash], five: [], price: 92 }, U(14)).exit.reason, 'stop-loss');

  // version 2: a buy filled at 100 (stop 95, trail 1.5 x 10 so the trail stays below break-even): up to 105.5, back to 99
  const tr = { mult: 1.5, act: 1, atr: 10, sl0: 95, be: true };
  const b = { direction: 'BUY', entry: 100, sl: 95, tp: null, spread: 0.35, opened_at: new Date(U(10)).toISOString(), own: { mk: 'GOLD', tf: 60, trail: tr } };
  const five = [[U(10, 5), 100, 105.5, 99.8, 105], [U(10, 10), 105, 105, 99, 99.2]];
  assert.deepEqual(own.walk(b, { hourly: [], five, price: 99.2 }, U(11)).exit, { price: 100, reason: 'break-even', at: U(10, 15) });
  assert.deepEqual(own.walk(b, { hourly: [], five: five.slice(0, 1), price: 105 }, U(10, 10)), { sl: 100 }, 'saved as the new stop');
  // a sell sold at 100 closes one spread above the level: break-even is 99.65
  const s = { ...b, direction: 'SELL', sl: 105, own: { ...b.own, trail: { ...tr, sl0: 105 } } };
  const fiveS = [[U(10, 5), 100, 100.2, 94.5, 95], [U(10, 10), 95, 101, 95, 100.8]];
  assert.deepEqual(own.walk(s, { hourly: [], five: fiveS, price: 100.8 }, U(11)).exit, { price: 100, reason: 'break-even', at: U(10, 15) });
  // without the lock (trades opened before 9 Dec) the same path goes back to the first stop
  const old = { ...b, own: { ...b.own, trail: { ...tr, be: undefined } } };
  assert.equal(own.walk(old, { hourly: [], five: [...five, [U(10, 15), 99, 99, 94, 94.5]], price: 94.5 }, U(11)).exit.reason, 'stop-loss');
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

// ---- 7 Dec night: sells sized with the spread ----
test('a sell is sized with the spread it pays at the stop; a buy and the chart reader\'s sizing are unchanged', () => {
  const acct = { balance: 1000, positions: [] }, now = new Date(U(10));
  const sell = { sym: 'GOLD', direction: 'SELL', en: 3800, sl: 3808, tp: 3770, spread: 0.35, rules: experiment.RULES_1PCT };   // at 1% (the bots risk 2% since 17 Dec)
  const a = experiment.sizeCore(acct, {}, sell, now), b = experiment.sizeCore(acct, {}, { ...sell, sellSpreadInRisk: false }, now);
  assert.ok(a.ok && b.ok);
  assert.equal(a.volume, b.volume);
  assert.ok(Math.abs(a.riskAmount - b.riskAmount - 0.35 * 100 * a.volume) < 1e-6, `the spread is now part of the risk: ${a.riskAmount} vs ${b.riskAmount}`);
  const buy = { sym: 'GOLD', direction: 'BUY', en: 3800, sl: 3792, tp: 3830, spread: 0.35 };
  assert.equal(experiment.sizeCore(acct, {}, buy, now).riskAmount, experiment.sizeCore(acct, {}, { ...buy, sellSpreadInRisk: false }, now).riskAmount);
});

const ownmodel = require('./ownmodel');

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
  mem.clear(); mem.set(experiment.X.bal('ta'), 5000);   // 23 Dec: at 1% (2% at most) the smallest gold lot needs more than $2,000 here
  writes.length = 0; record = new Map();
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

test('the chart reader waits 15 minutes after a candle closes (Yahoo\'s futures prices run about 10 minutes late) and judge it once, up to 45 minutes', async () => {
  mem.clear(); mem.set(experiment.X.bal('ta'), 5000);   // 23 Dec: at 1% (2% at most) the smallest gold lot needs more than $2,000 here
  writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  const r1 = await experiment.run({ now: new Date(U(10, 5)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r1.own_checked, 0, 'too early at 10:05');
  const r2 = await experiment.run({ now: new Date(U(10, 20)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r2.own_checked, 1);
  const r3 = await experiment.run({ now: new Date(U(10, 40)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r3.own_checked, 0, 'judged once');
  const s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 1);
});

test('a candle first seen more than 45 minutes after its close is too late for the chart reader', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  const { candles } = wave2Candles(HOUR, 2900, 1, 60);
  const last = candles[candles.length - 1][4];
  const feeds = goldFeeds(candles, last);
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail, fetchChart: yahoo({}) });
  const r = await experiment.run({ now: new Date(U(10, 50)), fetchDetail, fetchChart: yahoo(feeds) });
  assert.equal(r.own_checked, 0);
  const s = await experiment.state();
  assert.equal(s.bots.ta.open.length, 0);
});

// ---- 8 Dec: version 2 of the chart reader ("ta41"): the same rule on all 41 markets of api/_lib/universe41.js ----
test('version 2 takes the same gold trade as version 1 on its own $2,000, and an A+ US stock on its half-past-the-hour candles that version 1 never trades', async () => {
  mem.clear(); mem.set(experiment.X.bal('ta'), 5000);   // 23 Dec: at 1% (2% at most) the smallest gold lot needs more than $2,000 here
  writes.length = 0; record = new Map();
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
  assert.equal(s.starts.ta41, 2000);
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
  assert.ok(ts.risk_amount >= 32 && ts.risk_amount <= 48, `2% of $2,000 (since 18 Dec), got ${ts.risk_amount}`);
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

// ---- the scalper (10 Dec) ----------------------------------------------------------------------------------------
const scalper = require('./scalper');
// 5-minute gold candles: flat at 100, a fall to ~90, a tiny doji at the low at 10:00-10:05 UTC (a buy: below the
// 200-candle average, lowest of 24, three falling candles before it), then a rise that reaches the target.
function scalpSeries() {
  const M5 = 300000, end = Date.UTC(2026, 11, 7, 10, 0), k = [];   // Monday; the doji starts at 10:00
  const n0 = 230, fall = 30;
  let t = end - (n0 + fall) * M5, c = 100;
  for (let q = 0; q < n0; q++, t += M5) k.push([t, 100, 100.5, 99.5, 100]);
  for (let q = 0; q < fall; q++, t += M5) { const o = c; c = +(o - 0.33).toFixed(2); k.push([t, o, o + 0.1, +(c - 0.1).toFixed(2), c]); }
  k.push([t, c, c + 0.04, c - 0.16, c + 0.01]); t += M5;           // the doji (range 0.2, body 0.01) at the 24-candle low
  for (let q = 0; q < 6; q++, t += M5) { const o = k[k.length - 1][4]; k.push([t, o, o + 1.6, o - 0.05, o + 1.5]); }   // back up to the day's average
  return k;
}
test('the scalper finds a short candle at a 12-candle low below the 200-candle average, and its exit', () => {
  const k = scalpSeries(), ind = scalper.indicators(k), i = 260;
  assert.equal(new Date(k[i][0]).toISOString().slice(11, 16), '10:00');
  const j = scalper.judge(k, ind, i);
  assert.ok(j, 'a setup');
  assert.equal(j.side, 'BUY');
  assert.equal(j.en, k[i + 1][1], 'entry at the next candle\'s open');
  assert.ok(Math.abs(j.sl - (k[i][3] - 0.05 * ind.atr[i])) < 1e-9, 'stop 0.05 ATR below the low');
  assert.ok(Math.abs(j.tp - ind.dav[i]) < 1e-9 && j.tp > j.en, 'target: the day\'s average, above the entry');
  assert.equal(j.exit, 'dav');
  assert.equal(scalper.judge(k, ind, i - 1), null, 'a falling candle is not a setup');
  const ex = scalper.exitOf({ direction: 'BUY', opened_at: new Date(j.entryAt).toISOString(), sl: j.sl, tp: j.tp, exit: 'dav', entry: j.en }, k);
  assert.equal(ex.reason, 'target');
  const q = k.findIndex((b) => b[0] + 300000 === ex.at);
  assert.ok(Math.abs(ex.price - scalper.dayAverage(k)[q - 1]) < 1e-9, 'closed at the day\'s average known when that candle opened');
  // a trade opened before the switch keeps its fixed target
  const old = scalper.exitOf({ direction: 'BUY', opened_at: new Date(j.entryAt).toISOString(), sl: j.sl, tp: j.en + 0.5, entry: j.en }, k);
  assert.equal(old.price, j.en + 0.5);
  // in the rollover hours (20:30-23:30 UTC) the same candle is not taken
  const late = k.map((b) => [b[0] + 11 * 3600000, ...b.slice(1)]);
  assert.equal(scalper.judge(late, scalper.indicators(late), i), null);
});

test('14 Dec: the scalper is removed: its open trades close once at the last price seen, it takes no new trades', async () => {
  for (const key of [...mem.keys()]) if (/^exp:/.test(key)) mem.delete(key);
  const meta = { started_at: '2026-12-06T14:30:38.000Z', bots_removed: { at: '2026-12-08T22:00:00.000Z', bots: ['lp', 'model'] }, bots_started: { usd: '2026-12-07T05:47:46.940Z', ta: '2026-12-07T05:59:47.904Z', ta41: '2026-12-08T07:40:38.000Z', sc: '2026-12-10T10:00:00.000Z' } };
  mem.set(experiment.X.meta, meta);
  mem.set(experiment.X.bal('sc'), 4583);
  const p = { id: 'sc-GOLD-1', symbol: 'GOLD', direction: 'BUY', volume: 0.01, entry: 4000, sl: 3990, spread: 0.3, risk_amount: 10, opened_at: '2026-12-14T09:00:00.000Z', sc: { mk: 'GOLD' } };
  mem.set(experiment.X.pos('sc'), { [p.id]: p });
  mem.set(experiment.X.snap, { at: '2026-12-14T09:58:00.000Z', marks: { [p.id]: 4005 } });
  const r = await experiment.run({ now: new Date('2026-12-14T10:00:00.000Z'), fetchDetail });
  assert.ok(!r.scalper, 'no scalper step');
  assert.deepEqual(r.removed, { sc: { closed: 1, balance: 4588 }, usd: { closed: 0, balance: 2000 } });   // 21 Dec: the dollar bot's stop runs once too
  assert.equal(mem.get(experiment.X.bal('sc')), 4588);   // +$5: 0.01 lot of gold x $5
  const c = mem.get(experiment.X.closed('sc'))[0];
  assert.equal(c.reason, 'bot removed'); assert.equal(c.exit, 4005); assert.equal(c.pnl, 5);
  assert.ok(!Object.keys(mem.get(experiment.X.pos('sc')) || {}).length, 'nothing open');
  assert.ok(mem.get(experiment.X.meta).sc_removed, 'done once');
  const r2 = await experiment.run({ now: new Date('2026-12-14T10:15:00.000Z'), fetchDetail });
  assert.ok(!r2.removed, 'not again');
  assert.equal(mem.get(experiment.X.closed('sc')).length, 1);
  const st = await experiment.state();
  assert.deepEqual(Object.keys(st.bots).sort(), ['ta', 'ta41', 'usd']);
});

// ---- the scalper's second rule, the colour fade (11 Dec) ---------------------------------------------------------
function colourSeries() {
  const M5 = 300000, end = Date.UTC(2026, 11, 7, 10, 0), k = [];   // Monday; the tiny green candle starts at 10:00
  let t = end - 260 * M5, c = 100;
  for (let q = 0; q < 230; q++, t += M5) k.push([t, 100, 100.2, 99.8, 100]);
  for (let q = 0; q < 30; q++, t += M5) { const o = c; c = +(o + 0.3).toFixed(2); k.push([t, o, +(c + 0.05).toFixed(2), +(o - 0.05).toFixed(2), c]); }
  k.push([t, c, c + 0.1, c - 0.02, c + 0.08]); t += M5;           // tiny green: range 0.12, body 0.08, wicks 0.02
  for (let q = 0; q < 8; q++, t += M5) { const o = k[k.length - 1][4]; k.push([t, o, o + 0.05, o - 0.15, o - 0.1]); }
  return k;
}
test('the colour fade: a tiny green candle after a rise is sold, stop 0.5 ATR, out after 6 candles', () => {
  const k = colourSeries(), ind = scalper.indicators(k), i = 260;
  assert.equal(new Date(k[i][0]).toISOString().slice(11, 16), '10:00');
  assert.equal(scalper.judge(k, ind, i), null, 'the first rule does not take it');
  const j = scalper.judgeB(k, ind, i);
  assert.ok(j, 'a setup');
  assert.equal(j.side, 'SELL');
  assert.equal(j.exit, 'colour');
  assert.equal(j.tp, null);
  assert.equal(j.en, k[i + 1][1]);
  assert.ok(Math.abs(j.sl - (j.en + 0.5 * ind.atr[i - 1])) < 1e-9, 'stop 0.5 ATR above the entry');
  assert.equal(scalper.judgeB(k, ind, i - 1), null, 'a rising candle with a normal range is not a setup');
  const ex = scalper.exitOf({ direction: 'SELL', opened_at: new Date(j.entryAt).toISOString(), sl: j.sl, tp: null, exit: 'colour', entry: j.en }, k);
  assert.equal(ex.reason, 'time-limit');
  assert.equal(ex.price, k[i + 6][4], 'closed at the 6th candle\'s close');
  const late = k.map((b) => [b[0] + 11 * 3600000, ...b.slice(1)]);
  assert.equal(scalper.judgeB(late, scalper.indicators(late), i), null, 'not in the rollover hours');
});

// ---- the daily target (10 Dec, user: "make it take 20 a day ... check before day close their trades = 20") ----------
const quota = require('./quota');
test('the daily target: 20 trades by 20:30 UTC, on schedule through the day, weekdays only', () => {
  const at = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);       // 7 Dec 2026 = Monday
  assert.equal(quota.due(at(7, 0)), Math.floor(20 * 60 / 1230), 'one hour of lead at midnight');
  assert.equal(quota.due(at(7, 10)), Math.floor(20 * 660 / 1230));
  assert.equal(quota.due(at(7, 19, 30)), 20);
  assert.equal(quota.due(at(7, 20, 30)), null, 'after the close: nothing more');
  assert.equal(quota.due(at(12, 10)), null, 'Saturday');
  assert.equal(quota.due(at(13, 10)), null, 'Sunday');
  assert.equal(quota.need(3, at(7, 10)), Math.floor(20 * 660 / 1230) - 3);
  assert.equal(quota.need(30, at(7, 10)), 0);
  assert.ok(quota.isFinal(at(7, 20, 5)) && !quota.isFinal(at(7, 19, 55)));
  assert.equal(quota.need(12, at(7, 20, 15)), 8, 'the final check: up to 20');
  const r = quota.fresh({ day: quota.dayOf(at(7, 9)), own: 4, extra: 2 }, at(7, 15));
  assert.deepEqual(r, { day: quota.dayOf(at(7, 9)), own: 4, extra: 2 });
  assert.deepEqual(quota.fresh(r, at(8, 1)), { day: quota.dayOf(at(8, 1)), own: 0, extra: 0 }, 'a new day starts at 0');
  assert.deepEqual(quota.rank([{ score: 1, t: 1, mk: 'A' }, { score: 5, t: 2, mk: 'B' }, { score: 5, t: 1, mk: 'C' }]).map((c) => c.mk), ['C', 'B', 'A']);
});



test('15 Dec: no experiment bot follows Tradepedia; the dollar bot\'s open Tradepedia trades close once ("Tradepedia removed"), its own trades stay', async () => {
  mem.clear(); writes.length = 0; record = new Map();
  assert.deepEqual(experiment.FOLLOWS_TP, []);
  // an open Tradepedia trade and an own trade, as left by the old code
  const tpP = { id: 'tp-OLD1', symbol: 'GOLD', direction: 'BUY', volume: 0.01, entry: 2000, sl: 1990, risk_amount: 10, opened_at: new Date(U(8)).toISOString(), uid: 'OLD1' };
  const ownP = { id: 'usd-GOLD-H1-1', symbol: 'GOLD', direction: 'BUY', volume: 0.01, entry: 2000, sl: 1990, risk_amount: 10, opened_at: new Date(U(8)).toISOString(), own: { mk: 'GOLD', tf: 60, candle: new Date(U(7)).toISOString() } };
  await experiment.run({ now: new Date(U(9, 55)), fetchDetail });   // starts the experiment
  const db = redis;
  await db.hset('exp:usd:pos', { [tpP.id]: tpP, [ownP.id]: ownP });
  await db.set('exp:snap', { ...((await db.get('exp:snap')) || {}), marks: { 'tp-OLD1': 2005 } });
  const m0 = await db.get('exp:meta'); delete m0.usd_tp_off; await db.set('exp:meta', m0);
  addCard(goldCard('NEW1', 'BUY', T(10)));                         // a fresh gold buy the dollar agrees with
  await experiment.run({ now: new Date(U(10, 5)), fetchDetail, dollarLoad: async () => usdSnap() });
  const s = await experiment.state();
  assert.ok(!s.bots.usd.open.some((p) => p.id === 'tp-OLD1'), 'the Tradepedia trade is closed');
  assert.ok(s.bots.usd.open.some((p) => p.id === ownP.id), 'its own trade stays open');
  const c = s.bots.usd.closed.find((p) => p.id === 'tp-OLD1');
  assert.equal(c.reason, 'Tradepedia removed');
  assert.equal(c.pnl, 5);
  for (const b of ['usd', 'ta', 'ta41']) assert.ok(!s.bots[b].open.some((p) => p.id === 'tp-NEW1') && !s.bots[b].log.some((e) => e.id === 'tp-NEW1'), `${b} ignores Tradepedia`);
  assert.ok(s.meta.usd_tp_off && s.meta.usd_tp_off.usd.closed === 1);
});

test('21 Dec: the dollar bot is stopped: its open trades close once at the last price seen', async () => {
  for (const key of [...mem.keys()]) if (/^exp:/.test(key)) mem.delete(key);
  mem.set(experiment.X.meta, { started_at: '2026-12-06T14:30:38.000Z', bots_removed: { at: '2026-12-08T22:00:00.000Z', bots: ['lp', 'model'] }, sc_removed: { at: '2026-12-14T10:00:00.000Z', bots: ['sc'] },
    usd_tp_off: { at: '2026-12-15T10:00:00.000Z', bots: ['usd'] }, bots_started: { usd: '2026-12-07T05:47:46.940Z', ta: '2026-12-07T05:59:47.904Z', ta41: '2026-12-08T07:40:38.000Z' } });
  const p = { id: 'usd-GOLD-H1-1', symbol: 'GOLD', direction: 'SELL', volume: 0.01, entry: 4000, sl: 4010, spread: 0.3, risk_amount: 10, opened_at: '2026-12-21T09:00:00.000Z', own: true, x: { mk: 'GOLD' } };
  mem.set(experiment.X.bal('usd'), 2000);
  mem.set(experiment.X.pos('usd'), { [p.id]: p });
  mem.set(experiment.X.snap, { at: '2026-12-21T09:58:00.000Z', marks: { [p.id]: 3995 } });
  const r = await experiment.run({ now: new Date('2026-12-21T10:00:00.000Z'), fetchDetail });
  assert.deepEqual(r.removed, { usd: { closed: 1, balance: 2004.7 } });   // sold 4000, closed at 3995 + 0.3 spread: +$4.70
  assert.equal(Object.keys(mem.get(experiment.X.pos('usd')) || {}).length, 0);
  assert.equal(mem.get(experiment.X.closed('usd'))[0].reason, 'bot stopped');
  const r2 = await experiment.run({ now: new Date('2026-12-21T11:00:00.000Z'), fetchDetail });
  assert.ok(!r2.removed, 'closes only once');
  assert.ok(experiment.STOPPED.includes('usd'));
});

// ---- 23 Dec: Chart reader 5's middle ground: own setups 1%, the Superbot's pullback orders 0.5%, no extra trades ----
const PB_FROM = U(9);
function pbScene(bars, o = {}) {
  for (const key of [...mem.keys()]) if (/^(exp|xv):/.test(key)) mem.delete(key);
  mem.set(experiment.X.meta, { started_at: '2026-12-01T00:00:00.000Z', ta_mid: { from: new Date(PB_FROM).toISOString() } });
  mem.set(experiment.X.bal('ta'), 5000);
  const t = U(9);   // the large candle 09:00-10:00: 3780 -> 3820, limit 3800, stop 3778
  mem.set('xv:sb:pend', { 'sb-pb-GOLD-1': { mk: 'GOLD', side: 'BUY', s: 1, t, o: 3780, h: 3820, l: 3780, c: 3820, atr: 13, big: 3.08, risk: 0.375, limit: 3800, stop: 3778, until: t + 13 * HOUR, why: 'a 3.08x candle up', ...o } });
  const hist = Array.from({ length: 200 }, (_, k) => [t - (200 - k) * HOUR, 3780, 3786, 3774, 3780]);
  const all = [...hist, [t, 3780, 3820, 3780, 3820], ...bars];
  return yahoo({ 'GC=F': { hourly: all, price: all[all.length - 1][4] } });
}
const taState = async () => (await experiment.state()).bots.ta;
test('23 Dec: Chart reader 5 fills the pullback order once at 0.5% risk, with its own exit; the evening close leaves it alone', async () => {
  let fc = pbScene([[U(10), 3820, 3822, 3810, 3812]]);
  await experiment.run({ now: new Date(U(11, 20)), fetchDetail, fetchChart: fc });
  assert.equal((await taState()).open.length, 0, 'waiting');
  mem.delete('xv:sb:pend');   // the Superbot drops its own copy: Chart reader 5 follows on
  const bars = [[U(10), 3820, 3822, 3810, 3812], [U(11), 3812, 3813, 3798, 3806]];
  fc = async (sym, i) => (await yahoo({ 'GC=F': { hourly: [...Array.from({ length: 200 }, (_, k) => [U(9) - (200 - k) * HOUR, 3780, 3786, 3774, 3780]), [U(9), 3780, 3820, 3780, 3820], ...bars], price: bars[bars.length - 1][4] } })(sym, i));
  await experiment.run({ now: new Date(U(12, 20)), fetchDetail, fetchChart: fc });
  let ta = await taState();
  assert.equal(ta.open.length, 1);
  const p = ta.open[0];
  assert.ok(p.own.pb && !p.extra && p.own.step && p.own.vol.sl0 === 3778);
  assert.equal(p.entry, 3800);
  assert.ok(p.risk_amount > 0 && p.risk_amount <= 50, `0.5% of $5,000, 1% at most: ${p.risk_amount}`);
  bars.push([U(12), 3806, 3812, 3804, 3811], [U(13), 3811, 3812, 3806, 3810], [U(14), 3810, 3812, 3806, 3810], [U(15), 3810, 3812, 3806, 3810], [U(16), 3810, 3812, 3806, 3810]);
  await experiment.run({ now: new Date(U(17, 5)), fetchDetail, fetchChart: fc });
  ta = await taState();
  assert.equal(ta.open.length, 1, 'in profit at 10 pm PKT, still open');
  assert.equal(ta.open[0].sl, 3778, 'its stop is not moved either');
});
test('23 Dec: a pullback order that reaches its stop in the hour it fills is one booked loss, never an open trade', async () => {
  const fc = pbScene([[U(10), 3820, 3822, 3770, 3775]]);
  await experiment.run({ now: new Date(U(11, 20)), fetchDetail, fetchChart: fc });
  await experiment.run({ now: new Date(U(11, 35)), fetchDetail, fetchChart: fc });
  const ta = await taState();
  assert.equal(ta.open.length, 0);
  const c = ta.closed.filter((x) => x.own && x.own.pb);
  assert.equal(c.length, 1);
  assert.equal(c[0].reason, 'stop-loss');
  assert.equal(ta.balance, Math.round((5000 + c[0].pnl) * 100) / 100);
  assert.ok(c[0].pnl < 0);
});
test('23 Dec: orders from before the change are not taken; an order that never fills is cancelled; no extra trades', async () => {
  let fc = pbScene([[U(10), 3820, 3822, 3770, 3775]], { t: U(7) });
  await experiment.run({ now: new Date(U(11, 20)), fetchDetail, fetchChart: fc });
  assert.equal((await taState()).closed.length, 0, 'older than the change');
  fc = pbScene(Array.from({ length: 13 }, (_, k) => [U(10 + k), 3820, 3822, 3815, 3820]));
  await experiment.run({ now: new Date(U(11, 20)), fetchDetail, fetchChart: fc });
  await experiment.run({ now: new Date(U(23, 20)), fetchDetail, fetchChart: fc });
  const s = await experiment.state();
  assert.equal(s.bots.ta.open.filter((p) => p.own.pb).length, 0);
  assert.ok(s.bots.ta.log.some((e) => /order cancelled/.test(e.why || '')));
  assert.ok(experiment.NO_EXTRAS.includes('ta') && !s.quota.bots.ta && s.quota.bots.ta41);
  assert.ok(![...s.bots.ta.open, ...s.bots.ta.closed].some((p) => p.extra));
});
