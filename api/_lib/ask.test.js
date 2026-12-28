// node --test api/_lib/ask.test.js — "Not sure? Ask me" (13 Dec 2026) and Chart reader 5 V3's views and closes by hand:
// in-memory Redis, stand-in prices, no phones (send is a stub).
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
const ask = require('./ask');
const versions = require('./versions');
const NOW = Date.UTC(2026, 11, 14, 10);
// The clock starts at NOW and keeps running, so views and alerts set at NOW do not expire as the real date moves on.
const realNow = Date.now, clockShift = NOW - realNow();
Date.now = () => realNow() + clockShift;
const noPhone = async () => ({ sent: 0, phones: 0 });
const priceIs = (v) => async () => ({ price: v, candles: [] });

test('close calls: chart readers at score 14, dollar bots near the 0.1% move, nothing else', () => {
  assert.equal(ask.closeCall({ score: 14 }, 'chart'), true);
  assert.equal(ask.closeCall({ score: 13 }, 'chart'), false);
  assert.equal(ask.closeCall({ score: 20 }, 'chart'), false);   // skipped for a hard reason (spread, open trade): never asked
  assert.equal(ask.closeUsd({ side: null, why: 'the dollar has hardly moved in 24 hours', usd24: -0.08, points: 0.1 }), true);
  assert.equal(ask.closeUsd({ side: null, why: 'the dollar has hardly moved in 24 hours', usd24: 0.03, points: 0.04 }), false);
  assert.equal(ask.closeUsd({ side: null, why: 'its link with the dollar is too weak lately', usd24: 0.2, points: 0.1 }), false);
  assert.equal(ask.closeCall({ score: 12 }, 'sc'), false);
});

test('limits: same market and side once a day, 3 a bot, 12 in all', async () => {
  mem.clear();
  assert.equal(await ask.allowed('ta', 'Gold', 'SELL', NOW), true);
  await ask.create({ engine: 'exp', bot: 'ta', botName: 'Chart reader 5', market: 'Gold', side: 'SELL', entry: 3800, stop: 3830 }, NOW, { send: noPhone });
  assert.equal(await ask.allowed('ta', 'Gold', 'SELL', NOW), false);
  assert.equal(await ask.allowed('ta', 'Gold', 'BUY', NOW), true);
  for (const mk of ['Silver', 'Oil']) await ask.create({ engine: 'exp', bot: 'ta', botName: 'x', market: mk, side: 'BUY', entry: 1, stop: 0.9 }, NOW, { send: noPhone });
  assert.equal(await ask.allowed('ta', 'Bitcoin', 'BUY', NOW), false);   // 3 for this bot today
  for (let i = 0; i < 9; i++) await ask.create({ engine: 'xv', bot: `b${i}`, botName: 'x', market: 'Gold', side: 'BUY', entry: 1, stop: 0.9 }, NOW, { send: noPhone });
  assert.equal(await ask.allowed('zz', 'Gold', 'BUY', NOW), false);      // 12 in all
  assert.equal(await ask.allowed('ta', 'Gold', 'SELL', NOW + 86400000), true);   // a new day
  const t = await ask.today(NOW);
  assert.equal(t.total, 12);
  assert.ok(t.questions.every((q) => !('token' in q) && !('p' in q)));
});

