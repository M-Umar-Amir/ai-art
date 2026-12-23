// node --test api/_lib/versions.test.js — the new versions of epical.art/trade/experiment (12 Dec 2026): in-memory Redis,
// stand-in prices and Tradepedia record; the real sizing, risk checks and exits.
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
  hgetall: async (k) => { const h = mem.get(k); return h && Object.keys(h).length ? clone(h) : null; },
  hdel: async (k, f) => { const h = mem.get(k) || {}; const had = f in h; delete h[f]; return had ? 1 : 0; },
  lpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.unshift(clone(v)); mem.set(k, l); return l.length; },
  lrange: async (k, a, b) => clone((mem.get(k) || []).slice(a, b < 0 ? undefined : b + 1)),
  rpush: async (k, ...vs) => { const l = mem.get(k) || []; for (const v of vs) l.push(clone(v)); mem.set(k, l); return l.length; },
  expire: async () => 1,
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
const run = (o = {}) => versions.run({ dollarLoad: async () => null, fetchChart: offline, ...o });

test('lot split: half of 0.04 is 0.02; half of 0.01 cannot be split; a tiny remainder closes everything', () => {
  assert.equal(versions.lotSplit('GOLD', 0.04, 0.5, 0.04), 0.02);
  assert.equal(versions.lotSplit('GOLD', 0.01, 0.5, 0.01), 0);
  assert.equal(versions.lotSplit('GOLD', 0.03, 0.5, 0.02), 0.01);
  assert.equal(versions.lotSplit('GOLD', 0.03, 1 / 3, 0.01), 0.01);
});

test('Fibonacci levels: wave-2 setup projects wave 1 (1.0 / 1.618 / 2.618) from the pullback low; plans pick the right ones', () => {
  // a buy entering wave 3: pivots L 100 -> H 110 -> pullback to 104 (close)
  const c = [];
  const push = (v) => c.push([c.length * HOUR, v, v + 0.2, v - 0.2, v]);
  for (let i = 0; i < 10; i++) push(100 + i * 0.05);
  for (let i = 1; i <= 10; i++) push(100.5 + i * 0.95);
  for (let i = 1; i <= 6; i++) push(110 - i);
  const J = { side: 'BUY', atr: 0.5, close: 104, wave: 2 };
  const F = versions.fibElliott(c, J, 104);
  assert.ok(F.length >= 2);
  assert.ok(F[0] > 104 && F[1] > F[0]);
  const pl = versions.planOf('fibC', F);
  assert.deepEqual(pl.takes, [[F[1], 0.5]]);
  assert.equal(pl.be, 'first');
  assert.deepEqual(versions.planOf('vol', F), { runner: 'vol', be: null, takes: [] });
});

test.skip(/* bot removed 17 Dec (profit factor under 1.1) */ 'Chart reader 5 V2: half taken at the Fibonacci level, the rest stops at break-even', async () => {
  mem.clear();
  const open = U(10, 10);
  const p = { id: 'c5v2-GOLD-H1-x', symbol: 'GOLD', market: 'Gold', direction: 'BUY', volume: 0.04, vol0: 0.04, entry: 3800, sl: 3790, tp: null,
    risk_amount: 40, risk0: 40, opened_at: new Date(open).toISOString(), tf: 'H1', spread: 0,
    x: { mk: 'GOLD', yahoo: 'GC=F', tf: 60, off: 0, exit: 'fibC', runner: 'vol', be: 'first', sl0: 3790, atr: 5,
      takes: [{ px: 3830, share: 0.5 }], deadline: open + 48 * HOUR, fib: [3815, 3830] } };
  mem.set('xv:c5v2:pos', { [p.id]: p });
  // 40 quiet hours before, then: 10:00 rises a little, 11:00 reaches 3835 (the take), 12:00 dips to 3799 (break-even at 3800)
  const bars = [];
  for (let h = 40; h >= 1; h--) bars.push({ t: open - h * HOUR, o: 3800, h: 3801, l: 3799, c: 3800 });
  bars.push({ t: open, o: 3800, h: 3810, l: 3798, c: 3805 });
  bars.push({ t: open + HOUR, o: 3805, h: 3835, l: 3804, c: 3832 });
  bars.push({ t: open + 2 * HOUR, o: 3832, h: 3833, l: 3799, c: 3801 });
  bars.push({ t: open + 3 * HOUR, o: 3801, h: 3802, l: 3790.5, c: 3795 });
  const fetchChart = async (sym, iv) => { if (sym !== 'GC=F' || iv !== '60m') throw new Error('offline'); return { price: 3795, candles: bars }; };
  const out = await run({ now: new Date(open + 5 * HOUR), fetchChart });
  assert.equal(out.closed, 2);
  const closed = mem.get('xv:c5v2:closed');
  const take = closed.find((c) => /Fibonacci level 1/.test(c.reason)), rest = closed.find((c) => c.reason === 'break-even');
  assert.equal(take.volume, 0.02);
  assert.equal(take.pnl, 60);                          // 30 points x 100 oz x 0.02 lots
  assert.equal(rest.volume, 0.02);
  assert.equal(rest.pnl, 0);
  assert.equal(mem.get('xv:c5v2:balance'), 5060);
  assert.equal(mem.get('xv:c5v2:pos') && Object.keys(mem.get('xv:c5v2:pos')).length, 0);
  // the next run books nothing twice
  const again = await run({ now: new Date(open + 6 * HOUR), fetchChart });
  assert.equal(again.closed, 0);
  assert.equal(mem.get('xv:c5v2:balance'), 5060);
});

