// The scalper (experiment bot "sc", user 10 Dec 2026): the user's "short-candle reversal scalper" plan, in the version the
// tuning study picked when no spread is paid (user: "use best tuned version without xm spread, like i want to see what it
// does without it"). It PAYS NO SPREAD on purpose: the same rule after XM's spread lost on every test period, so this
// account shows the rule's raw behaviour, not something XM would pay.
//
// The rule, on 5-minute candles of the 41 XM markets (universe41, Yahoo prices), each candle judged once after it closes:
//   - the candle is short and undecided: its range at most 0.55 x the 14-candle average range (ATR, Wilder), its body at
//     most a quarter of its range (the plan's pattern 3, the "compression" candle);
//   - it leans one way: a buy after 3 falling candles, or a low at the lower Bollinger band (20, 2) or at the lowest low of
//     the last 24 candles (a sell mirrored);
//   - exhaustion (the plan's must): a buy only if its low is the lowest of the last 24 candles and 2 of the 3 candles before
//     it fell (a sell mirrored);
//   - stretched: a buy only below the 200-candle average, a sell only above it (fading the stretch);
//   - hours: the candle closes 07:00-17:00 UTC (London and New York mornings);
//   - entry at the next candle's open; stop 0.05 ATR beyond the candle's low (buy) or high (sell); target 1 ATR away;
//     closed at the 24th candle's close if neither (a stop and target in one candle = stop; a gap past the stop = the open);
//   - account (the plan's): 0.5% of the balance at risk, one trade per market, 4 losing trades in a row = 15 minutes
//     pause, no new trade for the rest of a UTC day once it lost 3% of that day's starting balance.
// Study (ml-lab/scripts/scalper_tune.js NOSPREAD=1, out/scalper_tune_nospread.log), per $10 risked, no spread: picked on
// Jan 2025 - May 2026 +3.57 (1,987 trades); unseen Jun - Nov 2026 +0.92 +-0.73 (806); unseen Yahoo 14 Sep - 10 Dec +3.60
// +-1.48 (534). With XM's spread the same rule: -2.62 / -2.43 / -3.58 (its stops are tiny: the spread is ~14% of the target).
const universe = require('./universe41');

const M5 = 300000;
const RULE = { maxRange: 0.55, maxBody: 0.25, prevN: 3, look: 24, bb: 20, ema: 200, buf: 0.05, target: 1, hold: 24,
  fromH: 7, toH: 17, riskPct: 0.5, dayLossPct: 3, lossRun: 4, pauseMin: 15 };
const SETTLE_MS = 15 * 60000;          // Yahoo's futures prices are ~10 minutes late: a candle is judged 15 minutes after it closes
const CATCHUP_MS = 3 * 3600000;        // after missed runs, candles older than this are only marked as seen
const START = 5000;
const STUDY = { at: '2026-12-10', spread: 'none', pick: { from: '2025-01-01', to: '2026-05-31', per10: 3.57, trades: 1987 },
  unseen1: { from: '2026-06-01', to: '2026-11-13', per10: 0.92, se10: 0.73, trades: 806 },
  unseen2: { from: '2026-09-14', to: '2026-12-10', per10: 3.60, se10: 1.48, trades: 534 },
  withSpread: { pick: -2.62, unseen1: -2.43, unseen2: -3.58 }, planDefaults: { pick: -1.61, unseen1: -1.69, unseen2: -1.23, noSpread: -0.52 },
  win: 0.27 };
const MARKETS = Object.fromEntries(universe.LIST.map(([key, name, group, symbol, yahoo]) => [key, { key, name, group, symbol, yahoo }]));

// ---- candle maths (closed candles [t, o, h, l, c]) ------------------------------------------------------------------
function indicators(k) {
  const n = k.length, atr = new Array(n).fill(null), lo = new Array(n).fill(null), hi = new Array(n).fill(null), ema = new Array(n).fill(null);
  let a = 0, s = 0;
  for (let i = 1; i < n; i++) {
    const tr = Math.max(k[i][2] - k[i][3], Math.abs(k[i][2] - k[i - 1][4]), Math.abs(k[i][3] - k[i - 1][4]));
    if (i <= 14) { s += tr; if (i === 14) { a = s / 14; atr[i] = a; } } else { a = (a * 13 + tr) / 14; atr[i] = a; }
  }
  for (let i = RULE.bb - 1; i < n; i++) {
    let sx = 0, sxx = 0;
    for (let j = i - RULE.bb + 1; j <= i; j++) { sx += k[j][4]; sxx += k[j][4] * k[j][4]; }
    const mu = sx / RULE.bb, sd = Math.sqrt(Math.max(0, sxx / RULE.bb - mu * mu));
    lo[i] = mu - 2 * sd; hi[i] = mu + 2 * sd;
  }
  let e = n ? k[0][4] : 0;
  for (let i = 1; i < n; i++) { e += (2 / (RULE.ema + 1)) * (k[i][4] - e); if (i >= RULE.ema) ema[i] = e; }
  return { atr, lo, hi, ema };
}

