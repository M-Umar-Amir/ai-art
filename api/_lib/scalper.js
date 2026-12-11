// The scalper (experiment bot "sc", user 10 Dec 2026): the user's "short-candle reversal scalper" plan, in the version the
// tuning study picked when no spread is paid (user: "use best tuned version without xm spread, like i want to see what it
// does without it"). It PAYS NO SPREAD on purpose: the same rule after XM's spread lost on every test period, so this
// account shows the rule's raw behaviour, not something XM would pay.
//
// The rule, on 5-minute candles of the 41 XM markets (universe41, Yahoo prices), each candle judged once after it closes:
//   - the candle is short and undecided: its range at most 0.55 x the 14-candle average range (ATR, Wilder), its body at
//     most a quarter of its range (the plan's pattern 3, the "compression" candle);
//   - it leans one way: a buy after 3 falling candles, or a low at the lower Bollinger band (20, 2) or at the lowest low of
//     the last 12 candles (a sell mirrored);
//   - exhaustion (the plan's must): a buy only if its low is the lowest of the last 12 candles and 2 of the 3 candles before
//     it fell (a sell mirrored);
//   - stretched: a buy only below the 200-candle average, a sell only above it (fading the stretch);
//   - hours: all, except 20:30-23:30 UTC (rollover), Saturdays and Fridays from 19:30 UTC (the weekend gap);
//   - entry at the next candle's open; stop 0.05 ATR beyond the candle's low (buy) or high (sell); since 10 Dec evening the
//     target is the DAY'S AVERAGE PRICE (UTC day so far, average of (high+low+close)/3, as known when each candle opens; the
//     trade is only taken when that average is on the profit side of the entry); trades opened before keep their 1 ATR target;
//     closed at the 24th candle's close if neither (a stop and target in one candle = stop; a gap past the stop = the open);
//   - account (the plan's): 0.5% of the balance at risk, one trade per market, 4 losing trades in a row = 15 minutes
//     pause, no new trade for the rest of a UTC day once it lost 3% of that day's starting balance.
// Study (ml-lab/scripts/scalper_tune.js NOSPREAD=1 RATE=5160,8256, out/scalper_tune_nospread_rate.log; user, 10 Dec: "make sure
// no spread scalper trader bot makes around 20 trades a day"): the best version among those trading ~20 a day on the 41
// markets, per $10 risked, no spread: picked on Jan 2025 - May 2026 +2.85 (7,488 trades); unseen Jun - Nov 2026 +1.48 +-0.44
// (2,774); unseen Yahoo 14 Sep - 10 Dec +2.35 +-0.78 (1,542, 18 a day). The first version (10 Dec morning: 24-candle
// extreme, 07-17 UTC only) made ~6 a day: +0.92 / +3.60. With XM's spread these rules lose (stops of a few ticks).
// 10 Dec evening (user: "search web like my scalper works and see if you can find improvement", then "yes"): exit at the day's
// average price instead of 1 ATR (ml-lab/scripts/scalper_improve.js, out/scalper_improve.log; from the web research: exit at
// the mean). No spread, per $10: picked +3.19 (6,912 trades); unseen Jun - Nov +3.04 +-0.84 (2,541); unseen Yahoo +4.65 +-2.29
// (1,430, ~20 a day). With XM's spread still a loss (-3.99 / -4.18 / -4.95): nothing of the 864 versions tested survived it.
// 11 Dec 2026 (user: "update scalper with the version that looks most positive without spread", then "head-to-head
// first", then "both rules"): a SECOND rule in the same account, the short-candle COLOUR FADE (judgeB below), from
// ml-lab/scripts/shortcandle_colour.js (5m pick: range <= 0.3 ATR, wicks <= half the body, colour agrees with the 12-candle
// move, against the colour, 0.5 ATR stop, out after 6 candles). The user's idea was "a short green candle is followed by a
// big red one": on average it is not (next candle opposite 43-51%, smaller than usual), but as a no-spread trade the pick
// held up. Head-to-head in this account's rules (ml-lab/scripts/scalper_h2h.js, out/scalper_h2h.log), per $10, no spread:
// colour fade alone +1.98 picked / +5.47 unseen Jun-Dec / +3.06 Yahoo; both rules in one account +2.98 / +2.77 / +3.40,
// the most money in both unseen periods, deeper dips (41% / 50%). With XM's spread every version lost.
// The live rule (judge) is checked first; the colour fade only on a candle it did not take.
const universe = require('./universe41');