function card(id, { symbol = 'GOLD', broker = 'GOLD', tf = 'H1', score = 8, strat = 'Breakout', en = 3800, s2 = 3790, t1 = 3830, act = T(11, 10) } = {}) {
  const raw = { uid: `U${id}`, symbol, timeframe: tf, fullStrategy: strat, en, s2, t1, t2: t1 + 10, t3: t1 + 20, score, trendQuality: 6, activationDate: act, currentStatus: 'Activated' };
  const it = { id: `tp-${id}`, source: 'tradepedia', created_at: new Date(U(11, 10, 1)).toISOString(), status: 'skipped', broker_symbol: broker,
    signal: { symbol, direction: en > s2 ? 'BUY' : 'SELL', entry: en, sl: s2, tp: t1, target: 't1', provider_id: raw.uid }, tp_raw: raw };
  mem.set(K.item(it.id), clone(it));
  const z = zget(K.index); z.push({ score: Date.parse(it.created_at), member: it.id }); mem.set(K.index, z);
  return it;
}

test.skip('Tradepedia V2 / V3 / V4: profile, strength, timeframe and top-5 filters, the 1:2 rule, then Tradepedia closes it (removed 15 Dec)', async (t) => {
  const was = versions.V.tp4.paused; versions.V.tp4.paused = false; t.after(() => { versions.V.tp4.paused = was; });   // V4's rule, as if not paused
  mem.clear();
  mem.set('xv:meta', { started_at: new Date(U(11, 9)).toISOString(), bots_started: {} });
  mem.set('xv:tp3:pick', { day: '2026-12-11', list: [{ symbol: 'GOLD', strategy: 'Breakout', tf: 'M15', n: 4, r: 3.2 }] });
  card('a', { tf: 'H1', score: 8 });                          // V2 yes; V3 no (H1 not in its top 5); V4 yes (H1)
  card('b', { tf: 'M15', score: 5 });                         // V2: strength 5 passed; V3 yes; V4 yes
  card('c', { tf: 'H4', score: 9, t1: 3810 });                // target only 1x the stop: V2 passes on the 1:2 rule; V4: H4 not its business
  card('d', { symbol: 'ETHUSD', broker: 'ETHUSD', tf: 'M15', score: 9, en: 3000, s2: 2950, t1: 3150 });   // not in the profile; V4 yes
  const record = new Map();
  const fetchDetail = async (uid) => { if (!record.has(uid)) throw new Error('none'); return clone(record.get(uid)); };
  await run({ now: new Date(U(11, 10, 20)), fetchDetail });
  // own trades (the daily target's extra trades, id ending -x, are checked after)
  const ids = (b) => Object.keys(mem.get(`xv:${b}:pos`) || {}).filter((id) => !id.endsWith('-x')).sort();
  assert.deepEqual(ids('tp2'), ['tp2-tp-a']);
  assert.deepEqual(ids('tp3'), ['tp3-tp-b']);
  assert.deepEqual(ids('tp4'), ['tp4-tp-a', 'tp4-tp-b', 'tp4-tp-d']);
  const why = (b, id) => (mem.get(`xv:${b}:log`) || []).find((e) => e.id === id);
  assert.match(why('tp2', 'tp-b').why, /strength 5/);
  assert.match(why('tp2', 'tp-c').why, /1\.0x the stop/);
  // the daily target (12 Dec): 10:20 UTC on a Friday, behind schedule -> the best skipped signals as extra trades at 0.25% risk
  const x = mem.get('xv:tp2:pos')['tp2-tp-d-x'];
  assert.ok(x && x.extra === true, 'tp2 takes the skipped ETHUSD signal as an extra trade');
  assert.ok(x.risk_amount >= 1000 * 0.001 && x.risk_amount <= 1000 * 0.005);
  assert.ok(mem.get('xv:quota').tp2.extra >= 1);
  const p = mem.get('xv:tp2:pos')['tp2-tp-a'];
  assert.equal(p.entry, 3800.35);                              // a buy fills one spread higher
  assert.ok(p.risk_amount > 0 && p.risk_amount <= 1000 * 0.024);   // 2% of $1,000, lot steps within the rulebook's band
  // Tradepedia records target 1 at 11:40 -> closes at 3830
  record.set('Ua', { raw: { ...mem.get(K.item('tp-a')).tp_raw, currentStatus: 'Target 1', reachedT1Date: T(11, 11, 40) },
    candles: [[U(11, 11, 40) / 1000, 3820, 3832, 3819, 3831]], tfSec: 3600, at: U(11, 12) });
  await run({ now: new Date(U(11, 12)), fetchDetail });
  assert.deepEqual(ids('tp2'), []);                            // own trade closed (the ETHUSD extra trade is still open)
  const c = mem.get('xv:tp2:closed')[0];
  assert.equal(c.exit, 3830);
  assert.ok(c.pnl > 0);
  assert.equal(mem.get('xv:tp2:balance'), 1000 + c.pnl);
  // V4 held the same signal: closed by the same record
  assert.equal(mem.get('xv:tp4:closed')[0].id, 'tp4-tp-a');
  // the cards are judged once
  await run({ now: new Date(U(11, 12, 15)), fetchDetail });
  assert.deepEqual(ids('tp4'), ['tp4-tp-b', 'tp4-tp-d']);
});

