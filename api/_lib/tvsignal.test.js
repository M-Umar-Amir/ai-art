// node --test api/_lib/tvsignal.test.js — TradingView signals for Chart reader A+ V2 (27 Dec 2026): links, stop, trade, MT5 kept out
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const zget = (k) => mem.get(k) || [];
const redis = {
  get: async (k) => clone(mem.get(k)) ?? null,
  mget: async (...ks) => ks.flat().map((k) => clone(mem.get(k)) ?? null),
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, clone(v)); return 'OK'; },
  del: async (...ks) => { let n = 0; for (const k of ks.flat()) n += mem.delete(k) ? 1 : 0; return n; },
  incrbyfloat: async (k, by) => { const v = Number(mem.get(k) || 0) + Number(by); mem.set(k, v); return v; },
  hset: async (k, obj) => { const h = mem.get(k) || {}; Object.assign(h, clone(obj)); mem.set(k, h); return 1; },
  hget: async (k, f) => { const h = mem.get(k); return h && f in h ? clone(h[f]) : null; },
  hincrby: async (k, f, by) => { const h = mem.get(k) || {}; h[f] = Number(h[f] || 0) + by; mem.set(k, h); return h[f]; },
  expire: async () => 1,
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  lrem: async (k, n, v) => { const l = mem.get(k) || [], s = JSON.stringify(v), left = l.filter((x) => JSON.stringify(x) !== s); mem.set(k, left); return l.length - left.length; },
  ltrim: async (k, a, b) => { mem.set(k, (mem.get(k) || []).slice(a, b + 1)); return 'OK'; },
  zadd: async (k, ...ms) => { const z = zget(k).filter((x) => !ms.some((m) => m.member === x.member)); z.push(...ms); mem.set(k, z); return ms.length; },
  zrange: async (k, min, max, o = {}) => {
    const z = [...zget(k)].sort((a, b) => a.score - b.score);
    if (!o.byScore) return z.map((x) => x.member);
    const hi = max === '+inf' ? Infinity : Number(max);
    return z.filter((x) => x.score >= Number(min) && x.score <= hi).map((x) => x.member);
  },
  zmscore: async (k, ms) => ms.map((m) => { const x = zget(k).find((y) => y.member === m); return x ? x.score : null; }),
  zremrangebyscore: async (k, a, b) => { const z = zget(k); mem.set(k, z.filter((x) => x.score < a || x.score > b)); return 0; },
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
const versions = require('./versions');
const { K } = store;
const HOUR = 3600000;
const U = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
const T = (d, h, m = 0) => `2026.12.${String(d).padStart(2, '0')} ${String(h + 2).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;   // Tradepedia server time (+2)
const offline = async () => { throw new Error('offline'); };

const tv = require('./tvsignal'), sbmirror = require('./sbmirror'), brake = require('./brake');
const now = U(11, 15, 20), SECRET = 'test-secret';
// a zigzag of 1-hour candles: rises 12, falls 8, so there is always a recent swing low and high
const bars = []; let px = 3700;
for (let i = 200; i >= 1; i--) { const up = (200 - i) % 20 < 12, c = px + (up ? 4 : -4); bars.push({ t: U(11, 15) - i * HOUR, o: px, h: Math.max(px, c) + 1, l: Math.min(px, c) - 1, c }); px = c; }
const last = px, fetchChart = async () => ({ price: last, candles: bars });

test('links: one per market and side, no currencies; a signature works only for its own market and side', () => {
  const L = tv.links(SECRET).markets, btc = L.find((x) => x.mk === 'BTC');
  assert.ok(btc && L.some((x) => x.mk === 'GOLD') && !L.some((x) => /EURUSD|GBPUSD|USDJPY/.test(x.mk)));
  const k = new URL(btc.buy).searchParams.get('k');
  assert.equal(tv.valid('BTC', 'buy', k, SECRET), true);
  assert.equal(tv.valid('BTC', 'sell', k, SECRET), false); assert.equal(tv.valid('GOLD', 'buy', k, SECRET), false);
  assert.equal(tv.valid('BTC', 'buy', '', SECRET), false); assert.equal(tv.valid('BTC', 'buy', k, ''), false);
  assert.ok(tv.links('').error);
});

test('a buy and a sell open on A+ V2 at small risk with the stop on the losing side; the same side is not opened twice', async () => {
  for (const [s, side, sg] of [['buy', 'BUY', 1], ['sell', 'SELL', -1]]) {
    mem.clear(); mem.set('xv:apv2:balance', 2681.41);
    const r = await tv.open('GOLD', s, { fetchChart, nowMs: now }); assert.equal(r.ok, true, r.error);
    const p = r.position; assert.equal(p.direction, side); assert.equal(p.tv, true); assert.equal(p.extra, undefined);
    assert.ok(sg * (last - p.sl) > 0, `stop ${p.sl} at ${last}`); assert.ok(p.risk0 > 0 && p.risk0 <= 26.9, `risk ${p.risk0}`);
    assert.equal(p.x.exit, 'volbes'); assert.equal(p.x.be, '1R'); assert.equal(p.x.step, true);
    assert.match(mem.get('xv:apv2:log')[0].why, /your TradingView alert/); assert.equal(mem.get('xv:apv2:log')[0].act, 'took');
    assert.match((await tv.open('GOLD', s, { fetchChart, nowMs: now + 60000 })).error, /already open/);
    assert.equal(Object.keys(mem.get('xv:apv2:pos')).length, 1); assert.equal(mem.get('xv:apv2:log')[0].act, 'blocked');
    // the MT5 feed never carries it, and the losing-streak brake does not count it
    assert.equal((await sbmirror.replyAp(now)).split('\n').filter((l) => /^POS/.test(l)).length, 0);
    assert.equal(brake.step(0, [{ tv: true, pnl: -5, closed_at: '2026-12-11T00:00:00Z' }]), 0);
  }
});

test('the hourly run manages it like any A+ V2 trade: a stop hit closes it and books the loss', async () => {
  mem.clear(); mem.set('xv:apv2:balance', 2681.41);
  const p = (await tv.open('GOLD', 'buy', { fetchChart, nowMs: now })).position;
  const more = [...bars, { t: U(11, 15), o: last, h: last + 1, l: last - 1, c: last }, { t: U(11, 16), o: last, h: last, l: last - 90, c: last - 80 }];
  await versions.run({ dollarLoad: async () => null, noAsk: true, nowMs: U(11, 17, 20), fetchChart: async (y) => { if (y !== 'GC=F') throw new Error('offline'); return { price: last - 80, candles: more }; } });
  const c = (mem.get('xv:apv2:closed') || []).find((x) => x.id === p.id);
  assert.ok(c, 'closed'); assert.ok(c.pnl < 0); assert.equal(c.tv, true); assert.ok(!(mem.get('xv:apv2:pos') || {})[p.id]);
});

test('no price: nothing opens, the reason is logged', async () => {
  mem.clear(); const r = await tv.open('BTC', 'buy', { fetchChart: offline, nowMs: now });
  assert.match(r.error, /no prices/); assert.equal(mem.get('xv:apv2:pos'), undefined); assert.equal(mem.get('xv:apv2:log')[0].act, 'blocked');
});

test('webhook: wrong key refused, text body does not matter, a repeat within 10 minutes is dropped, a refusal reaches the phone', async () => {
  mem.clear(); const opened = [], sent = [], jobs = []; let fail = false;
  const h = tv.handler({ secret: SECRET, db: () => redis, metric: () => {}, later: (p) => jobs.push(p), notify: async () => sent.push('notify'), send: async (m) => sent.push(m.body),
    open: async (m, s) => { opened.push(m + s); return fail ? { error: 'market closed' } : { ok: true }; } });
  const hit = async (query, method = 'POST') => { let code, out; await h({ method, query, body: 'BTCUSD Crossing 48,000' }, { setHeader() {}, status(c) { code = c; return this; }, json(o) { out = o; return this; } }); await Promise.all(jobs); return [code, out]; };
  const k = (m, s) => tv.sign(m, s, SECRET);
  assert.equal((await hit({ m: 'BTC', s: 'buy', k: 'nope' }))[0], 401); assert.equal((await hit({ m: 'BTC', s: 'buy', k: k('BTC', 'buy') }, 'GET'))[0], 405);
  assert.equal((await hit({ m: 'BTC', s: 'buy', k: k('BTC', 'buy') }))[1].ran, true); assert.equal((await hit({ m: 'BTC', s: 'buy', k: k('BTC', 'buy') }))[1].ran, false);
  fail = true; await hit({ m: 'BTC', s: 'sell', k: k('BTC', 'sell') });
  assert.deepEqual(opened, ['BTCbuy', 'BTCsell']); assert.equal(sent[0], 'notify'); assert.match(sent[1], /market closed/);
});

const L = (o) => ({ id: 'btc-key2', name: 'key2', mk: 'GOLD', kind: 'sell', line: last, stop: last + 10, target: last - 26, basis: 0, risk: 0.25, until: new Date(Date.now() + 86400000).toISOString(), ...o });
test('lines: checked when saved; stop and target must be on the right sides', async () => {
  mem.clear();
  assert.match((await tv.savePlans([L({ stop: last - 1 })])).error, /opposite sides/); assert.match((await tv.savePlans([L({ risk: 5 })])).error, /risk/);
  assert.match((await tv.savePlans([L({ until: '2020-01-01' })])).error, /until/); assert.match((await tv.savePlans([L({ mk: 'EURUSD' })])).error, /does not trade/);
  assert.equal((await tv.savePlans([L(), L({ id: 'btc-key1', kind: 'note' })])).ok, true);
  const P = await tv.planLinks(SECRET); assert.equal(P.length, 2); assert.equal(P[0].state, 'waiting'); assert.match(P[0].link, /p=btc-key\d&k=[0-9a-f]{32}$/);
});
test('a line opens with its own stop, target (+ basis) and risk; the target closes it; a price past the stop opens nothing', async () => {
  mem.clear(); mem.set('xv:apv2:balance', 2681.41);
  const plan = tv.cleanPlan(L({ basis: 2 })), r = await tv.open('GOLD', 'sell', { plan, fetchChart, nowMs: now }); assert.equal(r.ok, true, r.error);
  const p = r.position; assert.equal(p.sl, last + 12); assert.equal(p.x.takes[0].px, last - 24); assert.equal(p.x.runner, 'none'); assert.equal(p.x.be, null); assert.ok(p.risk0 <= 13.5, `risk ${p.risk0}`);
  const bad = tv.cleanPlan(L({ id: 'btc-x1', line: last + 50, stop: last + 60, target: last + 40 }));   // target above the price now
  assert.match((await tv.open('GOLD', 'sell', { plan: bad, fetchChart, nowMs: now })).error, /too far/);
  assert.match((await tv.open('GOLD', 'sell', { plan: { ...plan, id: 'btc-x2', stop: last - 5, target: last - 50 }, fetchChart, nowMs: now })).error, /past your stop/);
  const more = [...bars, { t: U(11, 15), o: last, h: last + 1, l: last - 1, c: last }, { t: U(11, 16), o: last, h: last, l: last - 30, c: last - 20 }];
  await versions.run({ dollarLoad: async () => null, noAsk: true, nowMs: U(11, 17, 20), fetchChart: async (y) => { if (y !== 'GC=F') throw new Error('offline'); return { price: last - 20, candles: more }; } });
  const c = (mem.get('xv:apv2:closed') || []).find((x) => String(x.id).startsWith(p.id)); assert.ok(c); assert.match(c.reason, /your target/); assert.ok(c.pnl > 0); assert.ok(!(mem.get('xv:apv2:pos') || {})[p.id]);
});
test('flip: the check runs first, then the opposite alert trades of that market close, others stay', async () => {
  mem.clear(); mem.set('xv:apv2:balance', 2681.41);
  await tv.open('GOLD', 'sell', { fetchChart, nowMs: now }); const own1 = { ...(Object.values(mem.get('xv:apv2:pos'))[0]), id: 'apv2-GOLD-H1-9', tv: undefined }; mem.get('xv:apv2:pos')['apv2-GOLD-H1-9'] = own1;
  let checks = 0; const r = await tv.flip(tv.cleanPlan(L({ kind: 'buy', stop: last - 10, target: last + 26 })), { fetchChart, nowMs: now, waitMs: 1, check: async () => ({ skipped: ++checks < 3 }) });
  assert.equal(r.closed, 1); assert.equal(checks, 3); assert.deepEqual(Object.keys(mem.get('xv:apv2:pos')), ['apv2-GOLD-H1-9']);
});
test('a line\'s link: signed, works once, note = phone only, a temporary problem leaves it usable', async () => {
  mem.clear(); await tv.savePlans([L(), L({ id: 'btc-key1', kind: 'note' }), L({ id: 'btc-key3', kind: 'buy', stop: last - 10, target: last + 26, flip: true })]);
  const jobs = [], sent = [], did = []; let res0 = { ok: true };
  const h = tv.handler({ secret: SECRET, db: () => redis, metric: () => {}, later: (p) => jobs.push(p), notify: async () => sent.push('n'), send: async (m) => sent.push(m.body), flip: async (p) => { did.push(`flip ${p.id}`); return {}; }, open: async (m, s, o) => { did.push(`${s} ${o.plan.id}`); return res0; } });
  const hit = async (p, k = tv.planSign(p, SECRET)) => { let code, out; await h({ method: 'POST', query: { p, k } }, { setHeader() {}, status(c) { code = c; return this; }, json(o) { out = o; return this; } }); await Promise.all(jobs); return [code, out]; };
  assert.equal((await hit('btc-key2', 'x'))[0], 401); assert.equal((await hit('btc-key2', tv.planSign('btc-key1', SECRET)))[0], 401);
  res0 = { error: 'no prices right now (offline)' }; assert.equal((await hit('btc-key2'))[1].ran, true); res0 = { ok: true };
  assert.equal((await hit('btc-key2'))[1].ran, true); assert.equal((await hit('btc-key2'))[1].ran, false);
  await hit('btc-key1'); assert.match(sent.at(-1), /only warns/); await hit('btc-key3');
  assert.deepEqual(did, ['sell btc-key2', 'sell btc-key2', 'flip btc-key3', 'buy btc-key3']);
  assert.equal((await tv.planLinks(SECRET)).every((p) => p.state === 'used'), true);
});

test('the site watches lines: touch, 15-minute close, order, once only', async () => {
  const t0 = Date.now() - 3600000, M = 60000, W = (o) => tv.cleanPlan({ mk: 'BTC', basis: 21, watch: true, until: new Date(Date.now() + 86400000).toISOString(), ...o }, t0);
  const up = W({ id: 'w-high', kind: 'sell', line: 49823, stop: 49900, target: 49490, risk: 0.25, dir: 'up' }), k2 = W({ id: 'w-key2', kind: 'sell', line: 49402, stop: 49500, target: 49144, risk: 0.25, dir: 'down', when: 'close' });
  const b = (t, l, h, c) => ({ t, o: c, h, l, c }), n = t0 + 30 * M;
  assert.equal(tv.crossed(up, [b(n - M, 49800, 49843, 49810)], n), false); assert.equal(tv.crossed(up, [b(n - M, 49800, 49844, 49810)], n), true);
  assert.equal(tv.crossed(up, [b(t0 - M, 49800, 49900, 49810)], t0 + M), false, 'a touch before it was set does not count');
  const q = (a, c) => [b(n - 32 * M, 0, 0, a), b(n - 17 * M, 0, 0, c), b(n - 2 * M, 0, 0, 1)];
  assert.equal(tv.crossed(k2, q(49450, 49420), n), true); assert.equal(tv.crossed(k2, q(49450, 49424), n), false); assert.equal(tv.crossed(k2, q(49420, 49400), n), false, 'was already below'); 
  assert.match(tv.cleanPlan({ id: 'w-gold', mk: 'GOLD', kind: 'note', line: 1, watch: true, dir: 'up', until: new Date(Date.now() + 1e7).toISOString() }).error, /only watch/);
  mem.clear(); await tv.savePlans([['w-k1', 'note', 49490], ['w-k3', 'buy', 49144]].map(([id, kind, line]) => ({ id, kind, line, mk: 'BTC', basis: 21, stop: 49060, target: 49490, risk: 0.5, flip: true, watch: true, dir: 'down', until: new Date(Date.now() + 86400000).toISOString() })));
  const did = [], deps = { db: () => redis, metric() {}, notify: async () => {}, send: async () => did.push('phone'), flip: async () => { did.push('flip'); return {}; }, open: async (m, s, o) => { did.push(o.plan.id); return { ok: true }; }, candles: async () => [b(Date.now() + 1, 49100, 49600, 49150)] };
  const r = await tv.watch(deps, Date.now() + 2); assert.equal(r.hit.length, 2); assert.deepEqual(did, ['phone', 'flip', 'w-k3']);
  assert.equal((await tv.watch(deps, Date.now() + 5)).watching, 0);
});

test('far from the lines: one look and one database read; near: every 30 seconds, still one read', async () => {
  let t = Date.now(), reads = 0, price = 49650; const db0 = redis.hgetall;
  await (mem.clear(), tv.savePlans([{ id: 'w-high', kind: 'note', line: 49823, mk: 'BTC', basis: 21, watch: true, dir: 'up', until: new Date(t + 86400000).toISOString() }]));
  redis.hgetall = async (k) => { reads++; return db0(k); };
  const deps = { db: () => redis, metric() {}, notify: async () => {}, send: async () => {}, candles: async () => [{ t, o: price, h: price, l: price, c: price }] };
  const o = { clock: () => t, sleep: async (ms) => { t += ms; } };
  try {
    let r = await tv.watchNear(deps, o); assert.equal(r.looks, 1); assert.equal(reads, 1);
    price = 49780; reads = 0; r = await tv.watchNear(deps, o); assert.equal(reads, 1); assert.ok(r.looks >= 9 && r.looks <= 10, String(r.looks)); assert.equal(r.waiting, 1);
    reads = 0; o.sleep = async (ms) => { t += ms; price = 49850; }; price = 49800; r = await tv.watchNear(deps, o); assert.equal(r.looks, 2); assert.equal(r.hit.length, 1); assert.equal(r.waiting, 0);
  } finally { redis.hgetall = db0; }
});

test('a line\'s trade without a stop from the start: a price past the old stop does not close it, the target still does', async () => {
  mem.clear(); mem.set('xv:apv2:balance', 2681.41);
  const r = await tv.open('GOLD', 'sell', { plan: tv.cleanPlan(L()), fetchChart, nowMs: now }), id = r.position.id;
  assert.equal((await versions.labelTrade('apv2', id, 'Setup by <b>Umar')).label, 'Setup by bUmar');
  assert.equal((await versions.removeStop('apv2', id, { nowMs: U(11, 16), fromStart: true })).ok, true);
  const feed = (more) => async (y) => { if (y !== 'GC=F') throw new Error('offline'); return { price: more.at(-1).c, candles: [...bars, ...more] }; };
  const a = { t: U(11, 15), o: last, h: last + 20, l: last - 1, c: last + 5 };
  await versions.run({ dollarLoad: async () => null, noAsk: true, now: new Date(U(11, 16, 20)), fetchChart: feed([a]) });
  const p = (mem.get('xv:apv2:pos') || {})[id]; assert.ok(p, 'still open'); assert.equal(p.sl, null);
  await versions.run({ dollarLoad: async () => null, noAsk: true, now: new Date(U(11, 17, 20)), fetchChart: feed([a, { t: U(11, 16), o: last, h: last, l: last - 30, c: last - 20 }]) });
  assert.match((mem.get('xv:apv2:closed') || []).find((x) => String(x.id).startsWith(id)).reason, /your target/);
  assert.equal(mem.get('xv:apv2:closed').find((x) => String(x.id).startsWith(id)).label, 'Setup by bUmar');
});

test('a line without a stop: opens with none, a price past the sizing level does not close it; a sell counts the spread in its lot size', async () => {
  mem.clear(); mem.set('xv:apv2:balance', 2681.41);
  const p = (await tv.open('GOLD', 'sell', { plan: tv.cleanPlan(L({ nostop: true })), fetchChart, nowMs: now })).position;
  assert.equal(p.sl, null); assert.equal(p.x.slMan.none, true);
  const { pnl } = require('./instruments'), loss = -pnl(p.symbol, 'SELL', p.volume, p.entry, last + 10 + p.spread); assert.ok(p.spread > 0); assert.ok(Math.abs(loss - p.risk_amount) < 0.02 && loss <= 0.0051 * 2681.41, `loss ${loss} risk ${p.risk_amount}`);
  const more = [...bars, { t: U(11, 15), o: last, h: last + 20, l: last - 1, c: last + 5 }];
  await versions.run({ dollarLoad: async () => null, noAsk: true, now: new Date(U(11, 16, 20)), fetchChart: async (y) => { if (y !== 'GC=F') throw new Error('offline'); return { price: last + 5, candles: more }; } });
  assert.ok((mem.get('xv:apv2:pos') || {})[p.id], 'still open');
});

test('a trade the user never wanted: removed without booking, its log lines go, the line is phone only; other trades stay', async () => {
  mem.clear(); mem.set('xv:apv2:balance', 2681.41);
  await tv.savePlans([L({ until: new Date(Date.now() + 86400000).toISOString() })]);
  const plan = (await redis.hgetall('tv:plans'))[L().id];
  const p = (await tv.open('GOLD', 'sell', { plan, fetchChart, nowMs: now })).position, other = (await tv.open('GOLD', 'buy', { fetchChart, nowMs: now + 1 })).position;
  assert.ok((await versions.removeTrade('apv2', other.id)).error);
  const r = await versions.removeTrade('apv2', p.id);
  assert.equal(r.ok, true); assert.equal(r.logs, 1);
  assert.deepEqual(Object.keys(mem.get('xv:apv2:pos')), [other.id]);
  assert.equal(mem.get('xv:apv2:balance'), 2681.41); assert.equal((mem.get('xv:apv2:closed') || []).length, 0);
  assert.ok(mem.get('xv:apv2:log').every((e) => e.id !== p.id) && mem.get('xv:apv2:log').some((e) => e.id === other.id));
  assert.equal(mem.get('tv:plans')[plan.id].kind, 'note'); assert.equal(mem.get(`xv:apv2:removed:${p.id}`).position.id, p.id);
  assert.ok((await versions.removeTrade('apv2', p.id)).error);
});
