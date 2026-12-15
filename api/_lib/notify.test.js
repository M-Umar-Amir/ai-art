// node --test api/_lib/notify.test.js — signal alerts (13 Dec 2026): every new setup on Signals goes to the phone once.
// in-memory Redis, fake phones.
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  expire: async () => 1,
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hincrby: async (k, f, by) => { const h = mem.get(k) || {}; h[f] = Number(h[f] || 0) + by; mem.set(k, h); return h[f]; },
  hset: async (k, obj) => { const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hget: async (k, f) => { const h = mem.get(k); return h && f in h ? clone(h[f]) : null; },
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  ltrim: async (k, a, b) => { mem.set(k, (mem.get(k) || []).slice(a, b + 1)); return 'OK'; },
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
const notify = require('./notify');
const experiment = require('./experiment');
const versions = require('./versions');
const NOW = Date.UTC(2026, 11, 14, 10);
const iso = (minAgo) => new Date(NOW - minAgo * 60000).toISOString();
const phone = () => { const got = []; return { got, send: async (m) => { got.push(m); return { sent: 1, phones: 1 }; } }; };
const log = (k, ...es) => mem.set(k, [...es, ...(mem.get(k) || [])]);

test('first run only marks old setups as seen; then each new setup is sent once, bots merged', async () => {
  mem.clear();
  log(experiment.X.log('ta'), { id: 'g1', at: iso(30), market: 'Gold', side: 'SELL', tf: 'H1', act: 'took', stop: 3840, why: 'wave 5 top' });
  const p = phone();
  const r0 = await notify.run(NOW, { send: p.send });
  assert.equal(r0.first, true); assert.equal(p.got.length, 0);
  // a new candle: Chart reader 5 took it, A+ V2 held it; plus a skipped one
  log(experiment.X.log('ta'), { id: 'g2', at: iso(5), market: 'Silver', side: 'BUY', tf: 'H1', act: 'took', stop: 30.1, why: 'textbook' });
  log(versions.X.log('apv2'), { id: 'g2b', at: iso(5), market: 'Silver', side: 'BUY', tf: 'H1', act: 'blocked', why: 'open risk cap' });
  log(experiment.X.log('usd'), { id: 'u1', at: iso(5), market: 'EURUSD', side: 'BUY', tf: 'H1', act: 'passed', why: 'dollar hardly moved' });
  log(experiment.X.log('ta'), { id: 'tp-1', at: iso(5), market: 'Oil', side: 'BUY', act: 'took' });   // Tradepedia: never
  const r1 = await notify.run(NOW, { send: p.send });
  assert.equal(r1.sent, 2);
  const silver = p.got.find((m) => /Silver/.test(m.title));
  assert.equal(silver.title, 'Silver · Buy · taken by Chart reader 5');
  assert.match(silver.body, /Why: Textbook/); assert.match(silver.body, /Also: A\+ V2 held back/); assert.match(silver.body, /Stop 30\.1 · 1-hour chart/);
  assert.match(silver.body, /Tap to open the trade/);
  // a tap opens the trade itself; a skipped setup opens the Signals tab on that setup (13 Dec)
  assert.equal(silver.data.url, '/trade?trade=' + encodeURIComponent('ta:g2'));
  const eur = p.got.find((m) => m.title === 'EURUSD · Buy setup · skipped');
  assert.ok(eur); assert.match(eur.data.url, /^\/trade\?tab=signals&setup=EURUSD/);
  const again = await notify.run(NOW + 60000, { send: p.send });
  assert.equal(again.sent, 0);   // nothing new: nothing resent
  assert.equal(again.same, true, "15 Dec: no new decision -> only the newest entry of each log is read");
  const f = await notify.feed();
  assert.equal(f.length, 2); assert.equal(f[0].sent, 1);
});

test('levels: taken-only skips held/skipped; off sends nothing; bad level refused', async () => {
  mem.clear(); mem.set(notify.K.init, 'x');
  assert.ok((await notify.setConfig({ level: 'loud' })).error);
  await notify.setConfig({ level: 'taken' });
  log(experiment.X.log('usd'), { id: 'u1', at: iso(5), market: 'EURUSD', side: 'BUY', act: 'passed' });
  log(experiment.X.log('ta'), { id: 'g', at: iso(5), market: 'Gold', side: 'SELL', act: 'took' });
  const p = phone();
  assert.equal((await notify.run(NOW, { send: p.send })).sent, 1);
  assert.equal(p.got[0].title, 'Gold · Sell · taken by Chart reader 5');
  await notify.setConfig({ level: 'off' });
  log(experiment.X.log('ta'), { id: 'h', at: iso(1), market: 'Silver', side: 'SELL', act: 'took' });
  assert.equal((await notify.run(NOW, { send: p.send })).sent, 0);
});

test('flood guard: 10 alerts a run plus one "more" alert; old (over a day) ignored; send latest re-sends', async () => {
  mem.clear(); mem.set(notify.K.init, 'x');
  for (let i = 0; i < 14; i++) log(experiment.X.log('ta'), { id: `s${i}`, at: iso(20 + i), market: `M${i}`, side: 'BUY', act: 'passed' });
  log(experiment.X.log('ta'), { id: 'old', at: iso(25 * 60), market: 'Old', side: 'BUY', act: 'took' });
  const p = phone();
  const r = await notify.run(NOW, { send: p.send });
  assert.equal(p.got.length, notify.MAX_PER_RUN + 1);
  assert.equal(p.got.at(-1).title, '4 more signals');
  assert.ok(!p.got.some((m) => /Old/.test(m.title)));
  assert.equal(r.alerts, 11);
  const p2 = phone();
  const t = await notify.sendLatest(5, NOW, { send: p2.send });
  assert.equal(t.sent, 5); assert.equal(p2.got.at(-1).title, 'M0 · Buy setup · skipped');   // newest last
  assert.equal((await notify.feed())[0].test, true);
});