test.skip(/* bot removed 17 Dec (profit factor under 1.1) */ 'Chart reader 5 V3: the user\'s rules are cleaned and kept', async () => {
  mem.clear();
  { const c = versions.cleanSettings({ risk: 9, exit: 'nope', markets: ['GOLD', 'XXX'], tfs: ['H4', 'M1'] }); assert.deepEqual({ ...c, per: undefined }, { views: {}, risk: 3, exit: 'vol', markets: ['GOLD'], tfs: ['H4'], per: undefined });
    assert.deepEqual(c.per.GOLD, { on: true, risk: 3, exit: 'vol', tfs: ['H4'] }); assert.equal(c.per.SILVER.on, false); }
  assert.ok((await versions.setSettings({ markets: [] })).error);
  const r = await versions.setSettings({ risk: 1.5, exit: 'fibB', markets: ['GOLD', 'SILVER'], tfs: ['H1'] });
  assert.deepEqual({ ...r.settings, per: undefined }, { views: {}, risk: 1.5, exit: 'fibB', markets: ['GOLD', 'SILVER'], tfs: ['H1'], per: undefined });
  // one market changed on its own (the page saves each market): the others keep their settings
  const r2 = await versions.setSettings({ per: { GOLD: { risk: 2, exit: 'fibC', tfs: ['H4'] }, OIL: { on: true } } });
  assert.deepEqual(r2.settings.per.GOLD, { on: true, risk: 2, exit: 'fibC', tfs: ['H4'] });
  assert.deepEqual(r2.settings.per.SILVER, { on: true, risk: 1.5, exit: 'fibB', tfs: ['H1'] });
  assert.equal(r2.settings.per.OIL.on, true);
  assert.deepEqual(r2.settings.markets, ['GOLD', 'SILVER', 'OIL'].filter((m) => r2.settings.markets.includes(m)).sort((a, b) => r2.settings.markets.indexOf(a) - r2.settings.markets.indexOf(b)));
  assert.deepEqual(r2.settings.tfs, ['H1', 'H4']);
  assert.ok((await versions.setSettings({ per: { GOLD: { on: false }, SILVER: { on: false }, OIL: { on: false } } })).error);
  await versions.setSettings({ risk: 1.5, exit: 'fibB', markets: ['GOLD', 'SILVER'], tfs: ['H1'] });
  const st = await versions.state();
  assert.equal(st.bots.c5v3.risk, 1.5);
  assert.equal(st.bots.c5v3.exit, 'fibB');
  assert.equal(st.bots.tp2, undefined);   // Tradepedia V2-V4 removed 15 Dec (user)
  assert.equal(st.bots.sc2, undefined);   // Scalper V2 removed 14 Dec
  assert.equal(st.order.length, 17);    // + 9 inverse accounts (17 Dec); - Scalper V2, + the $500 wallet test (14 Dec), - Tradepedia V2-V4 (15 Dec), - Dollar V3, + EWP Udemy (16 Dec)
  assert.equal(st.bots.ewp.start, 1000);
  assert.equal(st.bots.ewp.noExtras, true);
  assert.equal(st.bots.usd3, undefined);   // Dollar V3 removed 16 Dec (client)
  assert.equal(st.bots.usd4.short, 'Dollar V3');   // Dollar V4 shown as Dollar V3 since 16 Dec (same bot, key usd4)
  assert.equal(st.bots.w500.balance, 500);
  assert.equal(st.bots.w500.noExtras, true);
  // 15 Dec: the $500 wallet = Dollar V1's rule on 7 tested combinations (no GBPUSD daily)
  assert.equal(versions.V.w500.kind, 'usd'); assert.equal(versions.V.w500.risk, 2); assert.equal(versions.V.w500.maxRisk, 2.4); assert.equal(versions.V.w500.dayTarget, 3.25);
  assert.deepEqual(versions.V.w500.combos.map((c) => `${c.mk} ${c.tf} ${c.exit}`), ['USDCAD 1440 tp1', 'AUDUSD 1440 half05', 'DJI 1440 half1',
    'EURUSD 1440 half05']);
  assert.equal(st.bots.usd4.balance, 1000);
  assert.equal(st.bots.usd4.maxUsd, 20);
});

