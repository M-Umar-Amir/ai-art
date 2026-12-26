// node --test api/_lib/teach.test.js — the setups the user teaches by drawing on a chart (in-memory Redis, offline prices)
const test = require('node:test'), assert = require('node:assert/strict');
const mem = new Map(), clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const redis = { get: async (k) => clone(mem.get(k)) ?? null, set: async (k, v) => { mem.set(k, clone(v)); return 'OK'; },
  hset: async (k, o) => { mem.set(k, { ...(mem.get(k) || {}), ...clone(o) }); return 1; }, hget: async (k, f) => clone((mem.get(k) || {})[f]) ?? null,
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; }, hdel: async (k, f) => { const h = mem.get(k) || {}; delete h[f]; return 1; },
  lpush: async (k, v) => { mem.set(k, [clone(v), ...(mem.get(k) || [])]); return 1; }, ltrim: async () => 'OK' };
const store = require('./store'); require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
const asst = require('./assistant'); asst.io.quote = async () => null;
const T = require('./teach');
const HOUR = 3600000, D0 = Date.UTC(2026, 9, 5);
// 40 days of hourly gold: each day runs 90..110 around a centre, dips to yesterday's middle at 06:00 and 10:00 and then rises
function hours(days = 40) {
  const out = []; let c0 = 3600;
  for (let d = 0; d < days; d++) for (let h = 0; h < 24; h++) {
    const mid = 3600, path = [8, 7, 6, 5, 4, 2, 1, 4, 5, 3, 1, 5, 8, 10, 9, 7, 3, -4, -10, -6, -2, 3, 6, 8], c = mid + path[h], o = c0;
    const low = h === 6 || h === 10 ? mid - 0.5 : Math.min(o, c) - 0.3; out.push([D0 + (d * 24 + h) * HOUR, o, Math.max(o, c) + 0.3, low, c]); c0 = c;
  }
  return out;
}
const rows = hours(), at = rows.length - 24 + 10, t = rows[at][0], C = T.prep(rows), pdm = T.level(C, at - 1, 'pdm');
const L = (text, p1, x = {}) => ({ kind: 'h', text, t1: t, p1, ...x });

