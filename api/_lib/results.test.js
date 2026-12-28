// node --test api/_lib/results.test.js — how the learner gets each signal's result (Tradepedia's
// notices, the round-robin re-check, the catch-up) and judges itself after XM's spread.
// In-memory store and stand-in Tradepedia reads; the real learn.js and rulebook.js.
const test = require('node:test');
const assert = require('node:assert/strict');
// The signals below are from 5 December 2026 and the learner drops running signals after 21 days, so the clock starts the day after.
const realNow = Date.now, clockShift = Date.UTC(2026, 11, 6, 10) - realNow();
Date.now = () => realNow() + clockShift;

// ---- an in-memory Redis with the calls the learner uses ----
const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const zset = (k) => { if (!mem.has(k)) mem.set(k, new Map()); return mem.get(k); };
const sorted = (k) => [...zset(k).entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));
const calls = [];
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  hset: async (k, obj) => { calls.push('hset'); const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hgetall: async (k) => clone(mem.get(k)) || null,
  hmget: async (k, ...fs) => { const h = mem.get(k) || {}; return Object.fromEntries(fs.map((f) => [f, clone(h[f]) ?? null])); },
  hkeys: async (k) => Object.keys(mem.get(k) || {}),
  zadd: async (k, ...sms) => { calls.push('zadd'); for (const { score, member } of sms) zset(k).set(member, score); return sms.length; },
  zrem: async (k, ...ms) => { calls.push('zrem'); let n = 0; for (const m of ms) n += zset(k).delete(m) ? 1 : 0; return n; },
  zrange: async (k, a, b, o = {}) => {
    const list = sorted(k).slice(a, b < 0 ? undefined : b + 1);
    return o.withScores ? list.flatMap(([m, s]) => [m, s]) : list.map(([m]) => m);
  },
  zmscore: async (k, ms) => ms.map((m) => (zset(k).has(m) ? zset(k).get(m) : null)),
  zcard: async (k) => zset(k).size,
  zcount: async (k, lo, hi) => [...zset(k).values()].filter((s) => s >= lo && s <= hi).length,
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };

const tp = require('./tradepedia');
tp.catalogEntry = async (s) => ({ category: /USD$/.test(s) && s.length > 6 ? '2.Cryptocurrencies/CFD' : '1.Forex/Majors', digits: 5 });
const L = require('./learn');
const RB = require('./rulebook');
const { K } = store;

const reset = () => { mem.clear(); calls.length = 0; };
const srv = (iso) => tp.utcToServer(Date.parse(iso));
// A Tradepedia record: a buy at 100 with its stop at 98 and target 1 at 103 (1.5 to 1).
const rec = (uid, extra = {}) => ({ uid, symbol: 'ZRXUSD', timeframe: 'M5', en: 100, s2: 98, t1: 103, t2: 106, t3: 110, score: 7,
  activationDate: srv('2026-12-05T10:00:00Z'), currentStatus: 'Activated', ...extra });
const detailOf = (raw) => ({ uid: raw.uid, symbol: raw.symbol, raw });

test('Tradepedia’s notices: target, stop, closed and cancelled are read; activations and waiting signals are not', () => {
  const n = (msg, extra = {}) => ({ notelog_uid: 'U1', notelog_id: '9', notelog_on: '2026-12-05 12:00:00', notelog_message: msg, ...extra });
  assert.deepEqual(tp.eventOf(n('Target 1 reached on ZRXUSD')), { uid: 'U1', kind: 't1', at: Date.parse('2026-12-05T12:00:00Z'), id: 9 });
  assert.equal(tp.eventOf(n('Target 3 reached')).kind, 't3');
  assert.equal(tp.eventOf(n('Stop loss hit')).kind, 'stop');
  assert.equal(tp.eventOf(n('Closed: we closed our position earlier')).kind, 'closed');
  assert.equal(tp.eventOf(n('Cancelled')).kind, 'cancelled');
  assert.equal(tp.eventOf(n('Activated at 0.0584')), null);
  assert.equal(tp.eventOf(n('Waiting for entry')), null);
  assert.equal(tp.eventOf(n('Stop', { notelog_uid: '' })), null);
});