test('Dollar V2 size limit (12 Dec): the 0.01 lot may risk up to 11%, normal sizes unchanged', () => {
  const versions = require('./versions');
  const risk = require('./risk');
  assert.equal(versions.V.usd2.maxRisk, 11);
  const spec = { name: 'GOLD', tick_size: 0.01, tick_value_loss: 1, slippage_ticks: 0, commission_per_lot: 0, volume_step: 0.01, volume_min: 0.01, volume_max: 100 };
  const rules = versions.rulesFor(2, 11);
  // a 100-point gold stop: 0.01 lot = $100 = 10% of $1,000 -> allowed now
  const wide = risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3900, spec, rules });
  assert.equal(wide.ok, true); assert.equal(wide.volume, 0.01);
  // a 10-point stop: 2% = $20 = 0.02 lot, the same as before
  const narrow = risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3990, spec, rules });
  assert.equal(narrow.volume, 0.02);
  assert.equal(risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3900, spec, rules: versions.rulesFor(2) }).ok, false);
});

test('Dollar V4 (12 Dec): a trade loses at most $20 whatever the balance; extra trades on since 13 Dec', () => {
  const versions = require('./versions');
  const risk = require('./risk');
  const V4 = versions.V.usd4;
  assert.equal(V4.maxUsd, 20); assert.equal(V4.noExtras, false); assert.equal(V4.tf, 60); assert.equal(V4.exit, 'trailbe'); assert.equal(V4.start, 1000);
  const spec = { name: 'GOLD', tick_size: 0.01, tick_value_loss: 1, slippage_ticks: 0, commission_per_lot: 0, volume_step: 0.01, volume_min: 0.01, volume_max: 100 };
  const R = (bal) => versions.capUsd(versions.rulesFor(2), 20, bal);
  // a 10-point gold stop: 0.02 lot = $20 on $1,000; still 0.02 (not 0.03) on $1,400
  assert.equal(risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3990, spec, rules: R(1000) }).volume, 0.02);
  assert.equal(risk.sizePosition({ equity: 1400, entry: 4000, stopLoss: 3990, spec, rules: R(1400) }).volume, 0.02);
  // a 17-point stop: 0.01 lot = $17 (rounded down, not up to $34); a 15-point stop loses only $15 (< $16, the lab's band) -> skipped
  assert.equal(risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3983, spec, rules: R(1000) }).volume, 0.01);
  assert.equal(risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3985, spec, rules: R(1000) }).ok, false);
  // a 25-point stop: even 0.01 lot loses $25 -> skipped
  assert.equal(risk.sizePosition({ equity: 1000, entry: 4000, stopLoss: 3975, spec, rules: R(1000) }).ok, false);
  // other versions are unchanged
  assert.deepEqual(versions.capUsd(versions.rulesFor(2), null, 1000), versions.rulesFor(2));
});

test.skip('14 Dec: Tradepedia V4 paused takes nothing (extras included); Tradepedia V2 skips oil, also as an extra trade (removed 15 Dec)', async () => {
  mem.clear();
  mem.set('xv:meta', { started_at: new Date(U(11, 9)).toISOString(), bots_started: {} });
  card('o', { symbol: 'OILCash', broker: 'OILCash', tf: 'H1', score: 8, en: 78, s2: 77, t1: 81 });
  card('g', { tf: 'H1', score: 8 });
  await run({ now: new Date(U(11, 10, 20)), fetchDetail: async () => { throw new Error('none'); } });
  assert.deepEqual(Object.keys(mem.get('xv:tp4:pos') || {}), []);
  const tp2 = Object.keys(mem.get('xv:tp2:pos') || {});
  assert.ok(tp2.includes('tp2-tp-g'));
  assert.ok(!tp2.some((id) => id.includes('tp-o')), 'no oil trade on V2: ' + tp2.join(','));
  assert.ok(!(mem.get('xv:tp2:log') || []).some((e) => e.id === 'tp-o'));
});

test.skip('$500 wallet (15 Dec): the dollar falls -> it buys EURUSD on the daily chart, judged just after midnight UTC', async () => {
  mem.clear();
  const now = U(10, 0, 20), end = U(10, 0);   // the 9 Dec daily candle closed 20 minutes ago
  const dx = [], eu = [];
  let v = 100, seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (let t = end - 40 * 24 * HOUR; t < end; t += HOUR) {
    const fall = t >= end - 24 * HOUR ? -0.0004 : 0;           // the last 24 hours: the dollar falls about 1%
    v *= 1 + rnd() * 0.002 + fall;
    const e = 110 / v;                                          // the euro mirrors the dollar
    dx.push({ t, o: v, h: v * 1.0005, l: v * 0.9995, c: v });
    eu.push({ t, o: e, h: e * 1.0005, l: e * 0.9995, c: e });
  }
  const fetchChart = async (sym, iv) => {
    if (iv !== '60m') throw new Error('offline');
    if (sym === 'DX-Y.NYB') return { price: dx[dx.length - 1].c, candles: dx };
    if (sym === 'EURUSD=X') return { price: eu[eu.length - 1].c, candles: eu };
    throw new Error('offline');
  };
  await run({ now: new Date(now), fetchChart });
  const pos = Object.values(mem.get('xv:w500:pos') || {});
  assert.equal(pos.length, 1);
  const p = pos[0];
  assert.equal(p.market, 'Euro / US Dollar'); assert.equal(p.direction, 'BUY'); assert.equal(p.tf, 'D1');
  assert.equal(p.x.runner, 'ctrail'); assert.equal(p.x.exit, 'half05'); assert.equal(p.x.takes.length, 1);
  assert.equal(p.x.deadline, now + 10 * 24 * HOUR);
  assert.ok(p.risk0 <= 12 && p.risk0 > 0);                     // 1% of $500, or the 0.01 lot up to 2.4%
  const log = mem.get('xv:w500:log') || [];
  assert.ok(log.some((e) => e.act === 'traded' || e.act === 'opened' || e.id === p.id));
  // the same candle is not judged twice
  await run({ now: new Date(now + 5 * 60000), fetchChart });
  assert.equal(Object.keys(mem.get('xv:w500:pos') || {}).length, 1);
});

