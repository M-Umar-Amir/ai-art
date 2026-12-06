// node --test api/_lib/autopilot.test.js — autopilot on every timeframe: following the model before
// it has passed its test (Settings), judging the result after XM's spread, and the spread never
// read as the price running away from the entry (in-memory store, stand-in prices and model).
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

// ---- stand-ins: price, symbol lookup, Tradepedia record, model ----
let quote = { bid: 98000, ask: 98040 };
const market = require('./market');
market.quote = async () => ({ ...quote, mid: (quote.bid + quote.ask) / 2, time: new Date(), feed: 'test' });
market.candles = async () => ({ feed: 'tp', candles: [], tfSec: 300 });
require('./registry').ensure = async (name) => ({ symbol: name, confident: true });
const tradepedia = require('./tradepedia');
tradepedia.detail = async () => ({ raw: {}, candles: [] });
tradepedia.configured = () => false;
const learn = require('./learn');
let ml = null;
learn.score = async () => clone(ml);
learn.catalogClass = async () => 'crypto';
require('./rulebook').load = async () => null;
const { INSTRUMENTS } = require('./instruments');

const engine = require('./engine');
const paper = require('./paper');
const { K } = store;
const pad = (n) => String(n).padStart(2, '0');
// Tradepedia's server time (EU DST, +2 in winter): yyyy.mm.dd hh:mm:ss
const serverTime = (ms) => { const d = new Date(ms + 2 * 3600000);
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };

// An M5 buy that has just activated: entry 98000, stop 97000 (1000 away), target 1 at 98600 (600 away).
// balance: BTCUSD trades in 0.01-lot steps, so the stop-loss (plus the spread) must land within 0.8-1.2%
// of the balance for the 1% rule (rules.test.js); a $1,500 account fits the wider stops below.
function setup({ settings = {}, spread = 40, model = { ready: false, p: 0.9, ev: 0.44, rr: 0.6 }, activated = true, balance = 1000 } = {}) {
  mem.clear();
  INSTRUMENTS.BTCUSD.spread = spread;
  quote = { bid: 98000, ask: 98000 + spread };
  ml = model;
  mem.set(K.balance, balance);
  mem.set(K.meta, { start_balance: 1000, currency: 'USD' });
  // minRR 0.5: these tests are about the model; the 1:2 rule has its own tests (rules.test.js)
  mem.set(K.settings, { autopilot: true, autoBy: 'model', minRR: 0.5, mt5: false, ...settings });
  const now = Date.now() - 60000;
  const raw = { uid: 'U1', symbol: 'BTCUSD', timeframe: 'M5', name: 'Bullish Breakout', currentStatus: 'Activated',
    en: 98000, s2: 97000, t1: 98600, t2: 99200, t3: 99800, ...(activated ? { activationDate: serverTime(now) } : {}) };
  return { id: 'tp-AUTO00000001', source: 'tradepedia', created_at: new Date(now).toISOString(), status: 'received', tp_raw: raw,
    signal: { symbol: 'BTCUSD', direction: 'BUY', entry: 98000, sl: 97000, tp: 98600, target: 't1', provider_id: 'U1' } };
}

test('before its test, autopilot follows the model only when Settings trusts it early', async () => {
  let item = await engine.assess(setup());
  assert.equal(item.status, 'pending', 'without the switch the signal waits for you, as before');
  item = await engine.assess(setup({ settings: { trustEarly: true } }));
  assert.equal(item.status, 'executed', JSON.stringify({ r: item.reviews, x: item.rejects }));
  assert.equal(item.auto, true);
  assert.equal(item.auto_by, 'model');
  assert.equal(item.auto_early, true, 'the history says it was taken before the model passed its test');
  assert.ok((await paper.positions()).some((p) => p.id === item.id));
});

test('the spread is a cost, not the price running away from the entry', async () => {
  // a spread 70% of the stop: the old check read it as the price having moved 70% towards the stop
  const item = await engine.assess(setup({ spread: 700, balance: 1500, settings: { trustEarly: true }, model: { ready: false, p: 0.9, ev: 1.4, rr: 1.6 } }));
  assert.ok(!item.reviews.some((r) => /SL distance/.test(r)), JSON.stringify(item.reviews));
  assert.equal(item.status, 'executed', JSON.stringify({ r: item.reviews, x: item.rejects, s: item.skip_reason }));
});

test('autopilot judges the result after XM\'s spread: a spread bigger than the way to the target is skipped', async () => {
  const item = await engine.assess(setup({ spread: 700, balance: 1500, settings: { trustEarly: true } }));
  assert.equal(item.status, 'skipped');
  assert.equal(item.ml.ev, 0.44);
  assert.equal(item.ml.ev_net, -0.15, '(0.44 x 1000 - 700) / (1000 + 700)');
  assert.equal(item.skip_reason, 'model: 90% chance of the target, expected +0.44R before the spread and -0.15R after it');
  assert.equal((await paper.positions()).length, 0);
});

test('a model that has passed its test is followed without the switch; a real price move still waits for you', async () => {
  let item = await engine.assess(setup({ model: { ready: true, p: 0.9, ev: 0.44, rr: 0.6 } }));
  assert.equal(item.status, 'executed');
  assert.equal(item.auto_early, false);
  // no activation price to fill at: the live bid is 40% of the stop above the entry
  const s = setup({ activated: false, balance: 1500, settings: { trustEarly: true } });
  quote = { bid: 98400, ask: 98440 };
  item = await engine.assess(s);
  assert.ok(item.reviews.some((r) => /^price is 40% of the SL distance/.test(r)), JSON.stringify(item.reviews));
  assert.equal(item.status, 'pending');
});
