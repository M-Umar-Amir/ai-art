// XM pricing (user 15 Dec: "$3 profit shown, a loss booked"; "all trades"): Close / Take profit book XM's live bid (buy) or
// ask (sell) put on the bots' price scale; the page can ask what that would book first; every run uses XM's live spread.
// In-memory Redis, stand-in prices and a stand-in XM feed.
const test = require('node:test');
const assert = require('node:assert/strict');
const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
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
const versions = require('./versions');
const xmspread = require('./xmspread');

const H = 3600000, NOW = Date.UTC(2026, 11, 14, 10, 30), GAP = 15;          // XM's gold sits $15 above Yahoo's futures here
// Yahoo: hourly closes 3790 (07:00-10:00 bars); XM's mid at each bar's end = Yahoo + 15 (xmlive's samples)
const yahoo = async () => ({ price: 3788, candles: [7, 8, 9].map((h) => ({ t: Date.UTC(2026, 11, 14, h), o: 3790, h: 3791, l: 3789, c: 3790 })) });
function seed() {
  mem.clear();
  mem.set('xm:live:GOLD', [8, 9, 10].map((h) => [Date.UTC(2026, 11, 14, h), 3790 + GAP]).reverse());
  versions.HOOKS.xmFeed = async () => ({ bid: 3804.7, ask: 3805.25 });   // XM now: spread 0.55
}
const pos = (over = {}) => ({ id: 's1', symbol: 'GOLD', market: 'Gold', direction: 'SELL', volume: 0.02, vol0: 0.02, entry: 3800, sl: 3830, tp: null,
  risk_amount: 60, risk0: 60, opened_at: new Date(NOW - H).toISOString(), tf: 'H1', spread: 0.35, x: { mk: 'GOLD', yahoo: 'GC=F' }, ...over });

test('a sell closes at XM\'s ask on the bots\' scale (no extra spread added); the quote says the same first', async () => {
  seed();
  await redis.hset('xv:c5v3:pos', { s1: pos() });
  const q = await versions.quoteClose('c5v3', 's1', { fetchChart: yahoo, share: 1, nowMs: NOW });
  assert.equal(q.src, 'XM');
  assert.equal(q.price, 3790.25);                                   // ask 3805.25 - gap 15
  assert.ok(Math.abs(q.pnl - 0.02 * 100 * (3800 - 3790.25)) < 0.01);
  assert.ok(Math.abs(q.spreadUsd - 0.02 * 100 * 0.55) < 0.01);      // XM's live spread, not the tested 0.35
  const out = await versions.closeManual('c5v3', { id: 's1' }, { fetchChart: yahoo, nowMs: NOW });
  assert.equal(out.closed[0].exit, q.price);
  assert.equal(out.closed[0].pnl, q.pnl);
  assert.equal(mem.get('xv:c5v3:closed')[0].src, 'XM');
});

test('a buy closes at XM\'s bid; taking half books half at the same price', async () => {
  seed();
  await redis.hset('xv:c5v3:pos', { b1: pos({ id: 'b1', direction: 'BUY', entry: 3780, sl: 3760 }) });
  const r = await versions.takeProfit('c5v3', 'b1', { fetchChart: yahoo, share: 0.5, nowMs: NOW });
  assert.equal(r.exit ?? mem.get('xv:c5v3:closed')[0].exit, 3789.7);   // bid 3804.7 - 15
  const rec = mem.get('xv:c5v3:closed')[0];
  assert.ok(Math.abs(rec.pnl - 0.01 * 100 * (3789.7 - 3780)) < 0.01);
  assert.equal(mem.get('xv:c5v3:pos').b1.volume, 0.01);
});

test('no XM price (feed down or no gap yet): Yahoo\'s price as before, a sell still pays its spread', async () => {
  seed();
  versions.HOOKS.xmFeed = async () => null;
  await redis.hset('xv:c5v3:pos', { s1: pos() });
  const out = await versions.closeManual('c5v3', { id: 's1' }, { fetchChart: yahoo, nowMs: NOW });
  assert.equal(out.closed[0].exit, 3788.35);                        // Yahoo 3788 + the trade's 0.35
  assert.equal(mem.get('xv:c5v3:closed')[0].src, 'Yahoo');
  delete versions.HOOKS.xmFeed;
});

test('live spreads: one feed call per minute for every symbol; sells take the live spread, buys keep theirs', async () => {
  xmspread.reset();
  let calls = 0;
  const fetchPrices = async (syms) => { calls++; return Object.fromEntries(syms.map((s) => [s, s === 'GOLD' ? { bid: 100, ask: 100.55 } : { bid: 0, ask: 0 }])); };
  const a = await xmspread.load(['GOLD', 'SILVER', 'GOLD'], { nowMs: NOW, fetchPrices });
  assert.deepEqual(a, { GOLD: 0.55 });                              // no usable quote: no entry (the tested spread stays)
  await xmspread.load(['GOLD', 'SILVER'], { nowMs: NOW + 1000, fetchPrices });
  assert.equal(calls, 1);
  const ps = [pos(), pos({ id: 'b', direction: 'BUY' })];
  xmspread.refreshSells(ps, a);
  assert.equal(ps[0].spread, 0.55);
  assert.equal(ps[1].spread, 0.35);
  await xmspread.load(['GOLD'], { nowMs: NOW + 61000, fetchPrices });
  assert.equal(calls, 2);
});
