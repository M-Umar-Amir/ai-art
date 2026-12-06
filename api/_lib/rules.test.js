// node --test api/_lib/rules.test.js — the client's rulebook (6 Dec 2026): target 1 at least 1:2
// against the stop-loss, the stop-loss losing 1% of equity, only Activated signals traded, Cancelled
// ones cancelled, autopilot following the rules without waiting for any learning (in-memory store,
// stand-in prices).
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
const getItem = async (id) => (store.validId(id) ? redis.get(store.K.item(id)) : null);
const putItem = async (item) => { await redis.set(store.K.item(item.id), item); };
const addItem = async (item) => { await putItem(item); await redis.zadd(store.K.index, { score: Date.parse(item.created_at), member: item.id }); };
const recentItems = async () => (await Promise.all((mem.get(store.K.index) || []).map((x) => getItem(x.member)))).filter(Boolean).reverse();
require.cache[require.resolve('./store')].exports = { ...store, db, getItem, putItem, addItem, recentItems };

// ---- stand-ins: price, symbol lookup, Tradepedia record, model ----
let quote = { bid: 98000, ask: 98040 };
const market = require('./market');
market.quote = async () => ({ ...quote, mid: (quote.bid + quote.ask) / 2, time: new Date(), feed: 'test' });
market.candles = async () => ({ feed: 'tp', candles: [], tfSec: 300 });
require('./registry').ensure = async (name) => ({ symbol: name, confident: true });
const tradepedia = require('./tradepedia');
let detailRaw = {};
tradepedia.detail = async () => ({ raw: clone(detailRaw), candles: [] });
tradepedia.configured = () => false;
const learn = require('./learn');
learn.score = async () => null;            // no model at all: the rulebook needs none
learn.catalogClass = async () => 'crypto';
require('./rulebook').load = async () => null;
const { INSTRUMENTS } = require('./instruments');

const engine = require('./engine');
const paper = require('./paper');
const rules = require('./rules');
const settings = require('./settings');
const { sizePosition } = require('./risk');
const { K } = store;
const pad = (n) => String(n).padStart(2, '0');
const serverTime = (ms) => { const d = new Date(ms + 2 * 3600000);
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };

// A BTCUSD buy that has just activated: entry 98000, stop 97000 (1000 away), target 1 `t1Away` above.
function setup({ settings: st = {}, t1Away = 2000, id = 'tp-RULE00000001', uid = 'U1' } = {}) {
  INSTRUMENTS.BTCUSD.spread = 40;
  quote = { bid: 98000, ask: 98040 };
  mem.set(K.balance, mem.get(K.balance) ?? 1000);
  mem.set(K.meta, { start_balance: 1000, currency: 'USD' });
  mem.set(K.settings, { autopilot: true, autoBy: 'rulebook', mt5: false, ...st });
  const now = Date.now() - 60000;
  const raw = { uid, symbol: 'BTCUSD', timeframe: 'H1', name: 'Bullish Breakout', currentStatus: 'Activated',
    en: 98000, s2: 97000, t1: 98000 + t1Away, t2: 98000 + 2 * t1Away, t3: 98000 + 3 * t1Away, activationDate: serverTime(now) };
  return { id, source: 'tradepedia', created_at: new Date(now).toISOString(), status: 'received', tp_raw: raw,
    signal: { symbol: 'BTCUSD', direction: 'BUY', entry: 98000, sl: 97000, tp: raw.t1, target: 't1', provider_id: uid } };
}

test('target 1 against the stop-loss, from Tradepedia\'s own levels', () => {
  assert.equal(rules.rrOf(98000, 97000, 100000), 2);
  assert.equal(rules.rrOf(1.1, 1.105, 1.0875), 2.5, 'a sell');
  assert.equal(rules.rrOf(1, 1, 2), null, 'no stop distance');
  const it = setup({ t1Away: 1500 });
  it.signal.tp = it.tp_raw.t3; it.signal.target = 't3';
  assert.equal(rules.rr1(it), 1.5, 'always target 1, whatever target the desk takes profit at');
  assert.equal(rules.rr1({ source: 'manual', signal: { direction: 'SELL', entry: null, sl: 110, tp: 70 } }, { bid: 100, ask: 101 }), 3);
  assert.equal(rules.passes(1.99, 2), false);
  assert.equal(rules.passes(2, 2), true);
});

