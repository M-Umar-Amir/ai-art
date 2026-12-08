// The chart reader (epical.art/trade/experiment, 4th bot, added 7 Dec 2026): it gets every Tradepedia
// signal but does not follow it blindly. It reads the signal's own chart (Tradepedia's XM candles on the
// signal's timeframe, only the candles that had CLOSED when the signal activated) the way a trader would:
//   1. Trend: the 20- and 50-candle averages (EMA) and where the price sits against them, the slope of
//      the 50, and the swing structure (higher highs and lows, or lower ones).
//   2. Candles: the last closed candles: engulfing, hammer / shooting star, a strong close, or a doji.
//   3. Elliott wave principle, as fixed rules on the chart's swings (zigzag of 1.5 x ATR):
//      - after one move in the signal's direction, a pullback of 38-79% that stays above the start of
//        that move is a likely wave 2, so the signal would catch wave 3 (the strongest): good;
//      - after two moves (higher high, higher low), a 24-62% pullback that stays clear of the first
//        move's top is a likely wave 4, so the signal would catch wave 5: good, but the last leg;
//      - three or more moves already made (a five-wave move looks complete): an A-B-C correction is
//        more likely next, so the signal comes late: bad;
//      - a pullback deeper than 79%, or below the start of the move: the move has failed: bad.
//   4. Cost: XM's spread against the stop. Over 35% of the stop and the trade starts a third of the way
//      to its stop-loss (the model lab's one steady finding: this is what loses money).
// It takes the signal only when the trend agrees (score 1 or 2), the three readings add up to 2 or more,
// and the cost is acceptable. Stop and target stay Tradepedia's.
const round = (v, d = 3) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));
// Tradepedia sends about 49 candles before a crypto signal (110+ for gold, indices, FX): 45 is the floor.
const MIN_CANDLES = 45;
// The rule's settings. trend: 'with1' (the trend goes the signal's way), 'with2' (strongly), 'any', 'counter'
// (against the trend); wave: 'any', 'notBad' (no bad wave position), 'good' (wave 2 or wave 4 only).
const SETTINGS = { minTfMin: 0, trend: 'with1', minTotal: 2, wave: 'any', maxCost: 0.35 };
const MAX_SPREAD_VS_STOP = SETTINGS.maxCost;
// Crypto settings TRAINED on 7 Dec 2026 on 60 days of Binance 5-minute prices (7 Oct - 6 Dec, 48 coins):
// 1.58 million practice trades, each with the stop / target-1 distances of real Tradepedia signals on that
// coin and timeframe and XM's spread, read by this file on the 50 closed candles Tradepedia sends live
// (D:/ai-art/trading-automation/ml-lab/scripts/chartread_train.js). Picked on the first 40 days as the best
// rule that still uses the chart reading and does not bet against the trend. On the unseen last 20 days:
// -$0.25 per $10 at risk (every trade -$3.78, the starting rules -$0.69); on the 33 real Tradepedia crypto
// signals it would have taken (2-6 Dec): +$4.33 per $10 at risk, too few to trust yet. What the training
// showed: XM's spread against the stop decides almost everything; trend and candle made no difference on
// crypto; a bad wave position (failed move, late wave) was slightly worse. Other markets: starting rules.
//
// Per market, TRAINED later on 7 Dec on Yahoo history (ml-lab/scripts/chartread_train_mkts.js): gold, silver,
// Nasdaq 100, crude oil (WTI prices; the rule covers WTI and Brent) and Bitcoin. 397,000 practice trades:
// 60 days of 5-minute bars for 5-30 minute charts, two years of hourly bars (Bitcoin one year) for 1-hour and
// 4-hour charts; stop and target of real Tradepedia signals on that market (stop in ATRs), XM's spread, the
// 120 candles Tradepedia sends live (50 for Bitcoin). Picked on trades before 15 Nov; adopted only where it
// beat the market's current rule on the unseen trades from 17 Nov. Here the reading did matter: on the unseen
// trades, signals with a strong trend made +$0.90 per $10 at risk, against a strong trend -$1.24; failed
// moves were the worst wave position, wave-4 pullbacks the best. Gold, silver and oil keep the starting
// rules (they held up best); Nasdaq and Bitcoin take the trained ones. Unseen results are in TRAINING.
const TRAINED = {
  crypto: { minTfMin: 20, trend: 'any', minTotal: -9, wave: 'notBad', maxCost: 0.15 },
  GOLD: { ...SETTINGS }, SILVER: { ...SETTINGS }, OIL: { ...SETTINGS },
  NASDAQ: { minTfMin: 30, trend: 'any', minTotal: -9, wave: 'notBad', maxCost: 0.05 },
  BTC: { minTfMin: 20, trend: 'with2', minTotal: 2, wave: 'notBad', maxCost: 0.25 },
};
// What the page shows: per $10 at risk after XM's spread, on trades the training never saw.
const TRAINING = {
  at: '2026-12-07',
  markets: [
    { key: 'GOLD', name: 'Gold', rule: 'starting rules, kept', unseen: 2.68, every: 0.65 },
    { key: 'SILVER', name: 'Silver', rule: 'starting rules, kept', unseen: 0.57, every: -0.36 },
    { key: 'OIL', name: 'Crude oil', rule: 'starting rules, kept', unseen: -0.48, every: -0.55 },
    { key: 'NASDAQ', name: 'Nasdaq 100', rule: 'trained', unseen: -0.70, every: -0.66 },
    { key: 'BTC', name: 'Bitcoin', rule: 'trained', unseen: 2.05, every: -0.22 },
    { key: 'crypto', name: 'Other crypto', rule: 'trained (Binance)', unseen: -0.25, every: -3.78 },
    { key: 'other', name: 'Everything else', rule: 'starting rules, not trained', unseen: null, every: null },
  ],
};
// Which trained market a desk symbol is, or null.
function marketKey(symbol) {
  const u = String(symbol || '').toUpperCase();
  if (/^(GOLD|XAUUSD)/.test(u)) return 'GOLD';
  if (/^(SILVER|XAGUSD)/.test(u)) return 'SILVER';
  if (/^(US100|NAS100|USTEC|NDX|NASDAQ)/.test(u)) return 'NASDAQ';
  if (/^(OIL|WTI|USOIL|XTIUSD|BRENT|UKOIL|XBRUSD)/.test(u)) return 'OIL';
  if (/^BTCUSD/.test(u)) return 'BTC';
  return null;
}
// The market's own settings first, then its class's (crypto), then the starting rules.
const settingsFor = (cls, symbol) => ({ ...SETTINGS, ...(TRAINED[cls] || {}), ...(TRAINED[marketKey(symbol)] || {}) });
const trainedKey = (cls, symbol) => (TRAINED[marketKey(symbol)] ? marketKey(symbol) : TRAINED[cls] ? cls : null);
const TREND_OK = { any: () => true, with1: (t) => t >= 1, with2: (t) => t >= 2, counter: (t) => t <= -1 };
const WAVE_OK = { any: () => true, notBad: (w) => w >= 0, good: (w) => w >= 1 };

