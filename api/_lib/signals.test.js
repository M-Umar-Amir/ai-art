// The Signals tab: same engine as the history test, so these checks are about honesty and order tickets.
const test = require('node:test'), assert = require('node:assert'), path = require('path'), { pathToFileURL } = require('url'); globalThis.localStorage = {};
const mod = (f) => import(pathToFileURL(path.join(__dirname, '../../trade/signals', f)).href), T0 = Date.UTC(2026, 8, 7), H = 36e5;
// A repeatable made-up market: no real prices needed.
const walk = (n, ms, seed = 7) => { let s = seed, p = 3500; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647); return Array.from({ length: n }, (_, i) => { const o = p, big = rnd() < 0.03 ? 5 : 1, c = o + (rnd() - 0.5) * 12 * big, h = Math.max(o, c) + rnd() * 3, l = Math.min(o, c) - rnd() * 3, v = 100 + rnd() * 100 * big; p = c; return { openTime: T0 + i * ms, open: o, high: h, low: l, close: c, volume: v, delta: Math.sign(c - o) * v * 0.3 * rnd() * big }; }); };
test('a signal never changes when newer candles arrive', async () => {
  const { context, signals, STRATS } = await mod('engine.js'), b = walk(1200, H), seen = new Set(); const all = signals(context('BTCUSDT', b, H, T0 + 1200 * H)).filter((s) => s.i < 900).map((s) => JSON.stringify(s)), part = signals(context('BTCUSDT', b.slice(0, 901), H, T0 + 900 * H)).filter((s) => s.i < 900).map((s) => JSON.stringify(s));
  assert.ok(all.length > 50); assert.deepEqual(part, all); for (const s of all) seen.add(JSON.parse(s).strat); assert.ok(seen.size >= 10, [...seen].join()); for (const s of all.map((x) => JSON.parse(x))) { assert.ok(s.d * (s.entry - s.stop) > 0 && s.d * (s.target - s.entry) > 0); assert.ok(Math.abs(Math.abs(s.target - s.entry) / s.dist - STRATS[s.strat].rr) < 1e-9); }
});
test('the candle that is still open gives no signal', async () => { const { context, signals } = await mod('engine.js'), b = walk(1000, H); for (const s of signals(context('BTCUSDT', b, H, T0 + 999.5 * H))) assert.ok(s.i < 999); });
test('results: the stop wins when one candle touches both, and costs are taken off', async () => {
  const { outcome } = await mod('engine.js'), c = (o, h, l, x, i) => ({ openTime: T0 + i * H, open: o, high: h, low: l, close: x }), s = { i: 0, d: 1, dist: 10, strat: 'wave3' };
  assert.equal(outcome({ tf: H, b: [c(100, 100, 100, 100, 0), c(100, 125, 85, 100, 1)] }, s, 1).r, -1.1); assert.equal(outcome({ tf: H, b: [c(100, 100, 100, 100, 0), c(100, 125, 95, 110, 1)] }, s, 1).r, 1.9); assert.equal(outcome({ tf: H, b: [c(100, 100, 100, 100, 0), c(100, 105, 95, 100, 1)] }, s, 1), null);
});
test('the model part stays from 0 to 10 and a large spread lowers it', async () => {
  const { model } = await mod('score.js'), r = { now: 1, hour: 1, day: 1, trend: 1, side: 1, value: -1, volume: 1, agree: 0, cost: 0.1 }, bad = { now: -1, hour: -1, day: -1, trend: -1, side: -1, value: 1, volume: -1, agree: 0, cost: 1 };
  for (const y of ['scalp', 'intraday', 'day', 'swing', 'position']) { const a = model('big', y, r), b = model('big', y, bad); assert.ok(a <= 10 && b >= 0 && a > b, y); assert.ok(model('big', y, { ...r, cost: 1 }) <= a); }
});
test('confidence: the backtest counts more than the model, and no test means no high confidence', async () => {
  const { confidence, back, model, WEIGHT, HIGH, level, PICKS, ruleRecord } = await mod('score.js'), { BACK, BACK_MARKETS, CONF_TEST } = await mod('evidence.js'), { MARKETS } = await mod('scan.js'), r = { now: 0.5, hour: 0.2, day: 0, trend: 1, side: 1, value: 0, volume: 0.3, agree: 0, cost: 0.3 };
  assert.ok(WEIGHT > 0.5); assert.deepEqual([...BACK_MARKETS].sort(), Object.keys(MARKETS).sort());
  for (const [st, y] of Object.entries(BACK)) for (const [style, v] of Object.entries(y)) { assert.equal(v.length, BACK_MARKETS.length); for (const q of v) assert.ok(q >= 0 && q <= 10); if (!st.endsWith('M')) { const c = confidence('Gold', st, style, r); assert.ok(Math.abs(c - (0.6 * back('Gold', st, style) + 0.4 * model(st, style, r))) <= 0.051); } }
  assert.equal(back('Gold', 'nothing', 'day'), 0); assert.ok(confidence('Gold', 'nothing', 'day', r) < HIGH); assert.equal(level(8), 'High'); assert.equal(level(7.9), 'Medium'); assert.equal(CONF_TEST.bands.length, 4);
  assert.deepEqual(PICKS, ['Gold', 'Silver', 'Oil']); for (const m of PICKS) assert.ok(ruleRecord('zone', m).avg > 0); assert.equal(ruleRecord('zone', 'Gas'), null);
});
test('scan: fresh, moving and finished signals, and filters', async () => {
  const { scan, choose, MARKETS } = await mod('scan.js'), b = walk(1000, H), now = T0 + 1000 * H + 6e4, L = scan('BTC', { day: b.map((c) => ({ ...c, open: c.open * 20, high: c.high * 20, low: c.low * 20, close: c.close * 20 })) }, null, now); assert.ok(L.length); for (const s of L) { assert.equal(s.style, 'day'); assert.equal(s.state === 'done', !!s.result); if (s.state === 'now') assert.ok(now - s.t < H && Math.abs(s.price - s.entry) <= 0.25 * s.dist); }
  const f = { style: 'all', fam: 'all', group: 'all', state: 'all', min: 0 }; assert.equal(choose(L, f).length, L.length); const c = choose(L, { ...f, min: 5 }); assert.ok(c.length > 1 && c.every((s, i) => s.conf >= 5 && (!i || c[i - 1].t >= s.t)), 'newest first by default'); const d = choose(L, { ...f, min: 5, sort: 'conf' }); assert.ok(d.length === c.length && d.every((s, i) => !i || d[i - 1].conf >= s.conf), 'highest confidence when asked'); assert.equal(choose(L, { ...f, group: MARKETS.Gold.group }).length, 0);
});
test('closed markets: single shares outside US hours, everything but coins at the weekend', async () => { const { shut } = await mod('scan.js'), sat = Date.UTC(2026, 8, 12, 12), tue = Date.UTC(2026, 8, 8, 3); assert.ok(shut('Gold', sat) && !shut('BTC', sat)); assert.ok(shut('Tesla', tue) && !shut('Nasdaq', tue)); });
test('order ticket: MetaTrader name, price and size', async () => {
  const { ticket, order } = await mod('scan.js'), q = ticket({ market: 'Nasdaq', d: 1, price: 600, dist: 4, rr: 2 }, 2000, 1); assert.equal(q.symbol, 'US100Cash'); assert.equal(q.entry, 24690); assert.equal(q.stop, 24525.4); assert.equal(q.target, 25019.2); assert.ok(q.loss <= 20 && q.lots >= 0.1);
  const g = ticket({ market: 'Gold', d: -1, price: 3500, dist: 40, rr: 2 }, 1000, 1); assert.ok(g.skip && !g.lots); assert.match(order(ticket({ market: 'Gold', d: -1, price: 3500, dist: 10, rr: 0 }, 2000, 1)), /^Sell GOLD\nLots 0.01\nEntry about 3500\nStop 3510\nNo fixed target/);
});
test('zones rule: the trade list on screen equals the practice bot rule, and the stop only moves closer', async () => {
  const z = await mod('../flow/zonerule.js'), { dayOf } = await mod('../flow/zones.js'), b = walk(900, H, 11).map((c) => ({ ...c, closeTime: c.openTime + H })), days = new Map(); for (const c of b) { const d = dayOf('BTCUSDT', c.openTime), q = days.get(d) ?? { day: d, hi: -Infinity, lo: Infinity }; q.hi = Math.max(q.hi, c.high); q.lo = Math.min(q.lo, c.low); q.poc = c.close; days.set(d, q); } const list = [...days.values()].map((q) => ({ ...q, vah: q.hi - 0.2 * (q.hi - q.lo), val: q.lo + 0.2 * (q.hi - q.lo) })), now = T0 + 900 * H;
  const T = z.simulateZones(z.prepare('BTCUSDT', b, { list, upto: list.at(-1).day }, now), now); assert.ok(T.length > 3, String(T.length)); let free = 0; for (const t of T) { assert.ok(t.opened >= free); free = t.closed ?? Infinity; for (let i = 1; i < t.path.length; i++) assert.ok(t.dir * (t.path[i][1] - t.path[i - 1][1]) > 0); if (t.closed) assert.ok(t.closed - t.opened <= 48 * H); }
});