test('answers: wrong token refused, no = skipped, late = expired, yes opens once', async () => {
  mem.clear();
  const q = await ask.create({ engine: 'xv', bot: 'c5v2', botName: 'Chart reader 5 · V2', market: 'Gold', side: 'SELL', entry: 3800, stop: 3830 }, NOW, { send: noPhone });
  assert.equal((await ask.answer(q.id, 'nope', true, NOW)).status, 404);
  let opened = 0;
  const opener = async () => { opened++; return { ok: true, note: 'opened at 3799' }; };
  const a = await ask.answer(q.id, q.token, true, NOW + 60000, { opener });
  assert.equal(a.q.status, 'taken');
  assert.equal((await ask.answer(q.id, q.token, true, NOW + 70000, { opener })).already, true);
  assert.equal(opened, 1);
  const q2 = await ask.create({ engine: 'xv', bot: 'c5v2', botName: 'x', market: 'Silver', side: 'BUY', entry: 50, stop: 49 }, NOW, { send: noPhone });
  assert.equal((await ask.answer(q2.id, q2.token, false, NOW + 60000)).q.status, 'no');
  const q3 = await ask.create({ engine: 'xv', bot: 'c5v2', botName: 'x', market: 'Oil', side: 'BUY', entry: 70, stop: 69 }, NOW, { send: noPhone });
  const late = await ask.answer(q3.id, q3.token, true, NOW + ask.TTL_MS + 1000, { opener });
  assert.equal(late.late, true);
  assert.equal(late.q.status, 'expired');
  assert.equal(opened, 1);
});

const prepared = (over = {}) => ({ id: 'c5v2-GOLD-H1-1-a', symbol: 'GOLD', market: 'Gold', direction: 'SELL', volume: 0.02, vol0: 0.02, entry: 3800, sl: 3830, tp: null,
  risk_amount: 60, risk0: 60, opened_at: new Date(NOW).toISOString(), tf: 'H1', spread: 0.3, x: { mk: 'GOLD', yahoo: 'GC=F' }, why: 'textbook setup', ...over });

test('yes opens the prepared trade at the price then; refused past the stop or when it ran too far', async () => {
  mem.clear();
  const keys = { pos: 'xv:c5v2:pos', log: 'xv:c5v2:log', lock: 'xv:lock' };
  const q = { id: 'aq1', entry: 3800, p: prepared(), keys };
  const r = await ask.openPrepared(q, { fetchChart: priceIs(3795), nowMs: NOW + 60000 });
  assert.equal(r.ok, true);
  assert.equal(r.position.entry, 3795);
  assert.ok(Math.abs(r.position.risk_amount - 0.02 * 100 * (3830.3 - 3795)) < 0.05);
  assert.ok((await redis.hget('xv:c5v2:pos', 'c5v2-GOLD-H1-1-a')));
  assert.equal(mem.get('xv:c5v2:log')[0].act, 'took');
  assert.equal(mem.has('xv:lock'), false);                                          // lock released
  assert.match((await ask.openPrepared(q, { fetchChart: priceIs(3795) })).error, /already open/);
  mem.clear();
  assert.match((await ask.openPrepared(q, { fetchChart: priceIs(3831) })).error, /past the stop/);
  assert.match((await ask.openPrepared(q, { fetchChart: priceIs(3780) })).error, /too late/);   // ran 67% of the stop distance
  mem.set('xv:lock', 1);
  const busy = await ask.openPrepared(q, { fetchChart: priceIs(3795) }).catch((e) => ({ error: e.message }));
  assert.ok(busy.error || busy.ok);   // waits for the run's lock (released below in real life); here it gives up
}, { timeout: 30000 });