// The rule on candle i: null, or { side: 'BUY'|'SELL', entry index, stop, target, why }
function judge(k, ind, i) {
  if (i < Math.max(30, RULE.look) || i + 1 >= k.length) return null;
  const [t, o, h, l, c] = k[i], A = ind.atr[i], E = ind.ema[i];
  if (!(A > 0) || E == null) return null;
  if (k[i + 1][0] !== t + M5) return null;                       // the next candle must follow straight on
  const close = new Date(t + M5), hr = close.getUTCHours();
  if (hr < RULE.fromH || hr >= RULE.toH || close.getUTCDay() === 6) return null;   // as the study: Saturdays out
  const R = h - l, B = Math.abs(c - o);
  if (!(R > 0) || R > RULE.maxRange * A || B > RULE.maxBody * R) return null;
  let lowK = Infinity, highK = -Infinity, nd = 0, nu = 0, nd3 = 0, nu3 = 0;
  for (let j = i - RULE.look + 1; j <= i; j++) { lowK = Math.min(lowK, k[j][3]); highK = Math.max(highK, k[j][2]); }
  for (let j = i - RULE.prevN; j < i; j++) { if (k[j][4] < k[j][1]) nd++; if (k[j][4] > k[j][1]) nu++; }
  for (let j = i - 3; j < i; j++) { if (k[j][4] < k[j][1]) nd3++; if (k[j][4] > k[j][1]) nu3++; }
  const bull = nd === RULE.prevN || l <= ind.lo[i] || l <= lowK, bear = nu === RULE.prevN || h >= ind.hi[i] || h >= highK;
  const okBuy = bull && l <= lowK && nd3 >= 2, okSell = bear && h >= highK && nu3 >= 2;
  let side = 0;
  if (bull && bear) side = okBuy ? 1 : okSell ? -1 : 0; else if (okBuy) side = 1; else if (okSell) side = -1;
  if (!side) return null;
  if (side > 0 ? !(c <= E) : !(c > E)) return null;             // stretched against the 200-candle average
  const en = k[i + 1][1], sl = side > 0 ? l - RULE.buf * A : h + RULE.buf * A;
  if (!(side * (en - sl) > 0)) return null;
  const tp = en + side * RULE.target * A;
  const why = `short ${side > 0 ? 'falling' : 'rising'}-run candle (range ${(R / A).toFixed(2)} ATR) at the ${side > 0 ? 'lowest low' : 'highest high'} of 24 candles, ${side > 0 ? 'below' : 'above'} the 200-candle average`;
  return { side: side > 0 ? 'BUY' : 'SELL', i, entryAt: k[i + 1][0], en, sl, tp, atr: A, why };
}

// Where a trade ends on the candles after it opened: { price, reason, at } or null (still open). k from the entry candle on.
function exitOf(p, k) {
  const side = p.direction === 'BUY' ? 1 : -1, from = Date.parse(p.opened_at);
  let held = 0;
  for (let q = 0; q < k.length; q++) {
    const [t, o, h, l, c] = k[q];
    if (t < from) continue;
    if (held > 0 && (side > 0 ? o <= p.sl : o >= p.sl)) return { price: o, reason: 'stop-loss', at: t + M5 };
    if (side > 0 ? l <= p.sl : h >= p.sl) return { price: p.sl, reason: 'stop-loss', at: t + M5 };
    if (side > 0 ? h >= p.tp : l <= p.tp) return { price: p.tp, reason: 'target', at: t + M5 };
    held++;
    if (held >= RULE.hold) return { price: c, reason: 'time-limit', at: t + M5 };
  }
  return null;
}

// Yahoo 5-minute candles (5 days: the 200-candle average needs history), closed ones only. off: none (5-minute buckets).
async function load({ fetchChart, nowMs = Date.now(), keys = Object.keys(MARKETS), limit = 8 } = {}) {
  const out = {};
  let next = 0;
  const one = async (mk) => {
    try {
      const r = await fetchChart(MARKETS[mk].yahoo, '5m', '5d');
      const k = r.candles.filter((b) => b.t % M5 === 0 && b.t + M5 <= nowMs && b.h >= b.l).map((b) => [b.t, b.o, b.h, b.l, b.c]);
      out[mk] = k.length ? { k, price: Number.isFinite(r.price) ? r.price : k[k.length - 1][4] } : null;
    } catch (e) { out[mk] = null; }
  };
  await Promise.all(Array.from({ length: Math.min(limit, keys.length) }, async () => { while (next < keys.length) await one(keys[next++]); }));
  return out;
}

module.exports = { RULE, START, STUDY, MARKETS, SETTLE_MS, CATCHUP_MS, M5, indicators, judge, exitOf, load };