test('$500 wallet exits: all at 1R closes the whole trade; half at 0.5R then break-even; trail moves only on its chart closes', () => {
  const F = [1.105, 1.11];
  assert.deepEqual(versions.planOf('tp1', F), { runner: 'none', be: null, takes: [[1.11, 1]] });
  assert.deepEqual(versions.planOf('half05', F), { runner: 'ctrail', be: 'first', takes: [[1.105, 0.5]] });
  assert.deepEqual(versions.planOf('half1', F), { runner: 'ctrail', be: 'first', takes: [[1.11, 0.5]] });
  // a buy at 1.100, stop 1.090 (1R = 0.010), ATR 0.00667: closes reach 1.112 (+1.2R) on a 4-hour chart, then fall back
  const o = U(10, 8), H4 = 4 * HOUR;
  const p = { entry: 1.1, direction: 'BUY', spread: 0, opened_at: new Date(o).toISOString(),
    x: { sl0: 1.09, atr: 0.00667, runner: 'ctrail', be: null, takes: [], deadline: o + 48 * HOUR, tf: 240 } };
  const hourly = [];
  for (let h = -40; h < 0; h++) hourly.push([o + h * HOUR, 1.1, 1.101, 1.099, 1.1]);
  const path = [1.104, 1.108, 1.112, 1.112, 1.111, 1.112, 1.11, 1.106, 1.103, 1.1];   // hour by hour from 08:00
  path.forEach((c, i) => hourly.push([o + i * HOUR, c, c + 0.0005, c - 0.0005, c]));
  const bars = hourly.filter((b) => b[0] >= o).map((b) => [b[0], b[2], b[3], b[4], HOUR]);
  const w = versions.walkX(p, bars, versions.chartOf(hourly, 240, 0), o + 10 * HOUR);
  // at the 12:00 close (1.112, +1.2R) the stop goes to 1.112 - 1.5 x 0.00667 = 1.102; the 16:00 close (1.106) does not move it
  assert.ok(w.exit, 'closed');
  assert.equal(w.exit.reason, 'trailing-stop');
  assert.ok(Math.abs(w.exit.price - 1.101995) < 1e-6, String(w.exit.price));
});

test.skip('$500 wallet day target (15 Dec): up 3.25% since midnight UTC -> every open trade closes, once a day', async () => {
  mem.clear();
  const now = U(10, 14), today = Math.floor(now / (24 * HOUR));
  const mkPos = (id, entry) => ({ id, symbol: 'EURUSD', market: 'Euro / US Dollar', direction: 'BUY', volume: 0.01, vol0: 0.01, entry, sl: entry - 0.01, tp: null,
    risk_amount: 10, risk0: 10, opened_at: new Date(now - 30 * 60000).toISOString(), tf: 'D1', spread: 0,
    x: { mk: 'EURUSD', yahoo: 'EURUSD=X', tf: 1440, off: 0, exit: 'half05', runner: 'ctrail', be: 'first', sl0: entry - 0.01, atr: 0.00667, takes: [], deadline: now + 9 * 24 * HOUR } });
  mem.set('xv:w500:pos', { a: mkPos('a', 1.1) });
  mem.set('xv:w500:balance', 500);
  mem.set('xv:w500:day', { day: today, start: 500 });
  const bars = []; for (let h = 60; h >= 1; h--) bars.push({ t: now - 30 * 60000 - h * HOUR, o: 1.1, h: 1.1005, l: 1.0995, c: 1.1 });
  let price = 1.1150;   // +150 pips on 0.01 lot = +$15 = +3.0%: not yet
  const fetchChart = async (sym, iv) => { if (sym === 'EURUSD=X' && iv === '60m') return { price, candles: bars }; throw new Error('offline'); };
  await run({ now: new Date(now), fetchChart });
  assert.equal(Object.keys(mem.get('xv:w500:pos') || {}).length, 1);
  price = 1.1170;      // +170 pips = +$17 = +3.4%: day target reached
  await run({ now: new Date(now + 5 * 60000), fetchChart });
  assert.equal(Object.keys(mem.get('xv:w500:pos') || {}).length, 0);
  const c = (mem.get('xv:w500:closed') || []).map((x) => (typeof x === 'string' ? JSON.parse(x) : x)).find((x) => x.reason === 'day-target');
  assert.ok(c, 'closed by the day target');
  assert.ok(Math.abs(c.pnl - 17) < 0.01, String(c.pnl));
  assert.ok(mem.get('xv:w500:day').hit);
  assert.ok((mem.get('xv:w500:log') || []).some((e) => (typeof e === 'string' ? JSON.parse(e) : e).act === 'day-target'));
});

