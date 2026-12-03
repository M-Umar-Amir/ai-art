// Stand-in signal source until Tradepedia is connected (roadmap G03).
// A plain, explainable H1 trend rule. It is a test generator for the
// approval workflow, not a recommendation.
//   BUY  when EMA20 > EMA50 and the last close is above EMA20
//   SELL when EMA20 < EMA50 and the last close is below EMA20
//   stop 1.5 x ATR(14), target 3 x ATR(14) (reward:risk 2:1)
//   score = EMA gap measured in ATRs (stronger trend first)
const { round } = require('./instruments');

function ema(values, n) {
  const k = 2 / (n + 1);
  let e = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

function atr(candles, n = 14) {
  const tr = candles.slice(1).map((c, i) => Math.max(c.h - c.l, Math.abs(c.h - candles[i].c), Math.abs(c.l - candles[i].c)));
  const recent = tr.slice(-n);
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

function setup(symbol, candles, digits, nowMs = Date.now()) {
  if (!candles || candles.length < 60) return null;
  const last = candles[candles.length - 1];
  if (nowMs - last.t > 2 * 3600 * 1000) return null;          // market closed / stale
  const closes = candles.map((c) => c.c);
  const fast = ema(closes, 20), slow = ema(closes, 50), a = atr(candles);
  if (!(a > 0)) return null;
  const price = last.c;
  let direction = null;
  if (fast > slow && price > fast) direction = 'BUY';
  else if (fast < slow && price < fast) direction = 'SELL';
  if (!direction) return null;
  const side = direction === 'BUY' ? 1 : -1;
  const f = (v) => round(v, digits);
  return {
    symbol, direction, entry: f(price), sl: f(price - side * 1.5 * a), tp: f(price + side * 3 * a),
    score: Math.abs(fast - slow) / a,
    reason: `H1 ${direction === 'BUY' ? 'uptrend' : 'downtrend'}: EMA20 ${f(fast)} ${direction === 'BUY' ? 'above' : 'below'} `
      + `EMA50 ${f(slow)}; stop 1.5×ATR, target 3×ATR (ATR ${f(a)})`,
  };
}

module.exports = { setup, ema, atr };
