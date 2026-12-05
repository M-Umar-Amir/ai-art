// node --test api/_lib/easync.test.js — an MT5 order reaches only one EA copy (in-memory store).
const test = require('node:test');
const assert = require('node:assert/strict');

// @vercel/functions is not installed in every checkout: a stand-in with the two calls trade.js uses.
const Module = require('module');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (req, ...rest) { return req === '@vercel/functions' ? 'vercel-functions-stub' : resolve.call(this, req, ...rest); };
require.cache['vercel-functions-stub'] = { id: 'vercel-functions-stub', filename: 'vercel-functions-stub', loaded: true,
  exports: { metric() {}, waitUntil() {} } };

const mem = new Map();
const real = require('./store');
require.cache[require.resolve('./store')].exports = { ...real,
  db: () => ({
    get: async (k) => mem.get(k) ?? null,
    mget: async (...ks) => ks.map((k) => mem.get(k) ?? null),
    set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, v); return 'OK'; },
  }) };
const engine = require('./engine');
engine.quickPoll = async () => null;                       // no Tradepedia in tests
process.env.TRADE_AGENT_TOKEN = 'agent-token-for-tests';
const handler = require('../trade');

function sync() {
  return new Promise((resolve) => {
    const res = { headers: {}, code: 200, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; },
      send(t) { resolve(t); }, json(o) { resolve(JSON.stringify(o)); } };
    handler({ method: 'POST', query: { op: 'ea-sync' }, headers: { authorization: 'Bearer agent-token-for-tests' }, body: {} }, res);
  });
}

test('two EA copies checking in at the same moment: only one gets the order', async () => {
  mem.set(real.K.inbox, { orders: [{ id: 'tp-ONE', symbol: 'AXSUSD', side: 'SELL', sl: 0.5, tp: 0.4, risk: 1, at: Date.now() }], closes: [] });
  const replies = await Promise.all([sync(), sync(), sync()]);
  const got = replies.filter((t) => /\nORDER\|tp-ONE\|/.test(t));
  assert.equal(got.length, 1, replies.join('\n---\n'));
  assert.ok(replies.every((t) => t.startsWith('OK|')));
});
