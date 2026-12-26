// node --test api/_lib/sbmirror.test.js — the Superbot mirror reply for SuperbotMirror.mq5
const test = require('node:test');
const assert = require('node:assert/strict');
const { lines } = require('./sbmirror');

test('positions and live pullback orders become plain lines', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const pos = { a: JSON.stringify({ id: 'sb-ta-GOLD-H1-1', direction: 'BUY', entry: 4300.5, sl: 4280, volume: 0.05, vol0: 0.1, risk0: 30, opened_at: '2026-12-19T10:00:00Z', sbPart: 'C', x: { mk: 'GOLD' } }),
    bad: '{not json', nomk: JSON.stringify({ id: 'x', x: {} }) };
  const pend = { 'sb-pb-OIL-1': { mk: 'OIL', side: 'SELL', limit: 60.1, stop: 61, risk: 0.25, t: now - 3600e3, c: 59.8, until: now + 3600e3 },
    'sb-pb-OLD-1': { mk: 'DAX', side: 'BUY', limit: 1, stop: 0.5, risk: 1, t: 0, c: 1, until: now - 1 } };
  const L = lines('2000', pos, pend, now);
  assert.equal(L[0], `OK|${now / 1000}|2000`);
  assert.equal(L[1], `POS|sb-ta-GOLD-H1-1|GOLD|BUY|4300.5|4280|0.5|1.5|${Date.parse('2026-12-19T10:00:00Z') / 1000}|C`);
  assert.equal(L[2], `PEND|sb-pb-OIL-1|OIL|SELL|60.1|61|0.25|${now / 1000 - 3600}|59.8|${now / 1000 + 3600}`);
  assert.equal(L.length, 3);
});

test('the EA report (20 Dec): account, positions, orders, deals and skips; junk lines dropped', () => {
  const { parseReport, mkOf } = require('./sbmirror');
  assert.equal(mkOf('sb-GOLD-H1-1797616800000'), 'GOLD');
  assert.equal(mkOf('sb-P-NFLX-1797607800000'), 'NFLX');
  assert.equal(mkOf('sb-pb-BTC-1797732000000'), 'BTC');
  assert.equal(mkOf('sb-ta-GOLD-H1-1'), 'GOLD');
  const rep = ['ACC|1.04|1302491053|XMGlobal-MT5 6|USD|1000|1003.5|990|100|in sync',
    'POS|111|sb-GOLD-H1-1|GOLD|SELL|0.01|3671.9|3705.7|3.5|1797616820',
    'ORD|222|sb-pb-BTC-2|BTCUSD|SELL|0.01|46815.4|46995.06|1797732060',
    'DEAL|9|8|sb-P-NFLX-3|Netflix|BUY|0.11|61.6|62.1|5.5|1797700000|ea',
    'DEAL|10|7|sb-A-1|Apple|HOLD|1|1|1|1|1|x',
    'SKIP|sb-OIL-H1-4|the smallest lot risks more than 1.50%|1797710000',
    'garbage', 'POS|short'].join('\n');
  const r = parseReport(rep, Date.parse('2026-12-20T10:00:00Z'));
  assert.equal(r.acct.balance, 1000); assert.equal(r.acct.server, 'XMGlobal-MT5 6');
  assert.equal(r.pos.length, 1); assert.equal(r.pos[0].mk, 'GOLD'); assert.equal(r.pos[0].pl, 3.5); assert.equal(r.pos[0].opened_at, new Date(1797616820e3).toISOString());
  assert.equal(r.ord[0].limit, 46815.4); assert.equal(r.ord[0].mk, 'BTC');
  assert.equal(r.deals.length, 1); assert.equal(r.deals[0].mk, 'NFLX'); assert.equal(r.deals[0].how, 'ea');
  assert.equal(r.skips[0].mk, 'OIL');
  assert.equal(parseReport('POS|1|x|y|BUY|1|1|1|1|1'), null);   // no ACC line = not stored
});

test('21 Dec: near-miss trades (sbn) go to the EA as part N, risk % on the EA balance (+2%) so it lands on the smallest lot', () => {
  const { nearLines } = require('./sbmirror');
  const pos = { a: JSON.stringify({ id: 'sbn-BTC-H1-1797840000000-x', x: { mk: 'BTC' }, direction: 'SELL', entry: 45600, sl: 46000, volume: 0.01, vol0: 0.01, risk0: 4, opened_at: '2026-12-21T10:20:00.000Z' }) };
  const out = nearLines(pos, { acct: { balance: 1000 } });
  assert.equal(out.length, 1);
  const f = out[0].split('|');
  assert.deepEqual([f[0], f[1], f[2], f[3], f[9]], ['POS', 'sbn-BTC-H1-1797840000000-x', 'BTC', 'SELL', 'N']);
  // XM BTC: min 0.01 lot, $0.01 per 0.01 tick -> 400 x 0.01 = $4 per 0.01 lot; x1.3 on $1000 = 0.52%
  assert.equal(Number(f[7]), 0.52);
  assert.deepEqual(nearLines(pos, null), []);   // no EA report yet: nothing sent
});