const M5 = 300000;
const RULE = { maxRange: 0.55, maxBody: 0.25, prevN: 3, look: 12, bb: 20, ema: 200, buf: 0.05, target: 1, exit: 'dav', hold: 24,
  riskPct: 0.5, dayLossPct: 3, lossRun: 4, pauseMin: 15 };
const RULE_B = { name: 'colour fade', maxRange: 0.3, maxWick: 0.5, look: 12, stopAtr: 0.5, hold: 6 };
const SETTLE_MS = 15 * 60000;          // Yahoo's futures prices are ~10 minutes late: a candle is judged 15 minutes after it closes
const CATCHUP_MS = 3 * 3600000;        // after missed runs, candles older than this are only marked as seen
const START = 5000;
const STUDY = { at: '2026-12-10', spread: 'none', perDay: 20, exit: 'the day\'s average price', pick: { from: '2025-01-01', to: '2026-05-31', per10: 3.19, trades: 6912 },
  unseen1: { from: '2026-06-01', to: '2026-11-13', per10: 3.04, se10: 0.84, trades: 2541 },
  unseen2: { from: '2026-09-14', to: '2026-12-10', per10: 4.65, se10: 2.29, trades: 1430 },
  before: { exit: '1 ATR', unseen1: 1.48, unseen2: 2.35 },
  withSpread: { pick: -3.99, unseen1: -4.18, unseen2: -4.95 }, planDefaults: { pick: -1.61, unseen1: -1.69, unseen2: -1.23, noSpread: -0.52 },
  win: 0.27,
  colour: { at: '2026-12-11', rule: RULE_B, alone: { pick: 1.98, unseen1: 5.47, se1: 1.46, unseen2: 3.06, se2: 0.99, perDay: [4.2, 23.1] },
    both: { pick: 2.98, unseen1: 2.77, se1: 0.85, unseen2: 3.40, se2: 1.00, perDay: [13.0, 28.7], dip: [40.6, 49.9] },
    liveAlone: { unseen1: 2.87, unseen2: 5.65 }, nextOpposite: '43-51%' } };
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
  return { atr, lo, hi, ema, dav: dayAverage(k) };
}
// the day's average price after each candle: UTC day so far, average of (high + low + close) / 3 (no volume in the data)
function dayAverage(k) {
  const out = new Array(k.length).fill(null); let day = -1, s = 0, n = 0;
  for (let i = 0; i < k.length; i++) { const d = Math.floor(k[i][0] / 86400000); if (d !== day) { day = d; s = 0; n = 0; } s += (k[i][2] + k[i][3] + k[i][4]) / 3; n++; out[i] = s / n; }
  return out;
}

