// node --test api/_lib/reopen.test.js — re-opening a trade the user closed by hand (in-memory store,
// stand-in prices and Tradepedia record; the real engine, risk checks and paper account).
const test = require('node:test');
const assert = require('node:assert/strict');

// ---- an in-memory Redis with the calls the desk uses ----
const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  mget: async (...ks) => ks.flat().map((k) => clone(mem.get(k)) ?? null),
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hset: async (k, obj) => { const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hgetall: async (k) => clone(mem.get(k)) || null,
  hget: async (k, f) => clone((mem.get(k) || {})[f]) ?? null,
  hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, v) => { const l = mem.get(k) || []; l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  ltrim: async () => 'OK',
  zadd: async (k, { score, member }) => { const z = mem.get(k) || []; z.push({ score, member }); mem.set(k, z); return 1; },
  zremrangebyrank: async () => 0,
  zrange: async (k) => (mem.get(k) || []).map((x) => x.member),
};
const store = require('./store');
const db = () => new Proxy(redis, { get: (t, p) => { if (!(p in t)) throw new Error(`in-memory store has no ${String(p)}()`); return t[p]; } });
// the store's own item helpers use its internal connection, so they are replaced too
const getItem = async (id) => (store.validId(id) ? redis.get(store.K.item(id)) : null);
const putItem = async (item) => { await redis.set(store.K.item(item.id), item); };
const addItem = async (item) => { await putItem(item); await redis.zadd(store.K.index, { score: Date.parse(item.created_at), member: item.id }); };
require.cache[require.resolve('./store')].exports = { ...store, db, getItem, putItem, addItem };

// ---- stand-ins: price, symbol lookup, Tradepedia record ----
let quote = { bid: 98000, ask: 98040 };
let raw = null;
const market = require('./market');
market.quote = async () => ({ ...quote, mid: (quote.bid + quote.ask) / 2, time: new Date(), feed: 'test' });
market.candles = async () => ({ feed: 'tp', candles: [], raw, tfSec: 300 });
require('./registry').ensure = async (name) => ({ symbol: name, confident: true });
const tradepedia = require('./tradepedia');
tradepedia.detail = async () => ({ raw: clone(raw), candles: [] });
tradepedia.configured = () => false;

const engine = require('./engine');
const paper = require('./paper');
const { K } = store;
const T = (iso) => iso.replace('T', ' ').replace('Z', '').replace(/-/g, '.');   // Tradepedia's server-time format (close enough here)

function setup({ reason = 'closed manually', status = 'Activated', extra = {} } = {}) {
  mem.clear();
  quote = { bid: 98000, ask: 98040 };
  raw = { uid: 'U1', symbol: 'BTCUSD', name: 'Bearish Breakout', currentStatus: status, en: 98600, s2: 98500 + 0, t1: 97500, t2: 97000, t3: 96500,
    activationDate: T('2026-12-05T10:00:00Z'), ...extra };
  raw.s2 = 98500;
  const item = { id: 'tp-TEST00000001', created_at: '2026-12-05T10:00:00.000Z', status: 'executed', source: 'tradepedia', broker_symbol: 'BTCUSD',
    signal: { symbol: 'BTCUSD', direction: 'SELL', entry: 98600, sl: 98500, tp: 97500, target: 't1', provider_id: 'U1' }, tp_raw: clone(raw) };
  // a stop above a sell's entry: make the levels a sell's (stop above the price)
  item.signal.sl = 98500; raw.s2 = 98500;
  mem.set(K.item(item.id), item);
  mem.set(K.balance, 1000);
  mem.set(K.meta, { start_balance: 1000, currency: 'USD' });
  mem.set(K.closed, [{ id: item.id, symbol: 'BTCUSD', direction: 'SELL', volume: 0.02, entry: 98600, sl: 98500, tp: 97500, exit: 98100,
    pnl: 10, reason, closed_at: '2026-12-05T11:00:00.000Z', uid: 'U1', target: 't1', source: 'tradepedia' }]);
  return item;
}

test('the plan: today\'s price, the same stop, a fresh risk-to-reward for each target', async () => {
  setup();
  quote = { bid: 98000, ask: 98040 };
  mem.get(K.item('tp-TEST00000001')).signal.sl = 98500;
  const p = await engine.reopenPlan('tp-TEST00000001');
  assert.equal(p.error, undefined, p.error);
  assert.equal(p.price, 98000, 'a sell re-opens at the bid');
  assert.equal(p.new_id, 'ro1-tp-TEST00000001');
  assert.deepEqual(p.targets.map((t) => [t.key, t.rr]), [['t1', 1], ['t2', 2], ['t3', 3]]);
  assert.equal(p.target, 't1');
  assert.ok(p.volume > 0 && p.risk_amount > 0, JSON.stringify(p.problems));
  assert.equal(p.ok, true, JSON.stringify(p.problems));
});

test('re-open places a new paper trade at today\'s price, aiming at the chosen target', async () => {
  setup();
  const moved = await engine.reopen('tp-TEST00000001', 't2', 3);        // the user saw 3x, it is now 2x
  assert.equal(moved.moved, true, 'a worse price is returned for a fresh OK, not placed');
  assert.equal((await paper.positions()).length, 0);
  const out = await engine.reopen('tp-TEST00000001', 't2', 2);
  assert.equal(out.error, undefined, out.error);
  assert.equal(out.item.id, 'ro1-tp-TEST00000001');
  assert.equal(out.item.status, 'executed');
  assert.equal(out.item.reopen_of, 'tp-TEST00000001');
  const pos = (await paper.positions()).find((x) => x.id === 'ro1-tp-TEST00000001');
  assert.ok(pos, 'the paper trade is open');
  assert.equal(pos.entry, 98000);
  assert.equal(pos.tp, 97000);
  assert.equal(pos.sl, 98500);
  assert.equal(pos.uid, 'U1', 'it still follows Tradepedia\'s record for its closes');
  const again = await engine.reopenPlan('tp-TEST00000001');
  assert.ok(again.problems.includes('this signal already has an open trade'), JSON.stringify(again.problems));
});

test('a reached target is not offered; an ended signal or a passed stop cannot be re-opened', async () => {
  setup({ extra: { reachedT1Date: T('2026-12-05T10:30:00Z') }, status: 'Target 1' });
  let p = await engine.reopenPlan('tp-TEST00000001');
  assert.equal(p.targets.find((t) => t.key === 't1').ok, false);
  assert.equal(p.target, 't2');
  assert.equal(p.ok, true, JSON.stringify(p.problems));

  setup({ extra: { reachedStopDate: T('2026-12-05T10:40:00Z') }, status: 'Stop' });
  p = await engine.reopenPlan('tp-TEST00000001');
  assert.equal(p.ok, false);
  assert.ok(p.problems.some((x) => /Tradepedia has ended this signal/.test(x)), JSON.stringify(p.problems));

  setup();
  quote = { bid: 98600, ask: 98640 };
  p = await engine.reopenPlan('tp-TEST00000001');
  assert.equal(p.ok, false);
  assert.ok(p.problems.some((x) => /past the stop-loss/.test(x)), JSON.stringify(p.problems));
});

test('only a trade you closed yourself can be re-opened', async () => {
  setup({ reason: 'stop-loss' });
  const p = await engine.reopenPlan('tp-TEST00000001');
  assert.match(p.error, /closed yourself/);
});
