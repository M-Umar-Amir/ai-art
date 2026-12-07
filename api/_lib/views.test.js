// node --test api/_lib/views.test.js — the kill switch per market on epical.art/trade (7 Dec 2026):
// "Consider buying" / "Consider selling" on one market stops signals the other way, withdraws cards
// waiting for an OK, closes open trades the other way when asked, and feeds the model.
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  mget: async (...ks) => ks.flat().map((k) => clone(mem.get(k)) ?? null),
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hset: async (k, obj) => { const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hget: async (k, f) => clone((mem.get(k) || {})[f]) ?? null,
  hdel: async (k, ...fs) => { const h = mem.get(k) || {}; let n = 0; for (const f of fs) { if (f in h) n++; delete h[f]; } return n; },
  lpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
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

let quote = { bid: 98000, ask: 98040 };
const market = require('./market');
market.quote = async () => ({ ...quote, mid: (quote.bid + quote.ask) / 2, time: new Date(), feed: 'test' });
market.candles = async () => ({ feed: 'tp', candles: [], tfSec: 300 });
require('./registry').ensure = async (name) => ({ symbol: name, confident: true });
require('./registry').ready = async () => {};
const tradepedia = require('./tradepedia');
tradepedia.detail = async () => ({ raw: {}, candles: [] });
tradepedia.configured = () => false;
tradepedia.currentPrice = async () => { throw new Error('offline'); };
const learn = require('./learn');
const realScore = learn.score;
learn.score = async () => null;
learn.catalogClass = async () => 'crypto';
require('./rulebook').load = async () => null;
const { INSTRUMENTS } = require('./instruments');

const views = require('./views');
const engine = require('./engine');
const paper = require('./paper');
const { K } = store;
const pad = (n) => String(n).padStart(2, '0');
const serverTime = (ms) => { const d = new Date(ms + 2 * 3600000);
  return `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };

// A BTCUSD signal that has just activated (1:2 at target 1), buy or sell.
function signal({ dir = 'BUY', id = 'tp-VIEW00000001', uid = 'V1', settings: st = {} } = {}) {
  INSTRUMENTS.BTCUSD.spread = 40;
  quote = { bid: 98000, ask: 98040 };
  mem.set(K.balance, mem.get(K.balance) ?? 1000);
  mem.set(K.meta, { start_balance: 1000, currency: 'USD' });
  mem.set(K.settings, { autopilot: true, autoBy: 'rulebook', mt5: false, ...st });
  const now = Date.now() - 60000, buy = dir === 'BUY';
  const raw = { uid, symbol: 'BTCUSD', timeframe: 'H1', name: 'Breakout', currentStatus: 'Activated',
    en: 98000, s2: buy ? 97000 : 99000, t1: buy ? 100000 : 96000, t2: buy ? 101000 : 95000, t3: buy ? 102000 : 94000, activationDate: serverTime(now) };
  return { id, source: 'tradepedia', created_at: new Date(now).toISOString(), status: 'received', tp_raw: raw,
    signal: { symbol: 'BTCUSD', direction: dir, entry: 98000, sl: raw.s2, tp: raw.t1, target: 't1', provider_id: uid } };
}

test('a view lasts its time, is logged when it ends, and records how far the price went its way', async () => {
  mem.clear();
  const t0 = Date.UTC(2026, 11, 7, 8);
  const v = await views.set({ symbol: 'GOLD', side: 'SELL', hours: 4, price: 3800, now: t0 });
  assert.equal(v.until, new Date(t0 + 4 * 3600000).toISOString());
  assert.equal((await views.list({ now: t0 + 3600000 })).length, 1);
  assert.equal(views.moveOf(v, 3762), 1, 'a sell view gains 1% when the price falls 1%');
  // time up: moved to the log at its end time, with the price then
  assert.equal((await views.list({ now: t0 + 5 * 3600000, priceOf: async () => 3838 })).length, 0);
  const [rec] = await views.history();
  assert.equal(rec.end_reason, 'time up');
  assert.equal(rec.ended_at, v.until);
  assert.equal(rec.move, -1);
  // until cleared: no end time; clearing logs it
  await views.set({ symbol: 'SOLUSD', side: 'BUY', hours: 0, price: 60, now: t0 });
  assert.equal((await views.list({ now: t0 + 400 * 3600000 })).length, 1);
  const cleared = await views.clear('solusd', { price: 63, now: t0 + 2 * 3600000 });
  assert.equal(cleared.move, 5);
  assert.equal((await views.list()).length, 0);
});

test('the model input: which view was on when a signal activated', async () => {
  const t0 = Date.UTC(2026, 11, 7, 8);
  const tl = views.timeline([{ symbol: 'GOLD', side: 'SELL', at: new Date(t0).toISOString(), until: null }],
    [{ symbol: 'BTCUSD', side: 'BUY', at: new Date(t0 - 10 * 3600000).toISOString(), ended_at: new Date(t0 - 5 * 3600000).toISOString() }]);
  assert.equal(views.signAt(tl, ['GOLD'], t0 + 1000, 'SELL'), 1);
  assert.equal(views.signAt(tl, ['gold'], t0 + 1000, 'BUY'), -1);
  assert.equal(views.signAt(tl, ['GOLD'], t0 - 1000, 'BUY'), 0, 'before the view');
  assert.equal(views.signAt(tl, ['BTCUSD'], t0 - 6 * 3600000, 'BUY'), 1);
  assert.equal(views.signAt(tl, ['BTCUSD'], t0, 'BUY'), 0, 'after it ended');
  const row = { raw: { en: 100, s2: 99, t1: 102, timeframe: 'H1', score: 7, trendQuality: 5 } };
  assert.equal(learn.modelFeatures(row, 't1', 0.1, -1).your_view, -1);
  assert.equal(learn.modelFeatures(row, 't1', 0.1).your_view, 0);
  assert.ok(learn.MODEL_INPUTS.includes('your_view'));
});

test('a signal the other way from your view is not traded; the same way goes through the rulebook', async () => {
  mem.clear();
  await views.set({ symbol: 'BTCUSD', side: 'SELL', hours: 24, price: 98000 });
  const buy = await engine.assess(signal({ dir: 'BUY' }));
  assert.equal(buy.status, 'skipped');
  assert.equal(buy.skip_by, 'view');
  assert.equal(buy.skip_reason, 'your kill switch on BTCUSD says consider selling');
  assert.deepEqual([buy.view.side, buy.view.agrees], ['SELL', false]);
  const sell = await engine.assess(signal({ dir: 'SELL', id: 'tp-VIEW00000002', uid: 'V2' }));
  assert.equal(sell.status, 'executed', JSON.stringify({ r: sell.rejects, s: sell.suspends, k: sell.skip_reason }));
  assert.equal(sell.view.agrees, true);
});

test('setting a view withdraws cards the other way and closes open trades the other way when asked', async () => {
  mem.clear();
  const open = await engine.assess(signal({ dir: 'BUY' }));                                               // autopilot fills it
  assert.equal(open.status, 'executed');
  const waiting = await engine.assess(signal({ dir: 'BUY', id: 'tp-VIEW00000003', uid: 'V3', settings: { autopilot: false } }));
  assert.equal(waiting.status, 'pending');
  // approving by hand against the view is refused
  await views.set({ symbol: 'BTCUSD', side: 'SELL', hours: 24, price: 98000 });
  const refused = await engine.approve(await getItem(waiting.id));
  assert.match(refused.conflict, /kill switch on BTCUSD says consider selling: clear it first/);
  await views.clear('BTCUSD');

  let out = await engine.setView({ symbol: 'BTCUSD', side: 'SELL', hours: 24, closeOpposite: false });
  assert.deepEqual(out.withdrawn, [waiting.id]);
  assert.equal(out.closed.length, 0);
  assert.equal((await getItem(waiting.id)).skip_by, 'view');
  assert.equal((await paper.positions()).length, 1, 'open trade kept: the box was not ticked');
  assert.equal(out.view.price, 98020, 'price when set (the desk feed when Tradepedia is offline)');

  out = await engine.setView({ symbol: 'BTCUSD', side: 'SELL', hours: 24, closeOpposite: true });
  assert.equal(out.closed.length, 1);
  assert.equal((await paper.positions()).length, 0);
  const [rec] = await paper.closedTrades(5);
  assert.equal(rec.reason, 'closed by your kill switch');
  // a renewed view logs the earlier one
  assert.equal((await views.history())[0].end_reason, 'renewed');

  const cleared = await engine.setView({ symbol: 'btcusd', side: null });
  assert.ok(cleared.cleared);
  assert.match((await engine.setView({ symbol: 'BTCUSD', side: null })).error, /no kill switch/);
  assert.match((await engine.setView({ symbol: '', side: 'BUY' })).error, /pick a market/);
});

test('the model reads the view on the card', async () => {
  learn.score = realScore;
  mem.clear();
  // with no stored model it says so; the view does not break scoring
  const s = await learn.score({ ...signal({ dir: 'BUY' }), view: { side: 'SELL', agrees: false } }, { cls: 'crypto' });
  assert.equal(s.ready, false);
  learn.score = async () => null;
});
