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

test('first run only marks old setups as seen; then only trades a bot TOOK are sent (19 Dec: entry + exit only)', async () => {
  mem.clear();
  log(experiment.X.log('ta'), { id: 'g1', at: iso(30), market: 'Gold', side: 'SELL', tf: 'H1', act: 'took', stop: 3840, why: 'wave 5 top' });
  const p = phone();
  const r0 = await notify.run(NOW, { send: p.send });
  assert.equal(r0.first, true); assert.equal(p.got.length, 0);
  log(experiment.X.log('ta'), { id: 'g2', at: iso(5), market: 'Silver', side: 'BUY', tf: 'H1', act: 'took', stop: 30.1, why: 'textbook' });
  log(versions.X.log('apv2'), { id: 'g2b', at: iso(5), market: 'Silver', side: 'BUY', tf: 'H1', act: 'blocked', why: 'open risk cap' });
  log(experiment.X.log('usd'), { id: 'u1', at: iso(5), market: 'EURUSD', side: 'BUY', tf: 'H1', act: 'passed', why: 'dollar hardly moved' });
  log(experiment.X.log('ta'), { id: 'tp-1', at: iso(5), market: 'Oil', side: 'BUY', act: 'took' });   // Tradepedia: never
  const r1 = await notify.run(NOW, { send: p.send });
  assert.equal(r1.sent, 1, 'the skipped EURUSD setup is no longer sent');
  const silver = p.got[0];
  assert.equal(silver.title, 'Silver · Buy · taken by Chart reader 5');
  assert.match(silver.body, /Why: Textbook/); assert.match(silver.body, /Also: A\+ V2 held back/);
  assert.equal(silver.data.url, '/trade?trade=' + encodeURIComponent('ta:g2'));
  const again = await notify.run(NOW + 60000, { send: p.send });
  assert.equal(again.sent, 0); assert.equal(again.same, true);
});

test('exits: the first run with exits only marks old closes; a new close is sent once with its result', async () => {
  mem.clear(); mem.set(notify.K.init, 'x');
  log(experiment.X.closed('ta'), { id: 'c0', market: 'Gold', direction: 'SELL', entry: 3800, exit: 3790, pnl: 20, closed_at: iso(40), reason: 'target' });
  const p = phone();
  assert.equal((await notify.run(NOW, { send: p.send })).sent, 0, 'old closes are not sent when exits switch on');
  log(experiment.X.closed('ta'), { id: 'c1', market: 'Silver', direction: 'BUY', entry: 30, exit: 29.5, pnl: -41.5, closed_at: iso(2), reason: 'stop-loss hit', balance_after: 2101.2 });
  const r = await notify.run(NOW + 60000, { send: p.send });
  assert.equal(r.sent, 1);
  assert.equal(p.got[0].title, 'Silver · Buy closed · -$41.50 · Chart reader 5');
  assert.match(p.got[0].body, /In at 30, out at 29\.5\. Stop-loss hit\. Balance \$2101\.20/);
  assert.equal(p.got[0].data.url, '/trade?trade=' + encodeURIComponent('ta:c1'));
  assert.equal((await notify.run(NOW + 120000, { send: p.send })).sent, 0);
});

test('levels: entry only, exit only, off; old levels read as both; bad level refused', async () => {
  mem.clear(); mem.set(notify.K.init, 'x'); mem.set(notify.K.initX, 'x');
  assert.ok((await notify.setConfig({ level: 'loud' })).error);
  mem.set(notify.K.cfg, { level: 'taken' });
  assert.equal((await notify.config()).level, 'both');
  await notify.setConfig({ level: 'entry' });
  log(experiment.X.log('ta'), { id: 'g', at: iso(5), market: 'Gold', side: 'SELL', act: 'took' });
  log(experiment.X.closed('ta'), { id: 'c', market: 'Oil', direction: 'BUY', pnl: 5, closed_at: iso(3) });
  const p = phone();
  assert.equal((await notify.run(NOW, { send: p.send })).sent, 1);
  assert.match(p.got[0].title, /^Gold/);
  await notify.setConfig({ level: 'exit' });
  log(experiment.X.log('ta'), { id: 'h', at: iso(1), market: 'Silver', side: 'SELL', act: 'took' });
  log(experiment.X.closed('ta'), { id: 'd', market: 'Copper', direction: 'SELL', pnl: -3, closed_at: iso(1) });
  assert.equal((await notify.run(NOW + 1000, { send: p.send })).sent, 1);
  assert.match(p.got[1].title, /^Copper · Sell closed/);
  await notify.setConfig({ level: 'off' });
  log(experiment.X.log('ta'), { id: 'i', at: iso(0), market: 'BTC', side: 'SELL', act: 'took' });
  assert.equal((await notify.run(NOW + 2000, { send: p.send })).sent, 0);
});

test('flood guard: 10 alerts a run plus one "more" alert; old (over a day) ignored; send latest re-sends', async () => {
  mem.clear(); mem.set(notify.K.init, 'x');
  for (let i = 0; i < 14; i++) log(experiment.X.log('ta'), { id: `s${i}`, at: iso(20 + i), market: `M${i}`, side: 'BUY', act: 'took' });
  log(experiment.X.log('ta'), { id: 'old', at: iso(25 * 60), market: 'Old', side: 'BUY', act: 'took' });
  const p = phone();
  const r = await notify.run(NOW, { send: p.send });
  assert.equal(p.got.length, notify.MAX_PER_RUN + 1);
  assert.equal(p.got.at(-1).title, '4 more trade alerts');
  assert.ok(!p.got.some((m) => /Old/.test(m.title)));
  assert.equal(r.alerts, 11);
  const p2 = phone();
  const t = await notify.sendLatest(5, NOW, { send: p2.send });
  assert.equal(t.sent, 5); assert.equal(p2.got.at(-1).title, 'M0 · Buy · taken by Chart reader 5');   // newest last
  assert.equal((await notify.feed())[0].test, true);
});