test('22 Dec: stock indices are never sent to MT5 (Superbot, waiting orders, near misses); the dollar index still is', () => {
  const { lines, nearLines, noMt5 } = require('./sbmirror');
  const { ALL } = require('./ownsignals');
  assert.deepEqual(Object.keys(ALL).filter(noMt5).sort(), ['ASX', 'CAC', 'DAX', 'DJI', 'HSI', 'NASDAQ', 'NI225', 'RUT', 'SMI', 'SPX', 'SX5E', 'UKX']);
  const now = Date.parse('2026-12-22T12:00:00Z');
  const p = (mk) => JSON.stringify({ id: `sb-${mk}-H1-1`, x: { mk }, direction: 'BUY', entry: 100, sl: 99, volume: 1, vol0: 1, risk0: 5, opened_at: '2026-12-22T10:00:00Z' });
  const o = (mk) => ({ mk, side: 'BUY', limit: 100, stop: 99, risk: 0.5, t: now, c: 101, until: now + 3600e3 });
  const got = [...lines('2000', { a: p('NASDAQ'), b: p('BTC'), c: p('DXY') }, { x: o('DAX'), y: o('OIL') }, now).slice(1), ...nearLines({ a: p('DJI'), b: p('GOLD') }, { acct: { balance: 1000 } })];
  assert.deepEqual(got.map((l) => l.split('|')[2]), ['BTC', 'DXY', 'OIL', 'GOLD']);
});

test('22 Dec: news times go to the EA for its 4th bot; its trades come back with the market key', () => {
  const { newsLines, mkOf } = require('./sbmirror');
  const now = Date.parse('2026-12-22T12:00:00Z'), H = 3600e3;
  assert.deepEqual(newsLines([{ cur: 'USD', t: now + H }, { cur: 'USD', t: now + H }, { cur: 'AUD', t: now + H }, { cur: 'GBP', t: now - 3 * H }, { cur: 'JPY', t: now + 80 * H }], now), [`NEWS|USD|${(now + H) / 1000}`]);
  assert.deepEqual(newsLines(null, now), []);
  assert.equal(mkOf('sbd-NASDAQ-open-1797897600'), 'NASDAQ');
  assert.equal(mkOf('sbd-BTC-flip-1797897600'), 'BTC');
});

test('22 Dec: the 50:15:15:20 split', () => {
  const { V } = require('./versions'), pb = require('./pullback');
  assert.deepEqual([V.sb.parts.C.risk, V.sb.parts.A.risk, pb.tierOf(3.2)], [1.25, 0.375, 0.375]);
});

test('A+ V2 only (26 Dec, APlusV2.mq5): the reply names the bot and holds its trades, indices included; reports are kept apart', async () => {
  const mem = new Map([['xv:apv2:balance', 2681.41], ['xv:apv2:pos', { a: JSON.stringify({ id: 'apv2-NASDAQ-H1-1-x', direction: 'BUY', entry: 28275.4, sl: 28136.94, volume: 0.05, vol0: 0.05, risk0: 6.92, opened_at: '2026-12-24T19:21:13Z', x: { mk: 'NASDAQ' } }) }]]);
  const p = require.resolve('./store'), old = require.cache[p].exports;
  require.cache[p].exports = { ...old, db: () => ({ get: async (k) => mem.get(k) ?? null, hgetall: async (k) => mem.get(k) ?? null, set: async (k, v) => { mem.set(k, v); } }) };
  delete require.cache[require.resolve('./sbmirror')]; const M = require('./sbmirror');
  const L = (await M.replyAp(1e12)).trim().split('\n');
  assert.equal(L[0], 'OK|1000000000|2681.41|apv2'); assert.equal(L.length, 2); assert.match(L[1], /^POS\|apv2-NASDAQ-H1-1-x\|NASDAQ\|BUY\|28275.4\|28136.94\|1\|0.258\|/);
  await M.store('ACC|A2 1.00|1|XM|USD|2000|2000|2000|100|in sync', 1e12, 'apv2');
  assert.equal(mem.get('xv:apv2:mt5').acct.balance, 2000); assert.equal(mem.has('xv:sb:mt5'), false);
  require.cache[p].exports = old;
});