test('a UTC moment written in Tradepedia’s server time reads back as the same moment, winter and summer', () => {
  for (const iso of ['2026-12-05T07:49:00Z', '2026-07-01T09:00:00Z', '2026-01-31T23:59:59Z']) {
    assert.equal(tp.serverToUtc(tp.utcToServer(Date.parse(iso))), Date.parse(iso));
  }
  assert.equal(tp.utcToServer(Date.parse('2026-12-05T07:49:00Z')), '2026.12.05 09:49:00');
  assert.equal(tp.utcToServer(NaN), null);
});

test('rows are saved in three commands whatever their number; running ones go to the back of the re-check queue', async () => {
  reset();
  const now = Date.parse('2026-12-06T00:00:00Z');
  const open = L.rowFromDetail(detailOf(rec('A')), 'crypto');
  const done = L.rowFromDetail(detailOf(rec('B', { reachedStopDate: srv('2026-12-05T10:30:00Z'), currentStatus: 'Stop' })), 'crypto');
  const old = { ...L.rowFromDetail(detailOf(rec('C')), 'crypto'), act: now - 22 * 86400000 };
  await L.saveRows([open, done, old], now);
  assert.deepEqual(calls, ['hset', 'zrem', 'zadd']);
  assert.deepEqual(Object.keys(mem.get(K.mlRows)).sort(), ['A', 'B', 'C']);
  assert.deepEqual([...zset(K.mlOpen).entries()], [['A', now]]);           // B finished, C too old to follow
});

test('a stop notice records the loss, even when the full record can no longer be read', async () => {
  reset();
  await L.saveRows([L.rowFromDetail(detailOf(rec('S1')), 'crypto'), L.rowFromDetail(detailOf(rec('S2')), 'crypto')], 1);
  const ev = (uid, kind, iso) => ({ uid, kind, at: Date.parse(iso), id: 1 });
  const fetch = async (u) => {
    if (u === 'S1') return detailOf(rec('S1', { reachedStopDate: srv('2026-12-05T10:20:00Z'), currentStatus: 'Stop' }));
    throw new Error('signal detail missing');
  };
  const r = await L.recordEvents([ev('S1', 'stop', '2026-12-05T10:20:00Z'), ev('S2', 'stop', '2026-12-05T10:40:00Z')], { fetch });
  assert.deepEqual({ read: r.read, patched: r.patched, finished: r.finished, failed: r.failed }, { read: 1, patched: 1, finished: 2, failed: 0 });
  const rows = mem.get(K.mlRows);
  assert.equal(L.outcome(rows.S1.raw).r.t1, -1);
  assert.equal(L.outcome(rows.S2.raw).r.t1, -1);
  assert.equal(new Date(L.outcome(rows.S2.raw).stop).toISOString(), '2026-12-05T10:40:00.000Z');
  assert.equal(zset(K.mlOpen).size, 0);
});

test('a notice about a signal the learner does not follow (never activated, or already over) is ignored', async () => {
  reset();
  const read = [];
  const r = await L.recordEvents([{ uid: 'NEVER', kind: 'cancelled', at: Date.parse('2026-12-05T11:00:00Z') }],
    { fetch: async (u) => { read.push(u); return detailOf(rec(u)); } });
  assert.equal(r.ignored, 1);
  assert.deepEqual(read, []);
  assert.equal(mem.get(K.mlRows), undefined);
});