function ema(xs, n) {
  const k = 2 / (n + 1), out = [];
  let e = null;
  for (const x of xs) { e = e == null ? x : x * k + e * (1 - k); out.push(e); }
  return out;
}

function atr(c, n = 14) {
  const tr = c.map((b, i) => (i ? Math.max(b[2] - b[3], Math.abs(b[2] - c[i - 1][4]), Math.abs(b[3] - c[i - 1][4])) : b[2] - b[3]));
  const last = tr.slice(-n);
  return last.reduce((a, v) => a + v, 0) / (last.length || 1);
}

// Swing points: a high is confirmed once the price has fallen `size` from it, a low once it has risen
// `size`. Returns alternating pivots [{ i, p, type: 'H' | 'L' }], oldest first; the last leg (from the
// last pivot to now) is still open.
function zigzag(c, size) {
  const piv = [];
  let dir = 0, ext = { i: 0, p: c[0][4] }, hi = { i: 0, p: c[0][2] }, lo = { i: 0, p: c[0][3] };
  for (let i = 1; i < c.length; i++) {
    const [, , h, l] = c[i];
    if (dir === 0) {
      if (h > hi.p) hi = { i, p: h };
      if (l < lo.p) lo = { i, p: l };
      if (hi.p - lo.p >= size) {
        if (hi.i > lo.i) { piv.push({ ...lo, type: 'L' }); dir = 1; ext = hi; } else { piv.push({ ...hi, type: 'H' }); dir = -1; ext = lo; }
      }
      continue;
    }
    if (dir === 1) {
      if (h > ext.p) ext = { i, p: h };
      else if (ext.p - l >= size) { piv.push({ ...ext, type: 'H' }); dir = -1; ext = { i, p: l }; }
    } else {
      if (l < ext.p) ext = { i, p: l };
      else if (h - ext.p >= size) { piv.push({ ...ext, type: 'L' }); dir = 1; ext = { i, p: h }; }
    }
  }
  return { pivots: piv, open: { ...ext, type: dir === 1 ? 'H' : dir === -1 ? 'L' : null } };
}

