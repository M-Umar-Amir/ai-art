// node --test api/_lib/manual.test.js — Chart reader 5 V3 by hand (13 Dec 2026): move the stop, take half now, activate a
// skipped setup; the test question with Yes / No; trade chart candles. In-memory Redis, stand-in prices.
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const zget = (k) => mem.get(k) || [];
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  mget: async (...ks) => ks.flat().map((k) => clone(mem.get(k)) ?? null),
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hset: async (k, obj) => { const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hget: async (k, f) => { const h = mem.get(k); return h && f in h ? clone(h[f]) : null; },
  hincrby: async (k, f, by) => { const h = mem.get(k) || {}; h[f] = Number(h[f] || 0) + by; mem.set(k, h); return h[f]; },
  expire: async () => 1,
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  ltrim: async (k, a, b) => { mem.set(k, (mem.get(k) || []).slice(a, b + 1)); return 'OK'; },
  zadd: async (k, ...ms) => { const z = zget(k).filter((x) => !ms.some((m) => m.member === x.member)); z.push(...ms); mem.set(k, z); return ms.length; },
  zrange: async (k, min, max, o = {}) => {
    const z = [...zget(k)].sort((a, b) => a.score - b.score);
    if (!o.byScore) return z.map((x) => x.member);
    const hi = max === '+inf' ? Infinity : Number(max);
    return z.filter((x) => x.score >= Number(min) && x.score <= hi).map((x) => x.member);
  },
  zmscore: async (k, ms) => ms.map((m) => { const x = zget(k).find((y) => y.member === m); return x ? x.score : null; }),
  zremrangebyscore: async (k, a, b) => { const z = zget(k); mem.set(k, z.filter((x) => x.score < a || x.score > b)); return 0; },
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
const versions = require('./versions');
const { K } = store;
const HOUR = 3600000;
const U = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
const T = (d, h, m = 0) => `2026.12.${String(d).padStart(2, '0')} ${String(h + 2).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;   // Tradepedia server time (+2)
const offline = async () => { throw new Error('offline'); };

const ask = require('./ask');
const tradechart = require('./tradechart');

const OPEN = U(10, 10);
function gold(over = {}) {
  return { id: 'c5v3-GOLD-H1-x', symbol: 'GOLD', market: 'Gold', direction: 'BUY', volume: 0.04, vol0: 0.04, entry: 3800, sl: 3790, tp: null,
    risk_amount: 40, risk0: 40, opened_at: new Date(OPEN).toISOString(), tf: 'H1', spread: 0,
    x: { mk: 'GOLD', yahoo: 'GC=F', tf: 60, off: 0, exit: 'trailbe', runner: 'trail', be: '1R', sl0: 3790, atr: 5, takes: [], deadline: OPEN + 48 * HOUR, fib: [] }, ...over };
}
const priced = (price) => async () => ({ price, candles: [] });

test('move the stop: must sit on the losing side of the price; the walk then keeps your stop (no trail / break-even)', async () => {
  mem.clear();
  mem.set('xv:c5v3:pos', { 'c5v3-GOLD-H1-x': gold() });
  assert.match((await versions.moveStop('c5v3', 'c5v3-GOLD-H1-x', 3830, { fetchChart: priced(3820) })).error, /below today's price/);
  assert.match((await versions.moveStop('c5v2', 'c5v3-GOLD-H1-x', 3795, { fetchChart: priced(3820) })).error, /only Chart reader 5 V3/);
  const r = await versions.moveStop('c5v3', 'c5v3-GOLD-H1-x', 3805, { fetchChart: priced(3820), nowMs: OPEN + 2 * HOUR });
  assert.equal(r.ok, true); assert.equal(r.sl, 3805); assert.equal(r.locked, true);
  const p = mem.get('xv:c5v3:pos')['c5v3-GOLD-H1-x'];
  assert.equal(p.sl, 3805); assert.equal(p.x.slMan.px, 3805);
  assert.equal(mem.get('xv:c5v3:log')[0].act, 'stop-moved');
  // the walk: before the change the old stop applies; after it, yours; the 1R break-even / trail no longer move it
  const bars = [[OPEN, 3812, 3799, 3810, HOUR], [OPEN + HOUR, 3830, 3809, 3825, HOUR], [OPEN + 2 * HOUR, 3826, 3806, 3807, HOUR]];
  const w = versions.walkX(p, bars, null, OPEN + 3 * HOUR);
  assert.equal(w.exit, null); assert.equal(w.sl, 3805);
  const w2 = versions.walkX(p, [...bars, [OPEN + 3 * HOUR, 3808, 3804, 3806, HOUR]], null, OPEN + 4 * HOUR);
  assert.equal(w2.exit.reason, 'your-stop'); assert.equal(w2.exit.price, 3805);
  // with no bar after the change yet, the walk reports your stop (the page shows it at once)
  assert.equal(versions.walkX(p, bars.slice(0, 2), null, OPEN + 2 * HOUR).sl, 3805);
});

test('take profit now: half the lots booked at today\'s price, the rest stays open; 0.01 lot cannot be split', async () => {
  mem.clear();
  mem.set('xv:c5v3:pos', { 'c5v3-GOLD-H1-x': gold() });
  const r = await versions.takeHalf('c5v3', 'c5v3-GOLD-H1-x', { fetchChart: priced(3830), nowMs: OPEN + HOUR });
  assert.equal(r.ok, true); assert.equal(r.volume, 0.02); assert.equal(r.left, 0.02); assert.equal(r.pnl, 60);
  assert.equal(mem.get('xv:c5v3:balance'), 60);   // incrbyfloat on an empty key (the real balance starts at 5,000)
  assert.equal(mem.get('xv:c5v3:pos')['c5v3-GOLD-H1-x'].volume, 0.02);
  const c = mem.get('xv:c5v3:closed')[0];
  assert.equal(c.part, true); assert.equal(c.reason, 'half taken by you'); assert.equal(c.volume, 0.02);
  mem.set('xv:c5v3:pos', { 'c5v3-GOLD-H1-x': gold({ volume: 0.01, vol0: 0.01 }) });
  assert.match((await versions.takeHalf('c5v3', 'c5v3-GOLD-H1-x', { fetchChart: priced(3830) })).error, /cannot be split/);
});

test('activate: a skipped setup of the last day opens at today\'s price with the market\'s risk; not twice, not when old', async () => {
  mem.clear();
  const now = U(11, 15, 20), at = new Date(U(11, 15)).toISOString();
  mem.set('xv:c5v3:log', [
    { id: 'c5v3-GOLD-H1-' + U(11, 15), at, sym: 'GOLD', market: 'Gold', side: 'BUY', tf: 'H1', act: 'passed', why: 'the last candle is against it' },
    { id: 'c5v3-SILVER-H1-1', at: new Date(U(9, 15)).toISOString(), market: 'Silver', side: 'SELL', tf: 'H1', act: 'passed', why: 'x' },
    { id: 'c5v3-OIL-H1-2', at, market: 'Oil', side: null, tf: 'H1', act: 'passed', why: 'no clear trend' },
  ]);
  // 200 rising hourly bars (range 4): the stop is 1.5 average candles under the price unless the wave count gives one
  const bars = [];
  for (let i = 200; i >= 1; i--) { const b = 3700 + (200 - i) * 0.5; bars.push({ t: U(11, 15) - i * HOUR, o: b, h: b + 2, l: b - 2, c: b + 1 }); }
  const fetchChart = async (y, iv) => (iv === '60m' ? { price: 3800, candles: bars } : { price: 3800, candles: [] });
  const r = await versions.activate('c5v3', 'c5v3-GOLD-H1-' + U(11, 15), { fetchChart, nowMs: now });
  assert.equal(r.ok, true, r.error);
  const p = r.position;
  assert.equal(p.direction, 'BUY'); assert.equal(p.activated, true); assert.ok(p.sl < 3800 && p.sl > 3780, `stop ${p.sl}`);
  assert.ok(p.risk_amount > 60 && p.risk_amount <= 120, `risk ${p.risk_amount}`);   // 2% of $5,000 (lot steps; 2% since 17 Dec)
  assert.ok(mem.get('xv:c5v3:pos')[p.id]);
  assert.match((await versions.activate('c5v3', 'c5v3-GOLD-H1-' + U(11, 15), { fetchChart, nowMs: now })).error, /already (opened|has an open trade)/);
  assert.match((await versions.activate('c5v3', 'c5v3-SILVER-H1-1', { fetchChart, nowMs: now })).error, /over a day old/);
  assert.match((await versions.activate('c5v3', 'c5v3-OIL-H1-2', { fetchChart, nowMs: now })).error, /not found/);
});

test('test question: Yes / No buttons, answer recorded, nothing traded, no daily limit used', async () => {
  mem.clear();
  const sent = [];
  const q = await ask.createTest(U(11, 12), { send: async (m) => { sent.push(m); return { sent: 1 }; } });
  assert.equal(sent[0].actions.map((a) => a.action).join(','), 'yes,no');
  assert.match(sent[0].title, /Test/);
  const rec = mem.get(`ask:q:${q.id}`);
  let opened = false;
  const out = await ask.answer(q.id, rec.token, false, U(11, 12) + 9000, { opener: async () => { opened = true; return { ok: true }; } });
  assert.equal(out.q.status, 'no'); assert.equal(out.q.test, true); assert.match(out.q.result, /No trade/); assert.equal(opened, false);
  assert.equal((await ask.lastTest()).status, 'no');
  assert.ok(![...mem.keys()].some((k) => k.startsWith('ask:day:')));
});

test('trade chart candles: only the bots\' markets; 4-hour built from hourly; old 5-minute trades fall back to hourly', async () => {
  assert.equal((await tradechart.candles({ y: 'EVIL' })).status, 400);
  const now = U(11, 12), k = [];
  for (let i = 300; i >= 1; i--) k.push({ t: now - i * HOUR, o: 1, h: 2, l: 0.5, c: 1.5 });
  const fc = async (y, iv, range) => { assert.equal(iv, '60m'); return { price: 1.5, candles: k, range }; };
  const r = await tradechart.candles({ y: 'GC=F', tf: 'H4', from: now - 20 * HOUR, to: now }, { fetchChart: fc, nowMs: now });
  assert.equal(r.tf, 'H4'); assert.ok(r.candles.length >= 20); assert.equal((r.candles[1][0] - r.candles[0][0]), 4 * 3600);
  assert.equal(tradechart.plan('M5', now - 80 * 86400000, now).iv, '60m');
  assert.equal(tradechart.plan('M5', now - 86400000, now).iv, '5m');
});

test('take profit in full: every lot booked at today\'s price as profit taken by you; works on 0.01 lots', async () => {
  mem.clear();
  mem.set('xv:c5v3:pos', { 'c5v3-GOLD-H1-x': gold({ volume: 0.01, vol0: 0.01 }) });
  const r = await versions.takeProfit('c5v3', 'c5v3-GOLD-H1-x', { fetchChart: priced(3830), nowMs: OPEN + HOUR, share: 1 });
  assert.equal(r.ok, true); assert.equal(r.all, true); assert.equal(r.pnl, 30);
  assert.equal(Object.keys(mem.get('xv:c5v3:pos')).length, 0);
  const c = mem.get('xv:c5v3:closed')[0];
  assert.equal(c.part, false); assert.equal(c.reason, 'profit taken by you');
  assert.equal(mem.get('xv:c5v3:log')[0].act, 'profit-taken');
});

test('remove stop-loss: the walk ignores every stop after it; remove profit taking drops the open take levels', async () => {
  mem.clear();
  mem.set('xv:c5v3:pos', { 'c5v3-GOLD-H1-x': gold({ x: { ...gold().x, takes: [{ px: 3830, share: 0.5 }], runner: 'vol', be: 'first' } }) });
  const r = await versions.removeStop('c5v3', 'c5v3-GOLD-H1-x', { nowMs: OPEN + HOUR });
  assert.equal(r.ok, true); assert.equal(r.from, 3790);
  let p = mem.get('xv:c5v3:pos')['c5v3-GOLD-H1-x'];
  assert.equal(p.sl, null); assert.equal(p.x.slMan.none, true);
  const bars = [[OPEN, 3805, 3795, 3800, HOUR], [OPEN + HOUR, 3801, 3700, 3720, HOUR]];   // falls far past the old stop
  const w = versions.walkX(p, bars, null, OPEN + 2 * HOUR);
  assert.equal(w.exit, null); assert.equal(w.sl, null);
  assert.equal(require('./paper').riskToStop(p), 40);   // counts the start risk
  const t = await versions.removeTakes('c5v3', 'c5v3-GOLD-H1-x', { nowMs: OPEN + HOUR });
  assert.equal(t.removed, 1);
  p = mem.get('xv:c5v3:pos')['c5v3-GOLD-H1-x'];
  assert.equal(p.x.takes.length, 0); assert.deepEqual(p.x.takesOff.levels, [3830]);
  assert.equal(versions.walkX(p, [[OPEN + HOUR, 3840, 3801, 3835, HOUR]], null, OPEN + 2 * HOUR).events.length, 0);
});

test('reset V3: open trades removed unbooked, balance back to $5,000, closed list empty, copy archived', async () => {
  mem.clear();
  mem.set('xv:c5v3:pos', { a: gold({ id: 'a' }), b: gold({ id: 'b' }) });
  mem.set('xv:c5v3:balance', 4870.5); mem.set('xv:c5v3:closed', [{ id: 'old', pnl: -129.5 }]);
  const r = await versions.resetBot('c5v3', { nowMs: OPEN });
  assert.equal(r.ok, true); assert.equal(r.removed, 2);
  assert.equal(mem.get('xv:c5v3:balance'), 5000);
  assert.ok(!mem.has('xv:c5v3:pos')); assert.ok(!mem.has('xv:c5v3:closed'));
  assert.equal(mem.get(r.archive).closed.length, 1);
  assert.equal(mem.get('xv:c5v3:log')[0].act, 'reset');
});

test.skip(/* bot removed 17 Dec (profit factor under 1.1) */ 'Signals: an activated setup shows once, as taken, on its own setup row (the 13 Dec duplicate)', async () => {
  mem.clear();
  const t = U(13, 14), sid = `c5v3-BTC-H1-${t}`;
  mem.set('xv:c5v3:log', [
    { id: `${sid}-m`, at: new Date(U(13, 15, 24)).toISOString(), market: 'Bitcoin', side: 'BUY', tf: 'H1', act: 'took', why: 'you activated a setup it skipped' },   // the old way (logged at "now")
    { id: sid, at: new Date(t).toISOString(), market: 'Bitcoin', side: 'BUY', tf: 'H1', act: 'passed', why: 'no wave 2' },
  ]);
  mem.set('xv:c5v3:pos', { [`${sid}-m`]: gold({ id: `${sid}-m`, symbol: 'BTCUSD', market: 'Bitcoin' }) });
  const out = await require('./signals').build(U(13, 16));
  const rows = out.signals.flatMap((g) => g.bots.filter((x) => x.b === 'xv:c5v3').map((x) => ({ g: g.key, act: x.act, trade: x.trade && x.trade.id })));
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0].act, 'taken'); assert.equal(rows[0].trade, `${sid}-m`);
});