// The rule on candle i: null, or { side: 'BUY'|'SELL', entry index, stop, target, why }
function judge(k, ind, i) {
  if (i < Math.max(30, RULE.look) || i + 1 >= k.length) return null;
  const [t, o, h, l, c] = k[i], A = ind.atr[i], E = ind.ema[i];
  if (!(A > 0) || E == null) return null;
  if (k[i + 1][0] !== t + M5) return null;                       // the next candle must follow straight on
  const close = new Date(t + M5), hr = close.getUTCHours();
  const mins = hr * 60 + close.getUTCMinutes(), wd = close.getUTCDay();
  if (mins >= 20 * 60 + 30 && mins < 23 * 60 + 30) return null;   // rollover: XM's spreads widen (as the study)
  if (wd === 6 || (wd === 5 && mins >= 19 * 60 + 30)) return null; // Saturdays, and Friday evening before the weekend gap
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
  const tp = RULE.exit === 'dav' ? ind.dav[i] : en + side * RULE.target * A;
  if (!(side * (tp - en) > 0)) return null;                       // the day's average must be on the profit side
  const why = `short ${side > 0 ? 'falling' : 'rising'}-run candle (range ${(R / A).toFixed(2)} ATR) at the ${side > 0 ? 'lowest low' : 'highest high'} of 12 candles, ${side > 0 ? 'below' : 'above'} the 200-candle average`;
  return { side: side > 0 ? 'BUY' : 'SELL', i, entryAt: k[i + 1][0], en, sl, tp, atr: A, exit: RULE.exit, why: why + (RULE.exit === 'dav' ? '; target: back to the day\'s average price' : '') };
}

// The second rule (11 Dec), the colour fade, on candle i: null, or the same shape as judge() with exit 'colour' and no target.
// The candle: body > 0, range at most 0.3 x the ATR of the candle before, each wick at most half the body; its colour (green
// = close above open) points the same way as the close-to-close move of the 12 candles before it. Trade AGAINST its colour
// at the next open; stop 0.5 x that ATR from the entry; closed at the close of the 6th candle (exitOf), or at the stop.
function judgeB(k, ind, i) {
  if (i < 30 || i + 1 >= k.length) return null;
  const [t, o, h, l, c] = k[i], A = ind.atr[i - 1];
  if (!(A > 0)) return null;
  if (k[i + 1][0] !== t + M5) return null;
  const close = new Date(t + M5), mins = close.getUTCHours() * 60 + close.getUTCMinutes(), wd = close.getUTCDay();
  if (mins >= 20 * 60 + 30 && mins < 23 * 60 + 30) return null;
  if (wd === 6 || (wd === 5 && mins >= 19 * 60 + 30)) return null;
  const body = Math.abs(c - o), R = h - l;
  if (!(body > 0) || R > RULE_B.maxRange * A) return null;
  if (h - Math.max(o, c) > RULE_B.maxWick * body || Math.min(o, c) - l > RULE_B.maxWick * body) return null;
  const col = c > o ? 1 : -1, mv = k[i - 1][4] - k[i - 1 - RULE_B.look][4];
  if (Math.sign(mv) !== col) return null;
  const side = -col, en = k[i + 1][1], sl = en - side * RULE_B.stopAtr * A;
  const why = `colour fade: a tiny ${col > 0 ? 'green' : 'red'} candle (range ${(R / A).toFixed(2)} ATR, wicks under half its body) after ${col > 0 ? 'a rise' : 'a fall'}; trading against it, out after 6 candles`;
  return { side: side > 0 ? 'BUY' : 'SELL', i, entryAt: k[i + 1][0], en, sl, tp: null, atr: A, exit: 'colour', rule: 'colour', why };
}