// +2 strong up ... -2 strong down
function trendOf(c, piv) {
  const closes = c.map((b) => b[4]);
  const e20 = ema(closes, 20), e50 = ema(closes, 50);
  const n = closes.length - 1, px = closes[n];
  const slope = e50[n] - e50[Math.max(0, n - 10)];
  let s = 0;
  if (px > e20[n] && e20[n] > e50[n] && slope > 0) s = 2;
  else if (px < e20[n] && e20[n] < e50[n] && slope < 0) s = -2;
  else if (px > e50[n] && e20[n] > e50[n]) s = 1;
  else if (px < e50[n] && e20[n] < e50[n]) s = -1;
  const H = piv.filter((p) => p.type === 'H').slice(-2), L = piv.filter((p) => p.type === 'L').slice(-2);
  let st = 0;
  if (H.length === 2 && L.length === 2) {
    if (H[1].p > H[0].p && L[1].p > L[0].p) st = 1;
    else if (H[1].p < H[0].p && L[1].p < L[0].p) st = -1;
  }
  if (s === 0 && st) s = st;
  else if (st && Math.sign(st) !== Math.sign(s)) s -= Math.sign(s);
  const word = s >= 2 ? 'strong uptrend' : s === 1 ? 'mild uptrend' : s <= -2 ? 'strong downtrend' : s === -1 ? 'mild downtrend' : 'no clear trend';
  const why = s ? `price ${px > e50[n] ? 'above' : 'below'} its 50-candle average, which is ${slope > 0 ? 'rising' : slope < 0 ? 'falling' : 'flat'}${st ? `; ${st > 0 ? 'higher highs and lows' : 'lower highs and lows'}` : ''}` : 'price between its averages, swings mixed';
  return { s, word, why };
}

// +1 bullish, -1 bearish, 0 nothing to read
function candleOf(c) {
  const b1 = c[c.length - 1], b0 = c[c.length - 2];
  const [, o, h, l, cl] = b1, r = h - l || 1e-12, body = Math.abs(cl - o);
  const up = Math.min(o, cl), dn = Math.max(o, cl);
  const lowerWick = up - l, upperWick = h - dn;
  const prevBull = b0[4] > b0[1], prevBear = b0[4] < b0[1];
  if (prevBear && cl > o && cl >= b0[1] && o <= b0[4]) return { s: 1, word: 'bullish engulfing candle' };
  if (prevBull && cl < o && cl <= b0[1] && o >= b0[4]) return { s: -1, word: 'bearish engulfing candle' };
  if (body <= 0.1 * r) return { s: 0, word: 'doji (indecision)' };
  if (lowerWick >= 2 * body && upperWick <= body && cl >= l + 0.66 * r) return { s: 1, word: 'hammer (buyers pushed back)' };
  if (upperWick >= 2 * body && lowerWick <= body && cl <= l + 0.34 * r) return { s: -1, word: 'shooting star (sellers pushed back)' };
  if (body >= 0.6 * r && cl > o && cl >= h - 0.2 * r) return { s: 1, word: 'strong bullish close' };
  if (body >= 0.6 * r && cl < o && cl <= l + 0.2 * r) return { s: -1, word: 'strong bearish close' };
  return { s: 0, word: 'ordinary candle' };
}

