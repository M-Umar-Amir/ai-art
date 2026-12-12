// The Tradepedia paper reset (12 Dec 2026): closes all, archives, starts $1,000; refuses a second run the same day.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
// @vercel/functions (metric, waitUntil) is not installed for local tests: a stand-in that does nothing
const Module = require('module');
const load0 = Module._load;
Module._load = function (req, ...a) { return req === '@vercel/functions' ? { metric() {}, waitUntil() {} } : load0.call(this, req, ...a); };

test('paper-reset closes every open trade, archives the history and starts a clean $1,000', async () => {
  const mem = new Map();
  const cl = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
  const redis = {
    get: async (k) => cl(mem.get(k)) ?? null,
    set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, cl(v)); return 'OK'; },
    del: async (...ks) => { for (const k of ks.flat()) mem.delete(k); return 1; },
    incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
    hset: async (k, o) => { mem.set(k, { ...(mem.get(k) || {}), ...cl(o) }); return 1; },
    hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? cl(h) : null; },
    hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
    lpush: async (k, v) => { const l = mem.get(k) || []; l.unshift(cl(v)); mem.set(k, l); return l.length; },
    lrange: async (k, a, b) => cl((mem.get(k) || []).slice(a, b + 1)),
    ltrim: async () => 'OK', zadd: async () => 1, zrem: async () => 1,
  };
  const store = require('./store');
  require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
  const registry = require('./registry'); registry.ready = async () => {}; registry.ensure = async () => null;
  const market = require('./market');
  market.quote = async (sym) => (sym === 'GOLD' ? { bid: 4010, ask: 4010.3, mid: 4010.15 } : { bid: 1.17, ask: 1.17012, mid: 1.17006 });
  const { INSTRUMENTS } = require('./instruments');
  assert.ok(INSTRUMENTS.GOLD && INSTRUMENTS.EURUSD, 'GOLD and EURUSD specs');
  mem.set('paper:balance', 245.94);
  mem.set('paper:meta', { start_balance: 1000, currency: 'USD', created_at: '2026-11-20T00:00:00Z' });
  mem.set('paper:positions', {
    a: { id: 'a', symbol: 'GOLD', direction: 'BUY', volume: 0.01, entry: 4000, sl: 3990, risk_amount: 10, opened_at: '2026-12-10T00:00:00Z' },
    b: { id: 'b', symbol: 'EURUSD', direction: 'SELL', volume: 0.01, entry: 1.172, sl: 1.175, risk_amount: 3, opened_at: '2026-12-10T00:00:00Z' } });
  mem.set('paper:closed', [{ id: 'old1', pnl: -5 }, { id: 'old2', pnl: 7 }]);
  mem.set('ml:rows', { keep: 1 });
  mem.set('trade:managelock', 1);                             // the throttle, held: must not block the reset
  const handler = require(path.join('..', 'trade.js'));
  process.env.TRADE_APPROVER_KEY = process.env.TRADE_APPROVER_KEY || 'k-test';
  const call = async (bodyObj) => {
    let code = 0, out = null;
    const res = { setHeader() {}, status(c) { code = c; return this; }, json(j) { out = j; return this; } };
    await handler({ method: 'POST', query: { op: 'paper-reset' }, headers: { authorization: `Bearer ${process.env.TRADE_APPROVER_KEY}` }, body: bodyObj }, res);
    return { code, out };
  };
  assert.equal((await call({})).code, 400);
  const r = await call({ confirm: 'RESET-1000' });
  assert.equal(r.code, 200, JSON.stringify(r.out));
  assert.equal(r.out.closed.length, 2);
  assert.equal(mem.get('paper:balance'), 1000);
  assert.equal(mem.has('paper:closed'), false);
  assert.equal(Object.keys(mem.get('paper:positions') || {}).length, 0);
  const arch = mem.get(r.out.archive);
  assert.equal(arch.closed.length, 4);                       // 2 old + 2 closed at the reset
  assert.equal(arch.balance_before_closes, 245.94);
  assert.equal(mem.get('paper:meta').start_balance, 1000);
  assert.equal(mem.get('paper:meta').previous.final_balance, arch.balance_after_closes);
  assert.deepEqual(mem.get('ml:rows'), { keep: 1 });           // learning untouched
  assert.equal(mem.has('paper:resetlock'), false);
  assert.equal((await call({ confirm: 'RESET-1000' })).code, 409);   // once a day
});