test('target 1 then the stop, from two notices: a win at target 1, still followed until it ends', async () => {
  reset();
  await L.saveRows([L.rowFromDetail(detailOf(rec('T')), 'crypto')], 1);
  const fetch = async () => { throw new Error('signal detail HTTP 500'); };
  await L.recordEvents([{ uid: 'T', kind: 't1', at: Date.parse('2026-12-05T11:00:00Z') }], { fetch });
  let row = mem.get(K.mlRows).T;
  assert.equal(L.outcome(row.raw).r.t1, 1.5);
  assert.equal(L.outcome(row.raw).r.t2, null);
  assert.ok(zset(K.mlOpen).has('T'));
  await L.recordEvents([{ uid: 'T', kind: 'stop', at: Date.parse('2026-12-05T12:00:00Z') }], { fetch });
  row = mem.get(K.mlRows).T;
  assert.equal(L.outcome(row.raw).r.t1, 1.5);                              // target 1 came first
  assert.equal(L.outcome(row.raw).r.t2, -1);
  assert.ok(!zset(K.mlOpen).has('T'));
});

test('a signal gone from Tradepedia with no notice is no longer asked for; a passing error keeps it queued', async () => {
  reset();
  await L.saveRows(['G', 'E'].map((u) => L.rowFromDetail(detailOf(rec(u)), 'crypto')), 1);
  const fetch = async (u) => { throw new Error(u === 'G' ? 'signal detail missing' : 'signal detail HTTP 502'); };
  const r = await L.refreshUids(['G', 'E'], { fetch });
  assert.equal(r.failed, 2);
  assert.deepEqual([...zset(K.mlOpen).keys()], ['E']);
});

test('the re-check goes round every running signal instead of the same oldest ones', async () => {
  reset();
  const uids = Array.from({ length: 7 }, (_, i) => `R${i}`);
  // as stored before the fix: scored by activation, R0 oldest
  await redis.hset(K.mlRows, Object.fromEntries(uids.map((u) => [u, L.rowFromDetail(detailOf(rec(u)), 'crypto')])));
  for (const [i, u] of uids.entries()) await redis.zadd(K.mlOpen, { score: 1000 + i, member: u });
  const read = [];
  const fetch = async (u) => { read.push(u); return detailOf(rec(u)); };    // all still running
  await L.refreshOpen({ limit: 3, fetch });
  await L.refreshOpen({ limit: 3, fetch });
  await L.refreshOpen({ limit: 3, fetch });
  assert.deepEqual(read.slice(0, 7), uids);                                  // nobody read twice before everyone was read once
});

test('the catch-up reads every running signal once, then stops', async () => {
  reset();
  const uids = Array.from({ length: 230 }, (_, i) => `C${String(i).padStart(3, '0')}`);
  await redis.hset(K.mlRows, Object.fromEntries(uids.map((u) => [u, L.rowFromDetail(detailOf(rec(u)), 'crypto')])));
  for (const [i, u] of uids.entries()) await redis.zadd(K.mlOpen, { score: 1000 + i, member: u });
  const seen = new Map();
  const fetch = async (u) => {
    seen.set(u, (seen.get(u) || 0) + 1);
    const n = Number(u.slice(1));
    return detailOf(rec(u, n % 2 ? { reachedStopDate: srv('2026-12-05T10:30:00Z'), currentStatus: 'Stop' } : {}));
  };
  const out = await L.relabel({ budgetMs: 60000, fetch });
  assert.equal(seen.size, 230);
  assert.ok([...seen.values()].every((v) => v === 1));
  assert.equal(out.finished, 115);
  assert.equal(out.open, 115);
  assert.equal(out.open_left, 0);
});

test('after XM’s spread a stop stays one loss and a target shrinks', () => {
  assert.equal(L.netR(-1, 2, 0.5), -1);
  assert.equal(L.netR(1.5, 2, 0.5), (3 - 0.5) / 2.5);
  assert.equal(L.netR(0.4, 2, 1), (0.8 - 1) / 3);                           // a small win becomes a loss
  assert.equal(L.netR(1.5, 2, 0), 1.5);
  const sp = L.spreadFn([{ s: 'AAAUSD', cls: 'crypto', raw: { en: 10 } }], (s) => (s === 'AAAUSD' ? { spread: 0.2 } : null));
  assert.equal(sp({ s: 'AAAUSD', cls: 'crypto', raw: { en: 11 } }), 0.2);    // the symbol's own spread
  assert.equal(sp({ s: 'BBBUSD', cls: 'crypto', raw: { en: 5 } }), 0.1);     // 2% of the price, like its class
  assert.equal(sp({ s: 'EURUSD', cls: 'fx', raw: { en: 1.1 } }), 1.1 * 0.00015);
});