test('text on a line: its job and the level it names, in English and Roman Urdu', () => {
  assert.deepEqual(['SL', 'stop loss', 'TP1', 'Entry: PDH', 'kharid yahan', 'support'].map(T.roleOf), ['stop', 'stop', 'target', 'entry', 'entry', 'level']);
  assert.deepEqual(['kal ka high', "yesterday's middle", 'previous day midpoint', 'EMA 50', '61.8%', 'zone'].map(T.saysOf), ['pdh', 'pdm', 'pdm', 'e50', 'f62', null]);
});
test('levels use only candles up to the one asked for', () => {
  const cut = T.prep(rows.slice(0, at)); for (const k of Object.keys(T.NAMES)) assert.equal(T.level(C, at - 1, k), T.level(cut, at - 1, k), k);
  const s1 = T.signal(C, at, { entry: { lvl: 'pdm' }, how: 'bounce', side: 'BUY', tests: 1, stop: { atr: 1 }, target: { r: 1 } }), c2 = T.prep(rows.slice(0, at + 1));
  assert.deepEqual(s1, T.signal(c2, at, { entry: { lvl: 'pdm' }, how: 'bounce', side: 'BUY', tests: 1, stop: { atr: 1 }, target: { r: 1 } }));
});
test('an example is read: second test of yesterday\'s middle, buy, stop and target as distances', () => {
  const r = T.readExample(rows, [L('entry', pdm), L('SL', pdm - 5), L('target', pdm + 10)]);
  assert.equal(r.side, 'BUY'); assert.equal(r.entry.lvl, 'pdm'); assert.equal(r.how, 'bounce'); assert.equal(r.tests, 2); assert.equal(r.target.r, 2);
});
test('mistakes are refused in plain words', () => {
  assert.match(T.readExample(rows, [L('SL', pdm)]).error, /Write "entry"/);
  assert.match(T.readExample(rows, [L('entry', pdm)]).error, /Write "stop"/);
  assert.match(T.readExample(rows, [L('sell entry', pdm), L('SL', pdm - 5)]).error, /sell needs its stop above/);
  assert.match(T.readExample(rows, [L('entry', pdm), L('SL', pdm - 5), L('TP', pdm - 9)]).error, /wrong side/);
  assert.match(T.readExample(rows, [L('entry', pdm + 60), L('SL', pdm + 50)]).error, /never reached your entry/);
  assert.equal(T.readExample(rows, [L('entry', pdm, { t1: t - 2 * HOUR }), L('SL', pdm - 5)]).at, t);   // clicked early: moved to the candle that reaches it
  assert.match(T.readExample(rows, [L('entry kal ka high', pdm), L('SL', pdm - 5)]).error, /Your text says yesterday's high, which was/);
});
test('examples become one rule: the common level, the middle distances', () => {
  const ex = [4, 5, 6].map((d) => ({ read: T.readExample(rows, [L('entry', pdm), L('SL', pdm - d), L('TP', pdm + 2 * d)]) })), R = T.learn(ex);
  assert.equal(R.entry.lvl, 'pdm'); assert.equal(R.side, 'BUY'); assert.equal(R.tests, 2); assert.equal(R.target.r, 2); assert.equal(R.examples, 3); assert.equal(R.agree, 100);
  assert.match(T.words(R)[0], /Buy when a candle reaches yesterday's middle .* test number 2/);
});
test('the test: stop first when a candle holds both, the spread is paid, no trade overlaps', () => {
  const flat = Array.from({ length: 70 }, (_, i) => [D0 + i * HOUR, 100, 101, 99, 100]);
  const R = { entry: { lvl: 'dlo' }, how: 'bounce', side: 'BUY', tests: 1, stop: { atr: 0.25 }, target: { r: 1 } };
  const tr = T.backtest(flat, { ...R, entry: { lvl: 'pdm' } }, 0.05, 'H1'); assert.equal(tr.length, 0);   // closes on the level: no bounce
  const z = T.backtest(rows, { entry: { lvl: 'pdm' }, how: 'bounce', side: 'BUY', tests: 2, stop: { atr: 1 }, target: { r: 1 } }, 0.4, 'H1');
  assert.ok(z.length > 20); for (let i = 1; i < z.length; i++) assert.ok(z[i].t >= z[i - 1].to); assert.ok(z.every((x) => x.why !== 'stop' || x.r <= -0.999));
  const free = T.backtest(rows, { entry: { lvl: 'pdm' }, how: 'bounce', side: 'BUY', tests: 2, stop: { atr: 1 }, target: { r: 1 } }, 0, 'H1');
  assert.ok(T.summary(free, rows).totalR >= T.summary(z, rows).totalR);
});
test('save, test, alert once per candle, correct, delete', async () => {
  mem.clear(); const now = rows[rows.length - 24 + 10][0] + HOUR + 60000, live = rows.filter((r) => r[0] + HOUR <= now), fetchChart = async () => ({ price: 3601, time: now, candles: live.map(([t, o, h, l, c]) => ({ t, o, h, l, c })) });
  const s = await T.save({ market: 'gold', tf: 'H1', setup: 'Mid <b>test', rows: rows.slice(-600), lines: [L('entry', pdm), L('SL', pdm - 5), L('TP', pdm + 10)] }, { nowMs: now });
  assert.ok(s.ok, s.error); assert.equal(s.setups[0].name, 'Mid b test'); const name = s.setups[0].name;
  assert.match((await T.set({ setup: name, alert: true })).error, /Test the rule first/);
  const r = await T.test({ setup: name }, { fetchChart, nowMs: now }); assert.ok(r.setups[0].test.n > 10);
  await T.set({ setup: name, alert: true });
  assert.equal((await T.check({ fetchChart, nowMs: now })).sent, 1); assert.equal((await T.check({ fetchChart, nowMs: now })).sent, 0);
  assert.match(mem.get('exp:asst:alerts')[0].text, /Your setup "Mid b test" on Gold/);
  const e = await T.set({ setup: name, patch: { targetR: 3, how: 'break' } }); assert.equal(e.setups[0].rule.target.r, 3); assert.equal(e.setups[0].alert, false); assert.equal(e.setups[0].test, null);
  const d = await T.remove({ id: e.setups[0].examples[0].id }); assert.equal(d.setups.length, 0); assert.equal(await redis.hgetall('exp:teach:rules'), null);
});