// The daily target (user, 10 Dec: "make it take 20 a day"): a setup the rule did NOT take, scored by how close it came, for
// the extra trades (api/_lib/quota.js). Same hours, same entry (next open), same stop (0.05 ATR beyond the candle) and exit
// (the day's average when it is on the profit side, otherwise 1 ATR). The side fades the stretch: below the 200-candle
// average a buy, above it a sell. Points: short candle (range <= 0.55 ATR) 2, or <= 0.8 ATR 1; small body 1; at the
// 12-candle extreme 2; 2 of the 3 candles before ran into it 1; the day's average on the profit side 1. Needs 3 or more.
function near(k, ind, i) {
  if (i < Math.max(30, RULE.look) || i + 1 >= k.length) return null;
  const [t, o, h, l, c] = k[i], A = ind.atr[i], E = ind.ema[i];
  if (!(A > 0) || E == null) return null;
  if (k[i + 1][0] !== t + M5) return null;
  const close = new Date(t + M5), mins = close.getUTCHours() * 60 + close.getUTCMinutes(), wd = close.getUTCDay();
  if (mins >= 20 * 60 + 30 && mins < 23 * 60 + 30) return null;
  if (wd === 6 || (wd === 5 && mins >= 19 * 60 + 30)) return null;
  const R = h - l, B = Math.abs(c - o);
  if (!(R > 0) || R > 1.5 * A) return null;                         // a long candle is not this kind of setup at all
  const side = c <= E ? 1 : -1;
  let lowK = Infinity, highK = -Infinity, run = 0;
  for (let j = i - RULE.look + 1; j <= i; j++) { lowK = Math.min(lowK, k[j][3]); highK = Math.max(highK, k[j][2]); }
  for (let j = i - 3; j < i; j++) if (side * (k[j][4] - k[j][1]) < 0) run++;
  const en = k[i + 1][1], sl = side > 0 ? l - RULE.buf * A : h + RULE.buf * A;
  if (!(side * (en - sl) > 0)) return null;
  const davOk = side * (ind.dav[i] - en) > 0;
  let score = (R <= RULE.maxRange * A ? 2 : R <= 0.8 * A ? 1 : 0) + (B <= RULE.maxBody * R ? 1 : 0)
    + ((side > 0 ? l <= lowK : h >= highK) ? 2 : 0) + (run >= 2 ? 1 : 0) + (davOk ? 1 : 0);
  if (score < 3) return null;
  const tp = davOk ? ind.dav[i] : en + side * RULE.target * A;
  const why = `extra trade (near miss, ${score} of 7 points): ${R <= RULE.maxRange * A ? 'short' : 'mid-size'} candle (range ${(R / A).toFixed(2)} ATR) ${side > 0 ? 'below' : 'above'} the 200-candle average${(side > 0 ? l <= lowK : h >= highK) ? `, at the ${side > 0 ? 'lowest low' : 'highest high'} of 12 candles` : ''}; target: ${davOk ? "back to the day's average price" : '1 ATR'}`;
  return { side: side > 0 ? 'BUY' : 'SELL', i, entryAt: k[i + 1][0], en, sl, tp, atr: A, exit: davOk ? 'dav' : 'atr', score, why };
}

// Where a trade ends on the candles after it opened: { price, reason, at } or null (still open). k from the entry candle on.
// p.exit 'dav' (since 10 Dec evening): the target is the day's average as known when each candle opens (the one before it).
function exitOf(p, k) {
  const side = p.direction === 'BUY' ? 1 : -1, from = Date.parse(p.opened_at), dav = p.exit === 'dav' ? dayAverage(k) : null;
  const hold = p.exit === 'colour' ? RULE_B.hold : RULE.hold;
  let held = 0;
  for (let q = 0; q < k.length; q++) {
    const [t, o, h, l, c] = k[q];
    if (t < from) continue;
    if (held > 0 && (side > 0 ? o <= p.sl : o >= p.sl)) return { price: o, reason: 'stop-loss', at: t + M5 };
    if (side > 0 ? l <= p.sl : h >= p.sl) return { price: p.sl, reason: 'stop-loss', at: t + M5 };
    const tp = dav ? (q > 0 ? dav[q - 1] : null) : p.tp, en = p.entry != null ? p.entry : p.en;
    if (tp != null && (!dav || side * (tp - en) > 0) && (side > 0 ? h >= tp : l <= tp)) return { price: tp, reason: 'target', at: t + M5 };
    held++;
    if (held >= hold) return { price: c, reason: 'time-limit', at: t + M5 };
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

module.exports = { RULE, RULE_B, START, STUDY, MARKETS, SETTLE_MS, CATCHUP_MS, M5, indicators, dayAverage, judge, judgeB, near, exitOf, load };