// Elliott wave position for a trade in direction `sign` (+1 buy, -1 sell): +1 good, -1 bad, 0 unclear.
// Prices are flipped for a sell, so "up" always means the trade's way, "tops" the turns its way.
// legsTo(k): the moves the trade's way in the rising run that ends at top k (each one a higher top
// from a higher bottom than the one before).
function waveOf(c, zz, sign) {
  const px = c[c.length - 1][4] * sign;
  const P = zz.pivots.map((p) => ({ v: p.p * sign, top: (p.type === 'H') === (sign > 0) }));
  if (P.length < 2) return { s: 0, word: 'not enough swings to count waves', fib: null };
  const legsTo = (k) => {
    let n = 0;
    while (k >= 1 && P[k].top && !P[k - 1].top && P[k].v > P[k - 1].v) {
      n++;
      if (k >= 3 && P[k - 2].top && P[k - 2].v < P[k].v && P[k - 3].v < P[k - 1].v) k -= 2; else break;
    }
    return n;
  };
  const n = P.length - 1, last = P[n];
  if (last.top) {
    // a pullback from the latest top is under way
    const start = P[n - 1];
    if (!(last.v > start.v)) return { s: 0, word: 'no clear swing', fib: null };
    const depth = (last.v - px) / (last.v - start.v), fib = round(depth, 3), pct = Math.round(depth * 100);
    const legs = legsTo(n);
    if (depth > 0.786 || px <= start.v) return { s: -1, word: `a ${pct}% pullback erased the last move: the move has failed`, fib };
    if (legs >= 3) return { s: -1, word: 'three moves already made its way: a five-wave move looks complete, a correction is more likely', fib };
    if (legs === 2) {
      const wave1Top = P[n - 2].v;
      if (depth >= 0.236 && depth <= 0.618 && px > wave1Top) return { s: 1, word: `likely wave 4 (a ${pct}% pullback): the signal would catch wave 5, the last leg`, fib };
      if (px <= wave1Top) return { s: -1, word: 'the pullback overlaps the first wave: not a clean wave 4', fib };
      return { s: 0, word: `a ${pct}% pullback after two moves: not a clear wave 4`, fib };
    }
    if (depth >= 0.382) return { s: 1, word: `likely wave 2 (a ${pct}% pullback): the signal would catch wave 3`, fib };
    return { s: 0, word: `a shallow ${pct}% pullback: not a clear wave 2 yet`, fib };
  }
  // the price is moving the trade's way from the latest bottom
  const before = n >= 1 ? legsTo(n - 1) : 0;
  const rising = n >= 2 && last.v > P[n - 2].v;
  if (rising && before >= 2) return { s: -1, word: 'it would chase a late wave: a five-wave move is nearly complete', fib: null };
  if (rising && before === 1) return { s: 0, word: 'wave 3 may already be under way: entering mid-wave', fib: null };
  return { s: 0, word: 'the price is turning its way, no wave count yet', fib: null };
}

// ---- the teacher's toolset (user, 8 Dec 2026: "use these: Elliott on all degrees, KCT channeling, RSI divergence
// as primary, MACD, volume, Fibonacci"). Tested on two years of prices (ml-lab/scripts/chartread_tools.js): on
// the chart reader's textbook setups, RSI divergence at the end of the pullback and a pullback in the Fibonacci
// golden zone were the two tools that helped both on the 22 months the rule was picked on and on the six months
// it never saw. The others (higher degree, MACD, volume, channel, alternation, shape) did not hold up as filters.

// Wilder's RSI(14) on closes; null until it has 14 changes.
function rsi(closes, n = 14) {
  const out = new Array(closes.length).fill(null);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up; l += dn; if (i === n) { g /= n; l /= n; out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l); } continue; }
    g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n;
    out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

// RSI divergence at the end of the pullback, for a trade in direction `sign` (prices and RSI flipped for a sell,
// so "low" is always the turn against the trade). zz: the chart's zigzag (1.5 x ATR), atr: its average candle.
//   regular: inside the pullback (its own swings, half an average candle), the latest low is lower than the one
//            before but RSI is higher: selling pressure is fading.
//   hidden:  the pullback's low stays above the previous wave low (the start of the move), but RSI went lower
//            than it did there: the trend is resting, not turning.
// Returns { s: 1 | 0, kind: 'regular' | 'hidden' | null, word, points: [[i, price, rsi], [i, price, rsi]] | null }.
function divergenceOf(c, zz, sign, atr) {
  const P = zz.pivots.map((p) => ({ i: p.i, v: p.p * sign, top: (p.type === 'H') === (sign > 0) }));
  const n = P.length - 1, last = c.length - 1;
  if (n < 1 || !P[n].top) return { s: 0, kind: null, word: 'no pullback to read', points: null };
  const R = rsi(c.map((b) => b[4]));
  const lowF = (i) => (sign > 0 ? c[i][3] : -c[i][2]), rF = (i) => (R[i] == null ? null : sign > 0 ? R[i] : 100 - R[i]);
  const top = P[n];
  let lo = { i: top.i, v: Infinity };
  for (let i = top.i + 1; i <= last; i++) if (lowF(i) < lo.v) lo = { i, v: lowF(i) };
  const sz = zigzag(c.slice(top.i), 0.5 * atr);
  const lows = sz.pivots.filter((p) => (p.type === 'L') === (sign > 0)).map((p) => p.i + top.i);
  if (sz.open && sz.open.type && (sz.open.type === 'L') === (sign > 0)) lows.push(sz.open.i + top.i);
  const pt = (i) => [i, sign > 0 ? c[i][3] : c[i][2], R[i] == null ? null : round(R[i], 1)];
  if (lows.length >= 2) {
    const a = lows[lows.length - 2], b = lows[lows.length - 1];
    if (lowF(b) < lowF(a) && rF(b) != null && rF(a) != null && rF(b) > rF(a) + 1) {
      return { s: 1, kind: 'regular', word: `regular RSI divergence: the pullback made a ${sign > 0 ? 'lower low' : 'higher high'} but RSI did not (${Math.round(R[a])} then ${Math.round(R[b])})`, points: [pt(a), pt(b)] };
    }
  }
  const prev = P[n - 1];
  if (prev && rF(prev.i) != null && rF(lo.i) != null && lo.v > prev.v && rF(lo.i) < rF(prev.i) - 1) {
    return { s: 1, kind: 'hidden', word: `hidden RSI divergence: the pullback stayed ${sign > 0 ? 'above' : 'below'} the start of the move while RSI went ${sign > 0 ? 'lower' : 'higher'} (${Math.round(R[prev.i])} then ${Math.round(R[lo.i])})`, points: [pt(prev.i), pt(lo.i)] };
  }
  return { s: 0, kind: null, word: `no RSI divergence (RSI ${R[last] == null ? '–' : Math.round(R[last])})`, points: null };
}

