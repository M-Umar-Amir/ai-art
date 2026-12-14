// node --test api/_lib/dollar.test.js — the dollar link on epical.art/trade/experiment: how gold,
// silver, Bitcoin and the Nasdaq 100 move against the US dollar, and what its move points to.
const test = require('node:test');
const assert = require('node:assert/strict');
const dollar = require('./dollar');

const H = 3600000, T0 = Date.UTC(2026, 10, 1);
// A made-up month of hourly prices: gold moves 1.5x opposite the dollar, Bitcoin on its own.
function prices({ hours = 24 * 40, lastDayUsd = 0 } = {}) {
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  const usd = [], gold = [], btc = [];
  let u = 100, g = 3800, b = 50000;
  for (let i = 0; i < hours; i++) {
    const t = T0 + i * H;
    const du = i >= hours - 24 ? lastDayUsd / 24 : rnd() * 0.002;
    u *= Math.exp(du); g *= Math.exp(-1.5 * du + rnd() * 0.0004); b *= Math.exp(rnd() * 0.004);
    usd.push([t, u]); gold.push([t, g]); btc.push([t, b]);
  }
  return { usd, gold, btc, silver: [], nasdaq: [] };
}

test('hourly closes: one per hour, the latest in it', () => {
  const s = dollar.hourly([{ t: T0, c: 1 }, { t: T0 + 10 * 60000, c: 2 }, { t: T0 + H, c: 3 }, { t: T0 + 2 * H, c: null }]);
  assert.deepEqual(s, [[T0, 2], [T0 + H, 3]]);
});

test('gold moving opposite the dollar reads close to -1, Bitcoin on its own close to 0', () => {
  const px = prices();
  const at = px.usd.at(-1)[0];
  const a = dollar.analyse(px, at, { days: 10 });
  assert.ok(a.markets.gold.r30 < -0.95, `gold r30 ${a.markets.gold.r30}`);
  assert.ok(Math.abs(a.markets.gold.beta + 1.5) < 0.1, `gold beta ${a.markets.gold.beta}`);
  assert.ok(Math.abs(a.markets.btc.r30) < 0.2, `btc r30 ${a.markets.btc.r30}`);
  assert.equal(a.markets.silver.why, 'no prices');
  assert.equal(a.rolling.gold.length, 11);
  assert.ok(a.recent.length <= 81);
});

test('the dollar falls 0.5% in a day: gold points up (buy), Bitcoin has no clear link', () => {
  const px = prices({ lastDayUsd: -0.005 });
  const at = px.usd.at(-1)[0];
  const a = dollar.analyse(px, at, { days: 0 });
  assert.ok(a.usd.ch24 < -0.45 && a.usd.ch24 > -0.55, `dollar ${a.usd.ch24}`);
  assert.equal(a.markets.gold.side, 'BUY');
  assert.ok(a.markets.gold.points > 0.6, `gold points ${a.markets.gold.points}`);
  assert.equal(a.markets.btc.side, null);
  assert.equal(a.markets.btc.why, 'its link with the dollar is too weak lately');
  // a signal that activated a day earlier is judged with the dollar as it stood then
  const L = dollar.leanAt(a, 'gold', at);
  assert.equal(L.side, 'BUY');
  const before = dollar.leanAt({ ...a, recent: px.usd }, 'gold', at - 30 * H);
  assert.equal(before.side, null);
});

test('the rule: a clear link both ways and a real dollar move', () => {
  assert.equal(dollar.lean({ r30: -0.5, r7: -0.4, beta: -1 }, -0.3).side, 'BUY');
  assert.equal(dollar.lean({ r30: -0.5, r7: -0.4, beta: -1 }, 0.3).side, 'SELL');
  assert.equal(dollar.lean({ r30: 0.5, r7: 0.4, beta: 2 }, 0.2).side, 'BUY');
  assert.equal(dollar.lean({ r30: -0.5, r7: 0.4, beta: -1 }, -0.3).side, null, 'last 7 days disagree');
  assert.equal(dollar.lean({ r30: -0.15, r7: -0.4, beta: -1 }, -0.3).side, null, 'too weak over 30 days');
  assert.equal(dollar.lean({ r30: -0.25, r7: -0.4, beta: -1 }, -0.3).side, 'BUY', '0.2 is enough since 10 Dec');
  assert.equal(dollar.lean({ r30: -0.5, r7: -0.4, beta: -1 }, 0.05).side, null, 'dollar barely moved');
});

test('weekend gaps are not read as one hour', () => {
  const a = [[0, 1], [H, 1.01], [60 * H, 1.5], [61 * H, 1.52]];
  const b = [[0, 1], [H, 0.99], [60 * H, 0.5], [61 * H, 0.49]];
  assert.equal(dollar.pairedReturns(a, b, -1, 100 * H).length, 2);
});

test('crude oil (WTI) is the fifth market: the desk\'s oil symbols map to it, Brent does not', () => {
  assert.deepEqual(dollar.LINKED, ['gold', 'silver', 'btc', 'nasdaq', 'oil']);
  assert.equal(dollar.MARKETS.oil.yahoo, 'CL=F');
  for (const s of ['OILCash', 'WTI', 'USOIL', 'XTIUSD']) assert.equal(dollar.marketOf(s), 'oil', s);
  assert.equal(dollar.marketOf('BRENTCash'), null);
});

test('lean: the Dollar versions can wait for a smaller dollar move (14 Dec), V1 unchanged', () => {
  const d = require('./dollar');
  const link = { r30: -0.25, r7: -0.3, beta: -1.5 };
  assert.equal(d.lean(link, 0.07).side, null);                          // V1: 0.07% is under 0.1%
  assert.equal(d.lean(link, 0.07, { minMovePct: 0.05 }).side, 'SELL');  // versions: dollar up 0.07%, gold down
  assert.equal(d.lean({ r30: 0.1, r7: 0.08, beta: 0.7 }, 0.3, { minMovePct: 0.05 }).side, null);   // a weak link still says no
});
