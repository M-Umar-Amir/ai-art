// node --test api/_lib/tvhook.test.js — the TradingView webhook: key, one run per gap, answers before the runs finish
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.TV_HOOK_ON = '1';   // the older tests below check the 2-minute mode
// Only the handler is tested, with its own stand-ins; Vercel's package does nothing outside Vercel and need not be installed here.
const Module = require('node:module'), load = Module._load;
Module._load = function (id, ...rest) { return id === '@vercel/functions' ? { metric() {}, waitUntil() {} } : load.call(this, id, ...rest); };
const { handler } = require('./tvhook');

function fakeRes() { const r = { code: 0, body: null, headers: {} }; r.setHeader = (k, v) => { r.headers[k] = v; }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; }
function deps() {
  const store = new Map(), calls = [], pending = [];
  return { calls, pending, store,
    db: () => ({ set: async (k, v, o) => { if (o && o.nx && store.has(k)) return null; store.set(k, v); return 'OK'; } }),
    runDesk: async (t, tag) => { calls.push(['desk', t, tag]); }, runExp: async (t, tag) => { calls.push(['exp', t, tag]); },
    later: (p) => pending.push(p) };
}

test('tv-hook: wrong or missing key is refused; GET is refused', async () => {
  process.env.TV_HOOK_KEY = 'k'.repeat(32);
  const d = deps(), h = handler(d);
  let r = fakeRes(); await h({ method: 'POST', body: { key: 'nope' } }, r); assert.equal(r.code, 401);
  r = fakeRes(); await h({ method: 'POST', body: 'not json' }, r); assert.equal(r.code, 401);
  r = fakeRes(); await h({ method: 'GET', body: {} }, r); assert.equal(r.code, 405);
  assert.equal(d.calls.length, 0);
});

test('tv-hook: the right key runs both checks once per gap (JSON object or text body)', async () => {
  process.env.TV_HOOK_KEY = 'k'.repeat(32);
  const d = deps(), h = handler(d);
  let r = fakeRes(); await h({ method: 'POST', body: JSON.stringify({ key: 'k'.repeat(32), ticker: 'BTCUSD', close: 101000, time: '2026-12-14T08:00:00Z' }) }, r);
  assert.equal(r.code, 200); assert.equal(r.body.ran, true);
  await Promise.all(d.pending);
  assert.deepEqual(d.calls.map((c) => c[0]).sort(), ['desk', 'exp']);
  assert.match(d.calls[0][2], /BTCUSD 101000/);
  r = fakeRes(); await h({ method: 'POST', body: { key: 'k'.repeat(32) } }, r);
  assert.equal(r.code, 200); assert.equal(r.body.ran, false, 'a second alert inside the gap does nothing');
  assert.equal(d.calls.length, 2);
});

test('21 Dec: hourly mode (default): the hook answers at once and runs nothing; TV_HOOK_ON=1 brings the runs back', async () => {
  process.env.TV_HOOK_KEY = 'k'.repeat(32);
  const d = deps(), h = handler(d);
  delete process.env.TV_HOOK_ON;
  let r = fakeRes(); await h({ method: 'POST', body: { key: 'k'.repeat(32) } }, r);
  assert.equal(r.code, 200); assert.equal(r.body.ran, false); assert.equal(d.store.size, 0); assert.equal(d.pending.length, 0);
  process.env.TV_HOOK_ON = '1';
  r = fakeRes(); await h({ method: 'POST', body: { key: 'k'.repeat(32) } }, r);
  assert.equal(r.body.ran, true);
});