test('a signal under 1:2 is never traded, autopilot on or off', async () => {
  mem.clear();
  let item = await engine.assess(setup({ t1Away: 1500 }));
  assert.equal(item.status, 'skipped');
  assert.equal(item.skip_by, 'rr');
  assert.equal(item.rr1, 1.5);
  assert.equal(item.skip_reason, 'risk-to-reward 1:1.5 at target 1 is below 1:2');
  mem.clear();
  item = await engine.assess(setup({ t1Away: 1500, settings: { autopilot: false } }));
  assert.equal(item.status, 'skipped', 'no card waits for an OK either');
  assert.equal((await paper.positions()).length, 0);
});

test('the rulebook takes an activated 1:2 signal at once, with no model and no learning', async () => {
  mem.clear();
  const item = await engine.assess(setup({ t1Away: 2000 }));
  assert.equal(item.status, 'executed', JSON.stringify({ r: item.reviews, x: item.rejects, s: item.skip_reason }));
  assert.equal(item.auto, true);
  assert.equal(item.auto_by, 'rulebook');
  assert.equal(item.ml, null);
  const p = (await paper.positions()).find((x) => x.id === item.id);
  assert.ok(p, 'on the paper account');
  assert.ok(Math.abs(item.risk_pct - 1) <= 0.2 + 1e-9, `stop-loss loses about 1% of equity, got ${item.risk_pct}%`);
});

test('with autopilot off, a signal that passes the rules waits for your OK', async () => {
  mem.clear();
  const item = await engine.assess(setup({ settings: { autopilot: false } }));
  assert.equal(item.status, 'pending');
  assert.equal(item.rr1, 2);
});

test('the model, when chosen, still needs the 1:2 rule, then a profit after the spread', async () => {
  mem.clear();
  learn.score = async () => ({ ready: true, p: 0.3, ev: 0.2, rr: 2 });
  let item = await engine.assess(setup({ settings: { autoBy: 'model' } }));
  assert.equal(item.status, 'executed', 'a 30% chance is fine: "Lowest chance to win" is gone');
  assert.equal(item.auto_by, 'model');
  mem.clear();
  learn.score = async () => ({ ready: true, p: 0.6, ev: -0.1, rr: 2 });
  item = await engine.assess(setup({ settings: { autoBy: 'model' } }));
  assert.equal(item.status, 'skipped');
  learn.score = async () => null;
});

test('stop-loss = 1% of equity: the nearest lot step, never further than 20% from it', () => {
  const EURUSD = { name: 'EURUSD', digits: 5, tick_size: 0.00001, tick_value_loss: 1, contract_size: 100000,
    volume_min: 0.01, volume_max: 50, volume_step: 0.01, commission_per_lot: 0, slippage_ticks: 0 };
  const r = rules.riskRules(require('./risk').RULES, { riskPct: 1, maxOpenRisk: 20 });
  assert.deepEqual([r.minPct, r.targetPct, r.maxPct], [0.8, 1, 1.2]);
  // 37 pips: 0.027 lot is exactly 1%; 0.03 lot = 1.11% is nearer than 0.02 lot = 0.74%
  let s = sizePosition({ equity: 1000, entry: 1.1, stopLoss: 1.0963, spec: EURUSD, rules: r });
  assert.equal(s.ok, true); assert.equal(s.volume, 0.03);
  // 43 pips: 0.023 lot is 1%; 0.02 lot = 0.86% is nearer than 0.03 lot = 1.29%
  s = sizePosition({ equity: 1000, entry: 1.1, stopLoss: 1.0957, spec: EURUSD, rules: r });
  assert.equal(s.ok, true); assert.equal(s.volume, 0.02);
  // 150 pips: even 0.01 lot loses 1.5%, more than 1.2%: not taken
  s = sizePosition({ equity: 1000, entry: 1.1, stopLoss: 1.085, spec: EURUSD, rules: r });
  assert.equal(s.ok, false); assert.match(s.reason, /^risk above 1\.2%: even the minimum 0\.01 lot risks 1\.50%/);
});