// ---- the model and the rulebook, on made-up signals ----
// Each signal wins with chance q (known to the test). `edge` makes score-10 signals win more often.
function synth(n, { seed = 7, edge = 0.25, base = 0.45, start = Date.parse('2026-11-01T00:00:00Z') } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const good = rnd() < 0.4, act = start + i * 600000;
    const q = base + (good ? edge : 0);
    const win = rnd() < q;
    const hit = srv(new Date(act + 1800000).toISOString());
    const raw = { uid: `X${i}`, symbol: 'ZRXUSD', timeframe: rnd() < 0.5 ? 'M5' : 'M15', en: 100, s2: 98, t1: 103, t2: 106, t3: 110,
      score: good ? 10 : 6, iMACDDir: rnd() < 0.5 ? 1 : -1, activationDate: srv(new Date(act).toISOString()),
      ...(win ? { reachedT1Date: hit, reachedStopDate: srv(new Date(act + 7200000).toISOString()), currentStatus: 'Stop' }
        : { reachedStopDate: hit, currentStatus: 'Stop' }) };
    rows.push({ u: raw.uid, s: raw.symbol, cls: 'crypto', d: 'BUY', act, raw, fin: true });
  }
  return rows;
}

test('the model judges its picks after the spread: a gross winner that loses after XM’s cost is not ready', () => {
  const rows = synth(600);
  const now = Date.parse('2026-12-06T00:00:00Z');
  const free = L.trainModel(rows, 't1', { now, spreadOf: () => 0 }).meta;
  const dear = L.trainModel(rows, 't1', { now, spreadOf: () => 1.2 }).meta;   // spread 1.2 on a 2-point stop
  assert.ok(free.metrics.picked_n >= 10);
  assert.ok(free.metrics.picked_avg_r > 0, `free picks ${free.metrics.picked_avg_r}`);
  assert.ok(dear.metrics.all_avg_r < free.metrics.all_avg_r);
  assert.equal(dear.metrics.all_avg_r_gross, free.metrics.all_avg_r_gross);
  assert.equal(dear.ready, false);
  assert.match(dear.why, /after the spread|picked only/);
});

test('the calibrated model’s chances stay close to how often signals really win', () => {
  const rows = synth(900, { seed: 11 });
  const all = L.samplesFor(rows, 't1', { now: Date.parse('2026-12-06T00:00:00Z') });
  const train = all.slice(0, 700), test = all.slice(700);
  const y = test.map((s) => s.y);
  const m = L.fitModel(train);
  const p = test.map((s) => L.predict(m, s.f));
  const mean = p.reduce((a, v) => a + v, 0) / p.length, rate = y.reduce((a, v) => a + v, 0) / y.length;
  assert.ok(Math.abs(mean - rate) < 0.08, `average chance ${mean.toFixed(3)} vs win rate ${rate.toFixed(3)}`);
  assert.ok(Math.max(...p) < 0.9, `highest chance ${Math.max(...p).toFixed(3)}`);
  const base = train.reduce((a, s) => a + s.y, 0) / train.length;
  assert.ok(L.logloss(p, y) < L.logloss(y.map(() => base), y), 'beats the plain win rate');
  assert.ok(m.cal && m.l2 > 0);
});

test('the rulebook’s track record is counted after the spread', () => {
  const rows = synth(400, { seed: 5 });
  const now = Date.parse('2026-12-06T00:00:00Z');
  const free = RB.build(rows, { now });
  const dear = RB.build(rows, { now, spreadOf: () => 1 });
  assert.equal(free.steps, dear.steps);                                       // the same weights are learned
  assert.ok(dear.track.all.avg < free.track.all.avg);
  assert.equal(dear.track.after_spread, true);
  assert.ok((dear.curve.at(-1) || {}).all < (free.curve.at(-1) || {}).all);
});
