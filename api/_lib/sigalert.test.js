// The phone alerts for signals: each signal once, none left out, nothing old, nothing lost after a failed check.
const test = require('node:test'), assert = require('node:assert'), path = require('path'), { pathToFileURL } = require('url');
const url = (f) => pathToFileURL(path.join(__dirname, f)).href, H = 36e5;
const walk = (n, ms, end, seed) => { let s = seed, p = 90000; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647); return Array.from({ length: n }, (_, i) => { const o = p, big = rnd() < 0.05 ? 5 : 1, c = o + (rnd() - 0.5) * 900 * big, v = 100 + rnd() * 100 * big; p = c; return { openTime: end - (n - i) * ms, open: o, high: Math.max(o, c) + rnd() * 200, low: Math.min(o, c) - rnd() * 200, close: c, volume: v, delta: Math.sign(c - o) * v * 0.3 * rnd() * big }; }); };
const mkDb = () => { const m = new Map(), log = []; return { m, log, get: async (k) => (log.push('get ' + k), m.get(k) ?? null), set: async (k, v, o) => { if (o?.nx && m.has(k)) return null; log.push('set ' + k); m.set(k, v); return 'OK'; }, del: async (k) => m.delete(k) }; };
const T0 = Date.UTC(2026, 11, 29, 0), days = async () => ({ list: [], upto: 0, big: [] });
test('every signal is sent exactly once, at any confidence, and matches the page', async () => {
  const { run } = await import(url('sigalert.mjs')), { scan } = await import(url('../../trade/signals/scan.js')), { STYLES } = await import(url('../../trade/signals/engine.js')), db = mkDb(), sent = [];
  const full = Object.fromEntries(Object.entries(STYLES).map(([y, S], i) => [y, walk(1300, S.ms, Math.ceil((T0 + 26 * H) / S.ms) * S.ms, 11 + i)])), send = async (a) => (sent.push(a), { sent: 1, phones: 1 });
  const cut = (y, now) => full[y].filter((c) => c.openTime <= now).slice(-1000), bars = async (m, y) => cut(y, run.now);
  const step = async (now) => { run.now = now; return run({ db, send, now, bars, days, markets: ['BTC'] }); };
  assert.equal((await step(T0 + 6e4)).signals, 0); // the first check only marks
  const want = new Set(); for (let now = T0 + 3e5 + 6e4; now <= T0 + 25 * H; now += 3e5) { const r = await step(now); assert.deepEqual(r.errors, []); for (const s of scan('BTC', Object.fromEntries(Object.keys(STYLES).map((y) => [y, cut(y, now)])), { list: [], upto: 0, big: [] }, now)) if (s.t > T0 + 6e4) want.add(s.id); }
  const ids = sent.filter((a) => !a.tag.startsWith('more-')).map((a) => a.tag); assert.equal(new Set(ids).size, ids.length); assert.deepEqual([...ids].sort(), [...want].sort()); assert.ok(ids.length > 8); assert.ok(ids.every((i) => !/-(scalp|intraday)-/.test(i)), 'no 5 and 15-minute signals'); assert.ok(sent.some((a) => / low confidence$/.test(a.title)));
});
test('a failed market is tried again and a second run at the same time does nothing', async () => {
  const { run } = await import(url('sigalert.mjs')), db = mkDb(); const send = async () => ({ sent: 1 }), b = { 1: walk(1000, H, T0 + H, 3) }; let bad = true;
  const bars = async (m, y) => { if (bad) throw new Error('Binance 429'); const { STYLES } = await import(url('../../trade/signals/engine.js')), ms = STYLES[y].ms; return walk(1000, ms, Math.ceil((T0 + 6e4) / ms) * ms, 5); };
  const r = await run({ db, send, now: T0 + 6e4, bars, days, markets: ['BTC'] }); assert.equal(r.errors.length, 1); assert.equal(db.m.get('sig:mark'), '{}'); bad = false; assert.deepEqual((await run({ db, send, now: T0 + 6e4, bars, days, markets: ['BTC'] })).errors, []); assert.equal(Object.keys(JSON.parse(db.m.get('sig:mark'))).length, 3); assert.ok(b);
  db.m.set('sig:lock', 1); assert.ok((await run({ db, send, now: T0 + 6e4, bars, days })).skipped);
});
test('many at once: eight alone, the rest listed, none missing; the level filters', async () => {
  const { messages } = await import(url('../../trade/signals/alerts.js')), S = Array.from({ length: 33 }, (_, i) => ({ id: `Gold-day-fib-${i}`, market: 'Gold', style: 'day', strat: 'fib', name: 'Fib pullback', d: 1, entry: 3500, stop: 3490, target: 3520, dist: 10, rr: 2, conf: i / 3.3, state: 'now' }));
  const M = messages(S, 0, 1); assert.equal(M.length, 8 + 3); assert.equal(M.slice(8).reduce((n, a) => n + a.body.split('\n').length, 0), 25); assert.equal(messages(S, 8, 1).length, S.filter((s) => s.conf >= 8).length); assert.equal(messages(S.slice(0, 9), 0, 1).length, 9); assert.equal(messages(S, Infinity, 1).length, 0);
  assert.equal(M[0].title, 'Gold · Buy · 9.7 high confidence'); assert.match(M[0].body, /^Entry 3,500\.00, stop 3,490\.00, target 3,520\.00\. Fib pullback, day trade \(1h\)$/); assert.ok(JSON.stringify(M[8]).length < 3000);
});