test('Cancelled by Tradepedia: a card waiting for an OK is withdrawn, an open trade is closed', async () => {
  mem.clear();
  const waiting = await engine.assess(setup({ settings: { autopilot: false }, id: 'tp-RULECANCEL01', uid: 'UC1' }));
  assert.equal(waiting.status, 'pending');
  const open = await engine.assess(setup({ id: 'tp-RULECANCEL02', uid: 'UC2' }));
  assert.equal(open.status, 'executed');
  quote = { bid: 98100, ask: 98140 };
  const out = await engine.cancelSignals(['UC1', 'UC2']);
  assert.deepEqual(out, { withdrawn: 1, closed: 1 });
  assert.equal((await getItem('tp-RULECANCEL01')).status, 'cancelled');
  assert.equal((await paper.positions()).length, 0);
  const rec = (await paper.closedTrades())[0];
  assert.equal(rec.reason, 'cancelled by Tradepedia');
});

test('a waiting card whose signal Tradepedia has since cancelled is swept away', async () => {
  mem.clear();
  const waiting = await engine.assess(setup({ settings: { autopilot: false }, id: 'tp-RULESWEEP001', uid: 'US1' }));
  assert.equal(waiting.status, 'pending');
  detailRaw = { ...waiting.tp_raw, currentStatus: 'Cancelled' };
  assert.equal(await engine.sweepPending(), 1);
  assert.equal((await getItem('tp-RULESWEEP001')).status, 'cancelled');
  detailRaw = {};
});

test('a signal already Cancelled when the desk sees it is not traded', async () => {
  mem.clear();
  const it = setup({ id: 'tp-RULECANCEL03', uid: 'UC3' });
  it.tp_raw.currentStatus = 'Cancelled';
  const item = await engine.assess(it);
  assert.equal(item.status, 'finished');
  assert.match(item.finish_note, /^Tradepedia cancelled the signal/);
});

test('settings: rulebook by default, the 1:2 rule clamped, the rulebook\'s start time kept', async () => {
  const d = settings.clean({});
  assert.equal(d.autoBy, 'rulebook'); assert.equal(d.minRR, 2); assert.equal(d.riskPct, 1);
  assert.equal(settings.clean({ minRR: 9 }).minRR, 5);
  assert.equal(settings.clean({ minRR: null }).minRR, 2);
  assert.equal(settings.clean({ autoBy: 'nonsense' }).autoBy, 'rulebook');
  mem.clear();
  mem.set(K.settings, { autopilot: true, autoBy: 'model' });
  const a = await settings.update({ autoBy: 'rulebook' });
  assert.ok(a.rulesSince, 'starts when autopilot starts following the rulebook');
  const b = await settings.update({ maxOpenRisk: 10 });
  assert.equal(b.rulesSince, a.rulesSince, 'other changes keep it');
});

test('research: what passing signals did, against the rest, by Tradepedia\'s record', () => {
  const T = (ms) => serverTime(ms);
  const t0 = Date.parse('2026-12-04T10:00:00Z');
  const row = (k, t1Away, end) => ({ u: 'R' + k, s: 'EURUSD', cls: 'fx', d: 'BUY', raw: { uid: 'R' + k, symbol: 'EURUSD', timeframe: 'H1',
    en: 1.1, s2: 1.099, t1: 1.1 + t1Away, t2: 1.1 + 2 * t1Away, t3: 1.1 + 3 * t1Away, activationDate: T(t0 + k * 60000),
    ...(end === 'target' ? { reachedT1Date: T(t0 + k * 60000 + 3600000), currentStatus: 'Target 1' } : {}),
    ...(end === 'stop' ? { reachedStopDate: T(t0 + k * 60000 + 3600000), currentStatus: 'Stop' } : {}) } });
  const rows = [row(1, 0.002, 'target'), row(2, 0.002, 'stop'), row(3, 0.003, 'target'), row(4, 0.002, null),
    row(5, 0.001, 'target'), row(6, 0.0015, 'stop')];
  const r = rules.research(rows, { minRR: 2 });
  assert.equal(r.pass.n, 4); assert.equal(r.pass.finished, 3); assert.equal(r.pass.running, 1);
  assert.equal(r.pass.target, 2); assert.equal(r.pass.stop, 1);
  assert.equal(r.pass.avg_r, Number(((2 + -1 + 3) / 3).toFixed(3)));
  assert.equal(r.fail.n, 2); assert.equal(r.fail.target, 1); assert.equal(r.fail.stop, 1);
  assert.equal(r.all.n, 6);
});