test('evening close (17 Dec): from 17:00 UTC (10 pm PKT) the trades in profit close, losing ones stay; once a day', async () => {
  mem.clear();
  const now = U(10, 17, 5), today = Math.floor(now / (24 * HOUR));
  const mkPos = (id, direction) => ({ id, symbol: 'EURUSD', market: 'Euro / US Dollar', direction, volume: 0.01, vol0: 0.01, entry: 1.1, sl: direction === 'BUY' ? 1.09 : 1.12, tp: null,
    risk_amount: 10, risk0: 10, opened_at: new Date(now - 30 * 60000).toISOString(), tf: 'D1', spread: 0,
    x: { mk: 'EURUSD', yahoo: 'EURUSD=X', tf: 1440, off: 0, exit: 'half05', runner: 'ctrail', be: 'first', sl0: direction === 'BUY' ? 1.09 : 1.12, atr: 0.00667, takes: [], deadline: now + 9 * 24 * HOUR } });
  mem.set('xv:apv2:pos', { a: mkPos('a', 'BUY'), b: mkPos('b', 'SELL') });
  mem.set('xv:apv2:balance', 5000);
  const bars = []; for (let h = 60; h >= 1; h--) bars.push({ t: now - 30 * 60000 - h * HOUR, o: 1.1, h: 1.1005, l: 1.0995, c: 1.1 });
  const price = 1.1100;   // the buy is +$10 (+1R: A+ V2 closes it), the sell -$10 (18 Dec: was an inverse account)
  const fetchChart = async (sym, iv) => { if (sym === 'EURUSD=X' && iv === '60m') return { price, candles: bars }; throw new Error('offline'); };
  await run({ now: new Date(U(10, 16, 50)), fetchChart });
  assert.equal(Object.keys(mem.get('xv:apv2:pos') || {}).length, 2, 'before 17:00 UTC nothing closes');
  await run({ now: new Date(now), fetchChart });
  assert.deepEqual(Object.keys(mem.get('xv:apv2:pos') || {}), ['b'], 'the losing sell keeps its stop');
  const c = (mem.get('xv:apv2:closed') || []).map((x) => (typeof x === 'string' ? JSON.parse(x) : x)).find((x) => x.reason === 'evening close (10 pm PKT, in profit)');
  assert.ok(c && c.id === 'a' && Math.abs(c.pnl - 10) < 0.01, JSON.stringify(c));
  assert.equal(Number(mem.get('xv:eve')), today);
  assert.ok((mem.get('xv:apv2:log') || []).some((e) => (typeof e === 'string' ? JSON.parse(e) : e).act === 'evening'));
});

test('ForexFactory (17 Dec): a trade in profit closes 20 minutes before high-impact news for its currency; a losing one stays (Superbot C part; its pullback part keeps its trade)', async () => {
  mem.clear();
  const now = U(10, 13, 10), today = Math.floor(now / (24 * HOUR));
  const mkPos = (id, direction) => ({ id, symbol: 'EURUSD', market: 'Euro / US Dollar', direction, volume: 0.01, vol0: 0.01, entry: 1.1, sl: direction === 'BUY' ? 1.09 : 1.11, tp: null,
    risk_amount: 10, risk0: 10, opened_at: new Date(now - 30 * 60000).toISOString(), tf: 'D1', spread: 0,
    x: { mk: 'EURUSD', yahoo: 'EURUSD=X', tf: 1440, off: 0, exit: 'half05', runner: 'ctrail', be: 'first', sl0: direction === 'BUY' ? 1.09 : 1.11, atr: 0.00667, takes: [], deadline: now + 9 * 24 * HOUR } });
  mem.set('xv:sb:pos', { a: { ...mkPos('a', 'BUY'), sbPart: 'C' }, b: { ...mkPos('b', 'SELL'), sbPart: 'C' }, c: { ...mkPos('c', 'BUY'), sbPart: 'P' } });
  mem.set('xv:sb:balance', 2000);
  void today;
  const A = require('./assistant').A;
  mem.set(A.cal, { at: now, ok: true, events: [{ t: U(10, 13, 30), cur: 'USD', title: 'CPI m/m' }] });
  const bars = []; for (let h = 60; h >= 1; h--) bars.push({ t: now - 30 * 60000 - h * HOUR, o: 1.1, h: 1.1005, l: 1.0995, c: 1.1 });
  const fetchChart = async (sym, iv) => { if (sym === 'EURUSD=X' && iv === '60m') return { price: 1.1030, candles: bars }; throw new Error('offline'); };
  await run({ now: new Date(now), fetchChart });
  assert.deepEqual(Object.keys(mem.get('xv:sb:pos') || {}).sort(), ['b', 'c']);
  const c = (mem.get('xv:sb:closed') || []).map((x) => (typeof x === 'string' ? JSON.parse(x) : x)).find((x) => x.reason === 'closed in profit before big news');
  assert.ok(c && c.id === 'a' && Math.abs(c.pnl - 3) < 0.01, JSON.stringify(c));
  assert.ok((mem.get('xv:sb:log') || []).some((e) => /before USD CPI m\/m at 13:30 UTC/.test((typeof e === 'string' ? JSON.parse(e) : e).why || '')));
});

