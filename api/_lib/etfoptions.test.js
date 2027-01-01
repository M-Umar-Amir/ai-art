const test = require('node:test'), assert = require('node:assert/strict'), path = require('path'), { pathToFileURL } = require('url');
const mem = new Map(); let writes = 0; require('./store').db = () => ({ get: async (k) => mem.get(k) ?? null, set: async (k, v) => { writes++; mem.set(k, v); } });
const o = require('./etfoptions'), H = 36e5, NOW = Date.UTC(2026, 11, 29, 9), mod = (f) => import(pathToFileURL(path.join(__dirname, '../../trade/flow', f)).href);
test('volatility comes back out of a call + put price; a senseless price gives null', () => { for (const v of [0.12, 0.25, 0.6]) assert.ok(Math.abs(o.volOf(329, 330, o.straddle(329, 330, v, 0.05), 0.05) - v) < 0.001); assert.equal(o.volOf(329, 330, 0.5, 0.05), null); assert.equal(o.volOf(329, 330, 9, -1), null); });
test('one expiry is packed small: far strikes and empty ones are dropped', () => {
  const x = (strike, openInterest, lastPrice) => ({ strike, openInterest, lastPrice }), at = Date.UTC(2026, 11, 28, 21), p = o.pack({ expirationDate: Date.UTC(2027, 0, 15) / 1000, calls: [x(330, 50, 6), x(350, 900, 1), x(600, 5, 0.01), x(331, 0, 5)], puts: [x(330, 20, 7), x(300, 700, 1)] }, 329, at);
  assert.equal(p[0], Date.UTC(2027, 0, 15, 21)); assert.ok(p[1] > 0.15 && p[1] < 0.35); assert.deepEqual(p[2], [[300, 0, 700], [330, 50, 20], [350, 900, 0]]);
});
const rec = { fund: 'GLD', px: 330, at: NOW - 12 * H, got: NOW, ex: [[NOW + 400 * H, 0.25, [[300, 0, 700], [330, 50, 20], [350, 900, 0]]], [NOW + 200 * H, null, [[320, 0, 100]]]] };
test('a fund is asked once in 12 hours; after a failure the old record stays and Yahoo is left alone for 15 minutes', async () => {
  let n = 0; const ok = async (f, now) => { n++; return { ...rec, got: now }; }, bad = async () => { n++; throw new Error('down'); };
  assert.ok((await o.read('AAPL', NOW, ok)).error); assert.equal(n, 0); for (const h of [0, 1, 11]) assert.equal((await o.read('GLD', NOW + h * H, ok)).px, 330); assert.equal(n, 1); assert.equal(writes, 1);
  assert.equal((await o.read('GLD', NOW + 13 * H, bad)).px, 330); assert.equal((await o.read('GLD', NOW + 13.1 * H, bad)).px, 330); assert.equal(n, 2); await o.read('GLD', NOW + 13.5 * H, ok); assert.equal(n, 3); await o.read('GLD', NOW + 14 * H, ok); assert.equal(n, 3);
  assert.ok((await o.read('SLV', NOW, bad)).error); assert.ok((await o.read('SLV', NOW + 60000, bad)).error); assert.equal(n, 4);
});
test('fund walls are shown in the futures price', async () => { const { fundWalls } = await mod('options.js'), w = fundWalls(rec, 11, NOW); assert.equal(w.callWall.strike, 3850); assert.equal(w.putWall.strike, 3300); assert.equal(w.spot, 3630); assert.ok(w.move > 50 && w.move < 250); assert.ok(Math.abs(w.ratio - 820 / 950) < 1e-9); });
test('Deribit names of both coins', async () => { const { parseName } = await mod('options.js'); assert.equal(parseName('ETH-1JAN27-1600-C').strike, 1600); assert.equal(parseName('SOL-1JAN27-200-C'), null); });
test('US market hours in summer, winter and at the weekend', async () => { const { usOpen } = await mod('markets.js'), t = (m, d, h, i = 0) => usOpen(Date.UTC(2026, m, d, h, i)); assert.ok(!t(11, 29, 14, 29)); assert.ok(t(11, 29, 14, 30)); assert.ok(t(11, 29, 20, 59)); assert.ok(!t(11, 29, 21)); assert.ok(t(6, 7, 13, 30)); assert.ok(!t(6, 7, 20)); assert.ok(!t(11, 27, 16)); });
test('every market is complete, and server, evidence and list agree', async () => {
  const { MARKETS, rests } = await mod('markets.js'), { ruleRecord } = await mod('../signals/score.js'), { plan } = await mod('plan.js'), flow = require('./flow');
  for (const [k, m] of Object.entries(MARKETS)) {
    for (const f of ['symbol', 'name', 'group', 'unit', 'lotText']) assert.ok(m[f], k + f); for (const f of ['base', 'dec', 'half', 'bigUnit', 'lot', 'min', 'step', 'spread', 'night']) assert.ok(m[f] > 0, k + f);
    for (const r of m.rows) assert.ok(Math.abs(r / m.base - Math.round(r / m.base)) < 1e-9, k + r); assert.ok(m.rows.includes(m.row) && m.dom.includes(m.domRow)); if (!['Gas', 'Palladium'].includes(k)) assert.ok(ruleRecord('zone', k).n > 20, k); else assert.equal(ruleRecord('zone', k), null); if (!['Gas', 'Palladium', 'Platinum'].includes(k)) assert.ok(ruleRecord('bubble', k).n >= 20, k); // under 20 test trades shows nothing assert.equal(rests(m.symbol), !['BTC', 'ETH'].includes(k)); assert.ok(!m.etf || o.FUNDS.includes(m.etf));
    assert.ok(!(await flow.post({ act: 'settings', set: { on: true, risk: 0.5, dayLimit: 3, maxFall: 10, wallet: 1000, tf: '1h', kinds: ['control'], markets: ['BTC'], bubbles: [k] } })).error, k); assert.ok(!(await flow.post({ act: 'closebot', id: `${k}-1798534800000-b`, price: 5 })).error, k);
  }
  const p = plan({ market: 'Nasdaq', wallet: 1000, riskPct: 1, stop: 2 }); assert.equal(p.lots, 0.1); assert.ok(Math.abs(p.loss - 0.1 * 41.15 * 2.14) < 1e-9);
});
