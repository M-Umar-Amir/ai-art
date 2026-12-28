// node --test api/_lib/flow.test.js — the Order Flow tab's stored record (in-memory Redis) and its browser-side practice bot
const test = require('node:test'), assert = require('node:assert/strict'), path = require('path'), { pathToFileURL } = require('url');
const mem = new Map(); require('./store').db = () => ({ get: async (k) => mem.get(k) ?? null, set: async (k, v) => mem.set(k, v) });
const flow = require('./flow'), bot = import(pathToFileURL(path.join(__dirname, '../../trade/flow/bot.js')).href), H = 36e5, T0 = Date.UTC(2026, 10, 2);
const set = { on: true, wallet: 1000, risk: 1, dayLimit: 3, maxFall: 10, tf: '1h', kinds: ['control'], markets: ['BTC'] };
const bars = (n, f = () => null) => Array.from({ length: n }, (_, i) => ({ openTime: T0 + i * H, closeTime: T0 + (i + 1) * H, open: 48000, high: 48250, low: 47750, close: 48000, volume: 100, delta: 2, ...f(i) }));
const pump = { high: 48950, low: 47950, close: 48900, volume: 300, delta: 260 }, flat = { open: 48900, high: 48950, low: 48850, close: 48900 };
const run = async (n, f, ev = [{ t: T0 + 39 * H + 5, set }], now = T0 + n * H) => (await bot).replay(ev, { 'BTC|1h': bars(n, f) }, now);
test('settings, own trades and results are checked before they are stored', async () => {
  assert.ok((await flow.post({ act: 'settings', set: { ...set, risk: 5 } })).error); assert.ok((await flow.post({ act: 'constructor' })).error); assert.equal(mem.size, 0);
  assert.equal((await flow.post({ act: 'settings', set: { ...set, junk: 'x' } })).events[0].set.junk, undefined);
  const t = { act: 'trade', market: 'BTC', dir: -1, reason: 'Wall', entry: 48000, stop: 48500, target: 47000, lots: 0.01, risk: 5.4 };
  assert.ok((await flow.post({ ...t, stop: 47900 })).error); const d = await flow.post(t); assert.equal(d.trades[0].id, 1);
  assert.ok((await flow.post({ act: 'result', id: 1, dollars: 3 })).error); await flow.post({ act: 'done', id: 1, why: 'target', exit: 47000, result: 9.6, closed: Date.now() }); assert.ok((await flow.post({ act: 'done', id: 1, why: 'stop', exit: 1, result: 1, closed: Date.now() })).error);
  assert.equal((await flow.post({ act: 'result', id: 1, dollars: 8.5 })).trades[0].result, 8.5);
});
test('buys the open after a Control candle, leaves after 48 candles', async () => { const r = await run(95, (i) => (i === 41 ? pump : i > 41 ? flat : null)), [t] = r.trades; assert.equal(t.opened, T0 + 42 * H); assert.equal(t.entry, 48900); assert.ok(Math.abs(t.entry - t.stop - 1.5 * (19 * 500 + 1000) / 20) < 1e-6); assert.ok(t.risk <= 10); assert.equal(t.why, 'time limit'); assert.equal(t.closed, T0 + 90 * H); assert.ok(Math.abs(t.result - 0.01 * (-40 - 2 * 0.0005 * 48900)) < 0.011); });
test('a gap fills at the worse price; a signal before the start is ignored', async () => { const f = (i) => (i === 41 ? pump : i > 45 ? { open: 47000, high: 47010, low: 46990, close: 47000 } : i > 41 ? flat : null); const [t] = (await run(50, f)).trades; assert.equal(t.why, 'stop'); assert.equal(t.exit, 47000); assert.equal((await run(50, f, [{ t: T0 + 42 * H + 60000, set }])).trades.length, 0); });
test('what was shown never changes later', async () => { const f = (i) => (i === 41 || i === 95 ? pump : i > 41 ? { ...flat, low: i === 60 ? 47000 : 48850 } : null), all = (await run(200, f)).trades; assert.ok(all.length >= 1); for (let n = 43; n < 200; n += 9) { const r = (await run(n, f)).trades.filter((t) => t.closed); assert.deepEqual(r, all.slice(0, r.length)); } });
test('closing by hand, the total limit, and saving settings after it', async () => {
  const f = (i) => (i === 41 ? pump : i > 41 ? flat : null), id = `BTC-${T0 + 42 * H}`, r = await run(60, f, [{ t: T0 + 39 * H + 5, set }, { t: T0 + 50 * H + 9, close: id, price: 49900 }]); assert.equal(r.trades[0].why, 'closed by hand'); assert.ok(r.trades[0].result > 9);
  const crash = (i) => (i === 41 ? pump : i > 41 && i < 44 ? flat : i >= 44 ? { open: 30000, high: 30100, low: 29900, close: 30000 } : null), ev = [{ t: T0 + 39 * H + 5, set }], halted = await run(60, crash, ev); assert.equal(halted.set.on, false); assert.ok(halted.events.some((x) => /stopped itself/.test(x.text)));
  assert.equal((await run(60, crash, [...ev, { t: T0 + 55 * H, set: { ...set, risk: 0.5 }, keep: true }])).set.on, false); assert.equal((await run(60, crash, [...ev, { t: T0 + 55 * H, set }])).set.on, true);
});
test('own trades: minutes before the entry never count, stop wins a tie', async () => { const { settle } = await bot, t = { dir: 1, opened: T0 + 90000, stop: 47000, target: 49000, market: 'BTC' }; const m = (time, h, l) => [time, 48000, h, l, 48000];
  const get = (rows) => async (iv, from, n) => rows.filter((b) => b[0] >= from).slice(0, n); assert.equal(await settle(t, get([m(T0, 49500, 46000), m(T0 + 60000, 49500, 46000), m(T0 + 120000, 48100, 47900)]), T0 + 1e6), null); const r = await settle(t, get([m(T0 + 120000, 49500, 46000)]), T0 + 1e6); assert.equal(r.why, 'stop'); assert.equal(r.exit, 47000); });