test('Superbot evening (17 Dec): at 10 pm PKT its C/A trades under +1R move to break-even, at +1R or more close; the pullback part keeps its trades', async () => {
  mem.clear();
  const now = U(10, 17, 5);
  const mkPos = (id, direction, part, risk) => ({ id, symbol: 'EURUSD', market: 'Euro / US Dollar', direction, volume: 0.01, vol0: 0.01, entry: 1.1, sl: direction === 'BUY' ? 1.09 : 1.11, tp: null,
    risk_amount: risk, risk0: risk, opened_at: new Date(now - 30 * 60000).toISOString(), tf: 'H1', spread: 0, sbPart: part,
    x: { mk: 'EURUSD', yahoo: 'EURUSD=X', tf: 60, off: 0, exit: 'vols', runner: 'vol', be: null, step: true, sl0: direction === 'BUY' ? 1.09 : 1.11, atr: 0.002, takes: [], deadline: now + 40 * HOUR } });
  mem.set('xv:sb:pos', { c1: mkPos('c1', 'BUY', 'C', 10), c2: mkPos('c2', 'BUY', 'C', 2), p1: mkPos('p1', 'BUY', 'P', 2) });
  mem.set('xv:sb:balance', 2000);
  const bars = []; for (let h = 60; h >= 1; h--) bars.push({ t: now - 30 * 60000 - h * HOUR, o: 1.1, h: 1.1005, l: 1.0995, c: 1.1 });
  const fetchChart = async (sym, iv) => { if (sym === 'EURUSD=X' && iv === '60m') return { price: 1.1030, candles: bars }; throw new Error('offline'); };
  await run({ now: new Date(now), fetchChart });   // each is +$3: c1 = 0.3R (break-even), c2 = 1.5R (closes), p1 = pullback (stays)
  const pos = mem.get('xv:sb:pos') || {};
  assert.deepEqual(Object.keys(pos).sort(), ['c1', 'p1']);
  const c1 = typeof pos.c1 === 'string' ? JSON.parse(pos.c1) : pos.c1, p1 = typeof pos.p1 === 'string' ? JSON.parse(pos.p1) : pos.p1;
  assert.ok(Math.abs(c1.sl - 1.1) < 1e-9, String(c1.sl));
  assert.ok(Math.abs(p1.sl - 1.09) < 1e-9, String(p1.sl));
});

// 16 Dec: break-even at +1R for A+ V2 (volbe) and A+ V3 (fibCbe, "both": after the take or once +1R)
test('planOf volbe / fibCbe and walkX break-even at +1R', () => {
  const v = require('./versions');
  assert.deepEqual(v.planOf('volbe', []), { runner: 'vol', be: '1R', takes: [] });
  assert.equal(v.planOf('fibCbe', [110, 120]).be, 'both');
  const T0 = Date.parse('2026-12-14T10:00:00Z'), H = 3600000;
  const p = { entry: 100, direction: 'BUY', spread: 0, opened_at: new Date(T0).toISOString(),
    x: { sl0: 98, be: 'both', runner: 'none', takes: [{ px: 120, share: 0.5 }], deadline: T0 + 48 * H } };
  const bars = [[T0, 102.5, 99.5, 102, H], [T0 + H, 101, 99.9, 100, H]];
  const w = v.walkX(p, bars, null, T0 + 2 * H);
  assert.equal(w.exit.reason, 'break-even');   // +1R reached in bar 1 (no take yet), back to the entry in bar 2
});
// 16 Dec: step lock from +2R (A+ V2 volbes, A+ V3 fibCbes; main Chart reader 5 V1 / A+ V1 via own.step)
test('step lock: from +2R the stop sits 1R behind the best whole R, in walkX and the main bots\' walk', () => {
  const v = require('./versions'), own = require('./ownsignals');
  assert.deepEqual(v.planOf('volbes', []), { runner: 'vol', be: '1R', takes: [], step: true });
  assert.equal(v.planOf('fibCbes', [110, 120]).step, true);
  assert.equal(v.V.apv2.exit, 'volbes'); assert.equal(v.V.apv3.exit, 'fibCbes');
  const T0 = Date.parse('2026-12-14T10:00:00Z'), H = 3600000;
  // stop 98 (1R = 2): bar 1 high 106.5 = +3.25R -> lock +2R = 104; bar 2 falls to 103.5 -> out at 104
  const bars = [[T0, 106.5, 99.5, 106, H], [T0 + H, 105, 103.5, 104, H]];
  const mk = (step) => ({ entry: 100, direction: 'BUY', spread: 0, opened_at: new Date(T0).toISOString(), x: { sl0: 98, be: '1R', runner: 'none', takes: [], deadline: T0 + 48 * H, ...(step ? { step: true } : {}) } });
  const w = v.walkX(mk(true), bars, null, T0 + 2 * H);
  assert.equal(w.exit.price, 104); assert.equal(w.exit.reason, 'trailing-stop');
  assert.equal(v.walkX(mk(false), bars, null, T0 + 2 * H).exit, null, 'without the flag only break-even (100): still open');
  // a sell: entry 100, stop 102; low 95.5 = +2.25R -> lock +1R = 98; stays open while the high is below 98
  const s = { ...mk(true), direction: 'SELL', x: { ...mk(true).x, sl0: 102 } };
  assert.equal(v.walkX(s, [[T0, 100.5, 95.5, 96, H], [T0 + H, 97.9, 96, 97, H]], null, T0 + 2 * H).sl, 98);
  // main bots: own.walk on hourly bars, trailing trade (A+ V1) with the flag
  const hourly = Array.from({ length: 3 }, (_, i) => [T0 + i * H, 100, i === 0 ? 106.5 : 105, i === 0 ? 99.5 : i === 1 ? 103.5 : 104, 104]);
  const p = { entry: 100, direction: 'BUY', spread: 0, sl: 98, opened_at: new Date(T0).toISOString(), own: { tf: 60, trail: { mult: 1.5, act: 1, atr: 5, sl0: 98, be: true }, step: true } };
  const e = own.walk(p, { hourly, five: [], price: 104 }, T0 + 3 * H);
  assert.equal(e.exit.price, 104);
  const p2 = { ...p, own: { ...p.own, step: undefined } };
  assert.notEqual((own.walk(p2, { hourly, five: [], price: 104 }, T0 + 3 * H).exit || {}).price, 104, 'without the flag the 1.5-ATR trail (99) is the stop');
});