// Fibonacci golden zone of a pullback: wave 2 retraces 50-65% of wave 1, wave 4 retraces 23.6-45% of wave 3.
const FIB_ZONE = { 2: [0.5, 0.65], 4: [0.236, 0.45] };
function fibZoneOf(wave, fib) {
  const [a, b] = FIB_ZONE[wave === 4 ? 4 : 2];
  const pct = fib == null ? null : Math.round(fib * 100);
  const ok = fib != null && fib >= a && fib <= b;
  return { s: ok ? 1 : 0, zone: [a, b], word: `${pct == null ? 'unknown' : `a ${pct}%`} pullback of wave ${wave === 4 ? 3 : 1}, ${ok ? 'inside' : 'outside'} the Fibonacci golden zone (${Math.round(a * 1000) / 10}-${b * 100}%)` };
}

// candles: [[tMs, o, h, l, c], ...]; act: activation time (ms); tfSec: candle length; side: 'BUY' | 'SELL';
// en / sl: Tradepedia's entry and stop; spread: XM's spread in price.
function assess({ candles, tfSec, act, side, en, sl, spread = 0, settings = SETTINGS }) {
  const S = { ...SETTINGS, ...settings };
  const c = (candles || []).filter((b) => b && b[0] + (tfSec || 0) * 1000 <= act && b[2] >= b[3]);
  if (c.length < MIN_CANDLES) return { none: `only ${c.length} closed candles before the signal (needs ${MIN_CANDLES})` };
  const sign = side === 'BUY' ? 1 : -1;
  const zz = zigzag(c, 1.5 * atr(c));
  const tr = trendOf(c, zz.pivots), cd = candleOf(c), wv = waveOf(c, zz, sign);
  const t = tr.s * sign, k = cd.s * sign, w = wv.s;
  const risk = Math.abs(Number(en) - Number(sl));
  const cost = risk > 0 ? spread / risk : null;
  const costOk = cost != null && cost <= S.maxCost;
  const tfMin = (tfSec || 0) / 60, tfOk = tfMin >= S.minTfMin;
  const trendOk = TREND_OK[S.trend](t), waveOk = WAVE_OK[S.wave](w);
  const total = t + k + w;
  const take = tfOk && trendOk && waveOk && total >= S.minTotal && costOk;
  const reasons = [];
  if (!tfOk) reasons.push(`a ${Math.round(tfMin)}-minute chart is too short (needs ${S.minTfMin} minutes or more)`);
  if (!trendOk) reasons.push(S.trend === 'counter' ? `it goes with the trend (${tr.word}): this rule fades trends` : t < 0 ? `the trend is against it (${tr.word})` : S.trend === 'with2' && t === 1 ? 'the trend its way is only mild' : 'no clear trend its way');
  if (trendOk && !waveOk) reasons.push(`the wave position is against it (${wv.word})`);
  if (trendOk && waveOk && total < S.minTotal) reasons.push('candles and waves do not back it up');
  if (!costOk) reasons.push(cost == null ? 'no stop distance' : `XM's spread is ${Math.round(cost * 100)}% of the stop`);
  return {
    take, score: total,
    info: { trend: tr.word, t, candle: cd.word, k, wave: wv.word, w, fib: wv.fib, cost: round(cost, 3), swings: zz.pivots.length },
    why: take ? `${tr.word}, ${cd.word}, ${wv.word}` : reasons.join('; '),
  };
}

module.exports = { MIN_CANDLES, SETTINGS, TRAINED, TRAINING, marketKey, settingsFor, trainedKey, MAX_SPREAD_VS_STOP, ema, atr, zigzag, trendOf, candleOf, waveOf, assess,
  rsi, divergenceOf, FIB_ZONE, fibZoneOf };