test('Chart reader 5 V3: consider selling blocks buys on that market, expires, and can close the buys', async () => {
  mem.clear();
  const v = versions.cleanViews({ GOLD: { side: 'SELL', until: new Date(NOW + 3600000).toISOString() }, OIL: { side: 'BUY', until: new Date(NOW - 1).toISOString() }, XXX: { side: 'BUY' } }, NOW);
  assert.deepEqual(Object.keys(v), ['GOLD']);
  assert.equal(versions.againstView({ views: v }, 'GOLD', 'BUY', NOW), true);
  assert.equal(versions.againstView({ views: v }, 'GOLD', 'SELL', NOW), false);
  assert.equal(versions.againstView({ views: v }, 'SILVER', 'BUY', NOW), false);
  // two open gold trades: a buy and a sell; "consider selling" + close the other way closes only the buy
  await redis.hset('xv:c5v3:pos', { b1: prepared({ id: 'b1', direction: 'BUY', entry: 3800, sl: 3770 }), s1: prepared({ id: 's1' }) });
  const out = await versions.setView({ market: 'GOLD', side: 'SELL', hours: 24, closeOther: true }, { fetchChart: priceIs(3810), nowMs: NOW });
  assert.equal(out.ok, true);
  assert.equal(out.views.GOLD.side, 'SELL');
  assert.equal(out.closed.closed.length, 1);
  assert.equal(out.closed.closed[0].id, 'b1');
  assert.ok(Math.abs(out.closed.closed[0].pnl - 0.02 * 100 * 10) < 0.01);         // bought 3800, closed 3810: +$20
  assert.equal(Number(mem.get('xv:c5v3:balance')), 20);
  assert.ok(mem.get('xv:c5v3:pos').s1);
  // the saved rules keep the view; the rules form does not wipe it
  await versions.setSettings({ risk: 1, exit: 'vol', markets: ['GOLD'], tfs: ['H1'] });
  assert.equal((await redis.get('xv:c5v3:settings')).views.GOLD.side, 'SELL');
  // clear it
  assert.deepEqual((await versions.setView({ market: 'GOLD', side: null }, { fetchChart: priceIs(3810), nowMs: NOW })).views, {});
});

test('close by hand: one trade, then all; a sell pays the spread to close', async () => {
  mem.clear();
  await redis.hset('xv:c5v3:pos', { s1: prepared({ id: 's1' }), s2: prepared({ id: 's2', market: 'Gold' }) });
  const one = await versions.closeManual('c5v3', { id: 's1' }, { fetchChart: priceIs(3790), nowMs: NOW });
  assert.equal(one.closed.length, 1);
  assert.ok(Math.abs(one.closed[0].pnl - 0.02 * 100 * (3800 - 3790.3)) < 0.01);   // sold 3800, bought back at 3790 + 0.3 spread
  assert.match((await versions.closeManual('c5v3', { id: 's1' }, { fetchChart: priceIs(3790) })).error, /no longer open/);
  const all = await versions.closeManual('c5v3', { all: true }, { fetchChart: priceIs(3790), nowMs: NOW });
  assert.equal(all.closed.length, 1);
  assert.equal(mem.get('xv:c5v3:pos') && Object.keys(mem.get('xv:c5v3:pos')).length, 0);
  assert.equal(mem.get('xv:c5v3:closed').length, 2);
  assert.equal(mem.get('xv:c5v3:log')[0].act, 'closed');
});

test('the same setup from two bots: one question, yes opens it in both', async () => {
  mem.clear();
  const sends = [];
  const send = async (pl) => { sends.push(pl); return { sent: 1 }; };
  const mk = (b) => ({ engine: 'exp', setup: 'Gold|SELL|123|H1', bot: b, botName: b, market: 'Gold', side: 'SELL', entry: 3800, stop: 3830,
    p: prepared({ id: `${b}-GOLD-a` }), keys: { pos: `x:${b}:pos`, log: `x:${b}:log`, lock: 'x:lock' } });
  const q1 = await ask.create(mk('ta'), NOW, { send });
  const q2 = await ask.create(mk('c5v2'), NOW + 60000, { send });
  assert.equal(sends.length, 1);
  assert.equal(q2.id, q1.id);
  assert.equal(q2.ps.length, 2);
  const r = await ask.answer(q1.id, q1.token, true, NOW + 120000, { opener: (q) => ask.openPrepared(q, { fetchChart: priceIs(3798), nowMs: NOW + 120000 }) });
  assert.equal(r.q.status, 'taken');
  assert.ok(mem.get('x:ta:pos')['ta-GOLD-a'] && mem.get('x:c5v2:pos')['c5v2-GOLD-a']);
  assert.equal(await ask.allowed('c5v2', 'Gold', 'SELL', NOW), false);
});