test('Chart reader 5 V2 (17 Dec): half at the 2nd Fibonacci level + break-even after + step lock from +2R', () => {
  assert.equal(versions.V.c5v2.exit, 'fibCs');
  const pl = versions.planOf('fibCs', [1.1, 1.2]);
  assert.deepEqual(pl, { runner: 'vol', be: 'first', takes: [[1.2, 0.5]], step: true });
});

test('inverse accounts removed (18 Dec, Vercel CPU): a queued V1 rejected setup opens nothing and the queue is cleared', async () => {
  for (const ib of ['i_ta', 'i_ta41', 'i_apv2', 'i_usd']) assert.ok(versions.V[ib].removed && !versions.BOTS.includes(ib), ib);
  mem.clear();
  const now = U(10, 13, 10);
  mem.set('xv:invq', [{ parent: 'ta', mk: 'GOLD', tf: 60, tfName: 'H1', t: now - 20 * 60000, price: 3700, side: 'BUY', stop: 3690, atr: 6, why: 'no wave 2 or wave 4 pullback', off: 0 }]);
  await run({ now: new Date(now) });
  assert.equal(Object.keys(mem.get('xv:i_ta:pos') || {}).length, 0);
  assert.ok(!mem.get('xv:invq') || !mem.get('xv:invq').length);
});

test('23 Dec: the Superbot opens Chart reader 5 setups, but nothing new for its A+ part', async (t) => {
  mem.clear();
  const own = require('./ownsignals'), was = { judge: own.judge, topDown: own.topDown };
  t.after(() => Object.assign(own, was));
  own.judge = (w) => { const c = w[w.length - 1][4]; return { take: true, side: 'BUY', stop: c * 0.97, target: c * 1.09, atr: c * 0.015, close: c, wave: 2, info: 'test', why: 'test setup', score: 9 }; };
  own.topDown = (j) => j;
  const now = U(10, 12, 20), px = { 'BTC-USD': 48000, 'ETH-USD': 3000 };
  const fetchChart = async (sym, iv) => { if (!px[sym] || iv !== '60m') throw new Error('offline'); const p = px[sym], candles = [];
    for (let h = 400; h >= 1; h--) { const q = p * (1 + 0.004 * Math.sin(h / 5)); candles.push({ t: U(10, 12) - h * HOUR, o: q, h: q * 1.002, l: q * 0.998, c: h === 1 ? p : q }); } return { price: p, candles }; };
  mem.set('xv:sb:balance', 200000);
  mem.set('xv:meta', { started_at: new Date(U(1, 9)).toISOString(), bots_started: {}, sb_seeded: { sb: new Date(U(1, 9)).toISOString() } });
  await run({ now: new Date(now), fetchChart });
  const parse = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
  const parts = Object.values(mem.get('xv:sb:pos') || {}).map((p) => parse(p).sbPart), log = (mem.get('xv:sb:log') || []).map(parse);
  assert.ok(parts.includes('C'), 'Bitcoin is traded: ' + JSON.stringify(log.slice(0, 3)));
  assert.ok(!parts.includes('A'), 'no A+ trade');
  assert.ok(log.some((e) => e.sbPart === 'A' && /part is off since 23 Dec/.test(e.why || '')), 'and it says why');
});
