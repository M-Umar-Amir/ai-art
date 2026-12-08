// node --test api/_lib/chartread.test.js — the chart reader (4th experiment bot, 7 Dec 2026): trend,
// candles, Elliott wave position and XM's spread, from the candles that closed before activation.
const test = require('node:test');
const assert = require('node:assert/strict');
const cr = require('./chartread');

// Candles from a price path: [bars, move] segments, 15-minute bars with a small wiggle.
function build(segs, start = 100, t0 = Date.UTC(2026, 11, 7, 0)) {
  const c = []; let p = start, i = 0;
  for (const [bars, move] of segs) for (let k = 0; k < bars; k++) {
    const o = p, cl = p + move / bars, w = Math.abs(move / bars) * 0.3 + 0.02;
    c.push([t0 + i * 900000, o, Math.max(o, cl) + w, Math.min(o, cl) - w, cl]); p = cl; i++;
  }
  return c;
}
const flat = Array.from({ length: 25 }, (_, k) => [2, k % 2 ? -0.4 : 0.4]);
const judge = (c, side, { stop = 2, spread = 0.05 } = {}) => {
  const en = c.at(-1)[4];
  return cr.assess({ candles: c, tfSec: 900, act: c.at(-1)[0] + 900000, side, en, sl: side === 'BUY' ? en - stop : en + stop, spread });
};

test('swings: a high counts once the price has fallen 1.5 ATR from it', () => {
  const c = build([...flat, [12, 8], [8, -4]]);
  const z = cr.zigzag(c, 1.5 * cr.atr(c));
  assert.deepEqual(z.pivots.map((p) => p.type), ['L', 'H']);
});

test('a first move up and a half pullback: likely wave 2, the buy is taken', () => {
  const a = judge(build([...flat, [12, 8], [8, -4]]), 'BUY');
  assert.equal(a.take, true, a.why);
  assert.equal(a.info.w, 1);
  assert.match(a.info.wave, /wave 2/);
  assert.ok(a.info.fib > 0.38 && a.info.fib < 0.62);
});

test('a bullish engulfing candle adds to it', () => {
  const c = build([...flat, [12, 8], [8, -4]]);
  const L = c.at(-1), o = L[4] - 0.05;
  c.push([L[0] + 900000, o, o + 0.6, o - 0.1, o + 0.55]);
  const a = judge(c, 'BUY');
  assert.equal(a.info.candle, 'bullish engulfing candle');
  assert.equal(a.info.k, 1);
  assert.equal(a.score, 3);
});

test('three moves up already made: a five-wave move looks complete, the buy comes late', () => {
  const a = judge(build([[40, 4], [10, 6], [6, -2], [10, 7], [6, -2.5], [10, 6], [6, -2]]), 'BUY');
  assert.equal(a.take, false);
  assert.equal(a.info.t, 2, 'strong uptrend');
  assert.equal(a.info.w, -1);
  assert.match(a.info.wave, /five-wave move looks complete/);
});

test('a downtrend: a sell in a wave 4 pullback is taken, a buy is against the trend', () => {
  const c = build([[60, -8], [10, 2], [10, -4], [6, 1.5]]);
  const sell = judge(c, 'SELL', { stop: 1 });
  assert.equal(sell.take, true, sell.why);
  assert.match(sell.info.wave, /wave 4/);
  const buy = judge(c, 'BUY', { stop: 1 });
  assert.equal(buy.take, false);
  assert.match(buy.why, /trend is against it/);
});

test('XM\'s spread over 35% of the stop: not taken, whatever the chart says', () => {
  const a = judge(build([...flat, [12, 8], [8, -4]]), 'BUY', { spread: 1.5 });
  assert.equal(a.take, false);
  assert.match(a.why, /spread is 75% of the stop/);
});

test('only candles that closed before activation are read', () => {
  const c = build([...flat, [12, 8], [8, -4]]);
  const a = cr.assess({ candles: c, tfSec: 900, act: c[30][0], side: 'BUY', en: 100, sl: 98, spread: 0.05 });
  assert.match(a.none, /only 30 closed candles/);
});

test('settings: a chart shorter than the timeframe limit is not taken, with the reason', () => {
  const c = build([...flat, [12, 8], [8, -4]]), en = c.at(-1)[4];
  const a = cr.assess({ candles: c, tfSec: 900, act: c.at(-1)[0] + 900000, side: 'BUY', en, sl: en - 2, spread: 0.05, settings: { minTfMin: 30 } });
  assert.equal(a.take, false);
  assert.match(a.why, /15-minute chart is too short \(needs 30 minutes or more\)/);
});

test('settings: wave "good" needs a wave 2 or 4; trend "with2" needs a strong trend', () => {
  const late = build([[40, 4], [10, 6], [6, -2], [10, 7], [6, -2.5], [10, 6], [6, -2]]);
  const en = late.at(-1)[4], args = { candles: late, tfSec: 900, act: late.at(-1)[0] + 900000, side: 'BUY', en, sl: en - 2, spread: 0.05 };
  const a = cr.assess({ ...args, settings: { wave: 'good', minTotal: -9 } });
  assert.equal(a.take, false);
  assert.match(a.why, /wave position is against it/);
  const b = cr.assess({ ...args, settings: { trend: 'with2', minTotal: -9 } });
  assert.equal(b.take, true, b.why);
  const w2 = build([...flat, [12, 8], [8, -4]]), e2 = w2.at(-1)[4];
  const c2 = cr.assess({ candles: w2, tfSec: 900, act: w2.at(-1)[0] + 900000, side: 'BUY', en: e2, sl: e2 - 2, spread: 0.05, settings: { trend: 'with2' } });
  assert.equal(c2.take, false);
  assert.match(c2.why, /only mild/);
});

test('trained crypto settings: 20-minute charts or more, no bad wave, spread at most 15% of the stop; other markets keep the starting rules', () => {
  assert.deepEqual(cr.settingsFor('crypto'), { minTfMin: 20, trend: 'any', minTotal: -9, wave: 'notBad', maxCost: 0.15 });
  assert.deepEqual(cr.settingsFor('metal'), cr.SETTINGS);
  const c = build([...flat, [12, 8], [8, -4]]), en = c.at(-1)[4];
  const a = cr.assess({ candles: c, tfSec: 1800, act: c.at(-1)[0] + 1800000, side: 'BUY', en, sl: en - 2, spread: 0.4, settings: cr.settingsFor('crypto') });
  assert.equal(a.take, false);
  assert.match(a.why, /spread is 20% of the stop/);
});

test('per-market settings: Bitcoin and Nasdaq trained, gold / silver / oil keep the starting rules, Brent counts as oil', () => {
  assert.equal(cr.marketKey('XAUUSD'), 'GOLD');
  assert.equal(cr.marketKey('US100Cash'), 'NASDAQ');
  assert.equal(cr.marketKey('BRENTCash'), 'OIL');
  assert.equal(cr.marketKey('OILCash'), 'OIL');
  assert.equal(cr.marketKey('ETHUSD'), null);
  assert.deepEqual(cr.settingsFor('crypto', 'BTCUSD'), { minTfMin: 20, trend: 'with2', minTotal: 2, wave: 'notBad', maxCost: 0.25 });
  assert.deepEqual(cr.settingsFor('crypto', 'ETHUSD'), cr.TRAINED.crypto);
  assert.deepEqual(cr.settingsFor('index', 'US100Cash'), { minTfMin: 30, trend: 'any', minTotal: -9, wave: 'notBad', maxCost: 0.05 });
  for (const s of ['GOLD', 'SILVER', 'OILCash']) assert.deepEqual(cr.settingsFor('metal', s), cr.SETTINGS, s);
  assert.equal(cr.trainedKey('crypto', 'BTCUSD'), 'BTC');
  assert.equal(cr.trainedKey('crypto', 'ETHUSD'), 'crypto');
  assert.equal(cr.trainedKey('fx', 'EURUSD'), null);
  assert.equal(cr.TRAINING.markets.length, 7);
});

// ---- 8 Dec: the toolset helpers the upgraded chart reader uses (RSI, RSI divergence, Fibonacci golden zone) ----
test('RSI stays between 0 and 100, is high after steady rises and low after steady falls', () => {
  const up = Array.from({ length: 40 }, (_, k) => 100 + k + (k % 3 === 0 ? -0.5 : 0));
  const r = cr.rsi(up);
  assert.equal(r[13], null);
  assert.ok(r.slice(14).every((v) => v >= 0 && v <= 100));
  assert.ok(r[39] > 70);
  assert.ok(cr.rsi(up.map((v) => 300 - v))[39] < 30);
});
test('the Fibonacci golden zone: 50-65% for a wave 2, 23.6-45% for a wave 4', () => {
  assert.equal(cr.fibZoneOf(2, 0.55).s, 1);
  assert.equal(cr.fibZoneOf(2, 0.7).s, 0);
  assert.equal(cr.fibZoneOf(2, 0.4).s, 0);
  assert.equal(cr.fibZoneOf(4, 0.3).s, 1);
  assert.equal(cr.fibZoneOf(4, 0.55).s, 0);
  assert.equal(cr.fibZoneOf(2, null).s, 0);
  assert.match(cr.fibZoneOf(2, 0.55).word, /55% pullback of wave 1, inside/);
});
test('RSI divergence: hidden when a pullback stays above the start of the move while RSI dips lower; none without a pullback', () => {
  // a slow, choppy fall to a low (RSI only moderately low), a steady rise, then a sharp pullback that stays above
  // that low while RSI goes lower than it was there
  const c = [];
  let p = 100, t = 0;
  const seg = (n, step, alt) => { for (let k = 0; k < n; k++) { const o = p; p += alt && k % 2 ? alt : step; c.push([t++, o, Math.max(o, p) + 0.1, Math.min(o, p) - 0.1, p]); } };
  seg(40, 0.05); seg(30, -0.9, 0.5); seg(30, 1); seg(12, -2);
  const atr = cr.atr(c), zz = cr.zigzag(c, 1.5 * atr);
  const d = cr.divergenceOf(c, zz, 1, atr);
  assert.equal(d.s, 1);
  assert.equal(d.kind, 'hidden');
  assert.equal(d.points.length, 2);
  assert.equal(cr.divergenceOf(c, zz, -1, atr).s, 0, 'for a sell the last swing is not a pullback');
});
