// The chart reader's OWN trades (7 Dec 2026, user: "update the chart reader to the textbook Elliott rule").
// No Tradepedia input. At every closed 1-hour and 4-hour candle of gold, silver, the Nasdaq 100, crude oil
// (WTI) and Bitcoin (Yahoo prices), it applies the textbook Elliott rule that was fixed BEFORE it was tested
// (ml-lab/scripts/chartread_own.js), with the live chartread.js readings:
//   - side: the trend's direction (mild or strong, chartread.trendOf); no clear trend, no trade;
//   - entry: only on a likely wave 2 or wave 4 pullback (chartread.waveOf says good);
//   - the last candle must not be against it (chartread.candleOf);
//   - stop: where the wave count would be proven wrong, a tenth of an average candle beyond it (the start
//     of wave 1 for a wave-2 entry, the top of wave 1 for a wave-4 entry);
//   - target: the Elliott projection (wave 3 = 1.618 x wave 1 from the wave-2 low; wave 5 = wave 1's
//     length from the wave-4 low);
//   - one trade at a time per market and chart; it closes at its stop or target (both inside one bar =
//     stop) or, failing both, at the price 48 candles after it opened.
// Tested on 3 Jun - 6 Dec 2026, six months the rule never saw: +$0.43 per $10 at risk after XM's spread over
// 486 trades. Following the trend alone, without the waves: -$0.14.
// UPGRADE, 8 Dec 2026 (user chose it after the M15 scalping test: "upgrade chart reader"). Picked on 17 Jul 2024 -
// 31 May 2026 and checked on 3 Jun - 7 Dec 2026 (ml-lab/scripts/chartread_upgrade.js), two things are added to
// the textbook setup above, and the exit changes:
//   - big picture: the daily and the 4-hour trends must both go the trade's way (the 1-hour chart may be in its
//     pullback: that pullback is the entry). Requiring the 1-hour trend as well did worse on both periods.
//   - RSI divergence at the end of the pullback (chartread.divergenceOf) or the pullback in the Fibonacci golden
//     zone (chartread.fibZoneOf): at least one of the two;
//   - no fixed target: once the trade is up by its stop distance, the stop follows 1.5 average candles of the
//     chart behind the best price (moved at each hourly close); 48 candles at most, as before.
// Per $10 at risk after XM's spread: picked-on period +$0.64 over 592 trades (textbook rule -$0.40 over 1,529);
// six unseen months +$4.04 +-1.43 over 183 trades (textbook +$0.40 +-0.70 over 479). Trades opened before the
// upgrade keep their Elliott target and fixed stop.
// VERSION 2, 8 Dec 2026 (user: "2 versions, first version is to keep current 5, second version includes all"): the
// same rule on all 41 instruments of api/_lib/universe41.js (ALL below; the experiment's bot "ta41"). Markets whose
// hourly bars start at half past the hour (US stocks, Hang Seng) are read on that offset (offsetOf): their 1-hour and
// 4-hour candles close at :30, as in the test (chartread_upgrade45.js). The five of version 1 have offset 0, so
// nothing changes for them.
// FIX, 8 Dec 2026 evening (user: "the chart reader 41 is doing below expectation, the closed trade is in loss, and
// chart reader 5 also below expectation please fix"). The two losing trades of the upgraded rule (silver sell 01:25,
// FTSE buy 12:24) had both opened after the price moved toward the stop while the bot waited for Yahoo, so XM's
// spread took 16% and 21% of a stop only half an average candle wide. Two limits, both chosen on the picking
// period alone (ml-lab/scripts/chartread_fix.js, chartread_fix_v1.js):
//   - both versions: no trade when XM's spread would be more than 10% of the stop distance, measured from the live
//     price it enters at (spreadCheck). In the test every share above 10% lost, on the picking period and the six
//     unseen months alike. Version 1: picked +$0.64 -> +$1.71 per $10 at risk, unseen +$4.04 -> +$3.76 (the same
//     within its +-1.3). Version 2: see below.
//   - version 2 does not trade currencies (SKIP41): they lost on the picking period (-$1.14 over 1,442 trades) and
//     the unseen months (-$1.27), with or without the spread limit. It still reads them, so its log shows what it
//     passed on. Version 2 with both: picked -$0.11 -> +$0.55, unseen +$0.47 -> +$1.68, and on the last 11 weeks
//     replayed on 5-minute prices entering 25 minutes after the close, as live does: -$0.33 -> +$1.68.
// THE BOOKS, 9 Dec 2026 (user: "read latest kg trading youtube videos, and update the chart reader both ones", with
// J. Welles Wilder's New Concepts in Technical Trading Systems and Frost & Prechter's Elliott Wave Principle). Every tool
// from the books and KG's videos was tested on top of the rule above (ml-lab/scripts/chartread_books.js, out/books.log),
// picked on 17 Jul 2024 - 31 May 2026, checked on 3 Jun - 7 Dec 2026 and on the last 11 weeks replayed as live. Two held up:
//   - version 1: Wilder's Volatility System as the exit (VOL). After each closed candle of its chart, the exit level is the
//     best close since the entry minus 3 x the chart's 7-candle Wilder ATR (plus for a sell), only ever moved the trade's way;
//     a candle that CLOSES beyond it closes the trade at that close. The wave-count stop stays where it is meanwhile; 48
//     candles at most. Per $10 at risk: picked +$1.44 -> +$3.86 (358 trades), unseen +$3.79 -> +$4.21 (121), last 11 weeks
//     as live +$2.84 -> +$6.97. Wilder's own range C = 2.5-3.5 all did better on the picked period (+$3.16 to +$3.86).
//     On version 2's markets it did worse on the unseen months (+$2.08 -> +$1.14), so version 2 does not use it.
//   - version 2: KG's "always lock your profit" (BE). Once the trade is one stop distance in profit, the stop goes to
//     break-even after the spread (the trailing stop then takes over as before). Picked +$0.85 -> +$0.87, unseen +$2.08 ->
//     +$2.10, last 11 weeks +$1.33 -> +$1.58: a small gain in every period, and fewer winners turning into losses. It
//     made version 1's volatility exit worse, so version 1 does not use it.
// Did not hold up (not used): Wilder's ADX / ADXR >= 20 or 25 and the DMI direction as filters, his Parabolic SAR and
// Reaction Trend stops, ADX turning down as a take-profit, RSI failure swings (none happened inside a pullback);
// Elliott's wave-2 time (>= 0.382 of wave 1), wave 3 with the most momentum, wave 4 at the previous fourth of lesser
// degree; KG's take-profit at the 1:1 / Elliott target (+$0.60 vs +$1.44 picked), the confirmation entry above the high
// (+$0.79), no trades in a contracting triangle, and staying out around FOMC and US jobs reports (no difference).
// Prices are Yahoo's (futures for gold, silver, Nasdaq and oil; delayed about 10 minutes). Entry, stop,
// target and exit all use that one price feed, so the account is consistent; XM's own prices differ by a
// little basis.
const chartread = require('./chartread');
const universe = require('./universe41');

const MARKETS = {
  GOLD: { name: 'Gold', yahoo: 'GC=F', symbol: 'GOLD', spread: 0.35 },
  SILVER: { name: 'Silver', yahoo: 'SI=F', symbol: 'SILVER', spread: 0.035 },
  NASDAQ: { name: 'Nasdaq 100', yahoo: 'NQ=F', symbol: 'US100Cash', spread: 5.45 },
  OIL: { name: 'Crude oil (WTI)', yahoo: 'CL=F', symbol: 'OILCash', spread: 0.05 },
  BTC: { name: 'Bitcoin', yahoo: 'BTC-USD', symbol: 'BTCUSD', spread: 40 },
};
// spreads: the median XM quoted on each market (what the test paid)
// Version 2's 41 markets: the five above as they are, the rest with XM's spread as a share of the price (bp).
const ALL = Object.fromEntries(universe.LIST.map(([key, name, group, symbol, yahoo, bp]) =>
  [key, MARKETS[key] ? { ...MARKETS[key], group, bp } : { name, yahoo, symbol, group, bp }]));
// What version 2 reads and trades since 8 Dec night: the A+ grade of the ChatGPT list (20 markets; ALL stays whole for
// the trades it opened before). Version 1's five are all A+.
const V2 = Object.fromEntries(universe.APLUS.map((k) => [k, ALL[k]]));
const TFS = { H1: 60, H4: 240 };
const WIN = 120, HOLD = 48, BUF = 0.1, HOUR = 3600000;
// the upgrade (8 Dec): trailing stop and the big-picture charts
const TRAIL = { mult: 1.5, act: 1 };            // follow 1.5 average candles behind the best price, from +1 x the stop
// the books (9 Dec): version 1's exit and version 2's break-even
const VOL = { C: 3, n: 7 };                     // Wilder's Volatility System: best close -/+ 3 x ATR(7) of the chart, on closes
const BE = { act: 1 };                          // stop to break-even (after the spread) once +1 x the stop in profit
const BIG_MIN = 60;                             // the daily / 4-hour reading needs 60 closed candles (up to 120)
// the fix (8 Dec evening): XM's spread at most this share of the stop distance; groups version 2 does not trade
const MAX_SPREAD_OF_STOP = 0.10;
const SKIP41 = { fx: 'currencies' };
// When a candle is judged: from 15 minutes after its close, once Yahoo's futures prices (about 10 minutes
// late) have the whole candle, up to 45 minutes (runs come every 15-30 minutes, so each candle is seen once).
// User, 7 Dec 2026 evening: "apply the 15 minute wait to chart reader" (before that it judged at 0-30 minutes,
// so the last minutes of the candle could be missing; the 16:05 UTC Nasdaq sell read a 25% pullback that the
// finished candle puts at 16%). The test read complete candles.
const SETTLE_MS = 15 * 60000;    // too early: the candle may not be complete at Yahoo yet
const FRESH_MS = 45 * 60000;     // a candle that closed longer ago than this is too late to enter

// What the page shows: the test of the upgraded rule with the spread limit (8 Dec evening), per $10 at risk after
// XM's spread (chartread_fix_v1.js); `upgrade` = the same test before the limit (chartread_upgrade.js).
const BACKTEST = {
  at: '2026-12-08', from: '2026-06-03', to: '2026-12-07', per10: 3.76, se10: 1.29, trades: 164,
  train: { from: '2024-07-17', to: '2026-05-31', per10: 1.71, trades: 438 },
  maxSpreadOfStop: MAX_SPREAD_OF_STOP,
  upgrade: { per10: 4.04, se10: 1.43, trades: 183, train: 0.64, trainTrades: 592 },
  textbook: { per10: 0.40, se10: 0.70, trades: 479, train: -0.40, trainTrades: 1529 },
  markets: [
    { key: 'GOLD', name: 'Gold', per10: 2.41, trades: 33, train: 4.23, trainTrades: 107 },
    { key: 'SILVER', name: 'Silver', per10: 8.53, trades: 36, train: 2.73, trainTrades: 63 },
    { key: 'NASDAQ', name: 'Nasdaq 100', per10: 0.83, trades: 28, train: 1.20, trainTrades: 73 },
    { key: 'OIL', name: 'Crude oil (WTI)', per10: 3.06, trades: 27, train: -1.25, trainTrades: 73 },
    { key: 'BTC', name: 'Bitcoin', per10: 3.09, trades: 40, train: 1.05, trainTrades: 122 },
  ],
};

// What the page shows for the books test (9 Dec), per $10 at risk after XM's spread (chartread_books.js).
const BOOKS = {
  at: '2026-12-09', from: '2026-06-03', to: '2026-12-07', trainFrom: '2024-07-17', trainTo: '2026-05-31',
  v1: { name: "Wilder's Volatility System exit", before: { train: 1.44, trainN: 423, test: 3.79, testN: 149, live: 2.84, liveN: 50 },
    after: { train: 3.86, trainN: 358, test: 4.21, se: 1.98, testN: 121, live: 6.97, liveN: 42 } },
  v2: { name: "KG's break-even lock", before: { train: 0.85, trainN: 1067, test: 2.08, testN: 321, live: 1.33, liveN: 122 },
    after: { train: 0.87, trainN: 1072, test: 2.10, se: 0.85, testN: 324, live: 1.58, liveN: 124 } },
  rejected: [
    ['Wilder: ADXR at least 25 on the chart', 'v1 +$0.71 picked (was +$1.44); v2 +$0.17 (was +$0.85)'],
    ['Wilder: DMI direction agrees', 'v2 +$0.58 picked (was +$0.85)'],
    ['Wilder: Parabolic SAR exit', 'v2 +$1.50 on the unseen months (was +$2.08)'],
    ['Elliott: wave 2 lasts at least 0.382 of wave 1', 'v1 +$0.41 picked (was +$1.44)'],
    ["KG: take profit at the Elliott target", 'v1 +$0.60, v2 +$0.18 picked'],
    ['KG: enter only when the high is taken again', 'v1 +$0.79, v2 +$0.05 picked'],
    ['KG: no trade inside a triangle', 'v2 -$0.17 in the last 11 weeks (was +$1.33)'],
    ['KG: stay out around FOMC and jobs reports', 'no difference (4% of setups)'],
  ],
};

const round = (v, d) => Number(Number(v).toFixed(d));

// hourly [[t, o, h, l, c]] -> chart candles in UTC buckets (as the test built them); off: the minute (in ms) the
// market's hourly bars start at (0, or 30 minutes for US stocks and the Hang Seng)
function resample(k, tfMin, off = 0) {
  const ms = tfMin * 60000, out = [];
  let cur = null;
  for (const b of k) {
    const s = Math.floor((b[0] - off) / ms) * ms + off;
    if (!cur || cur[0] !== s) { if (cur) out.push(cur); cur = [s, b[1], b[2], b[3], b[4]]; }
    else { if (b[2] > cur[2]) cur[2] = b[2]; if (b[3] < cur[3]) cur[3] = b[3]; cur[4] = b[4]; }
  }
  if (cur) out.push(cur);
  return out;
}

// The newest closed candle of a chart: { t: its closing time, window: the last 120 candles } or { t, none }.
// hourly: closed hourly bars only. A chart candle counts only when the hourly bar that ends it exists (a
// session break leaves it out, as in the test).
// The minute most hourly bars start at (in ms): 0 for futures, currencies and crypto, 30 minutes for US stocks.
function offsetOf(hourly) {
  const n = {};
  for (const b of hourly || []) { const o = ((b[0] % HOUR) + HOUR) % HOUR; n[o] = (n[o] || 0) + 1; }
  const top = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 0.6 * hourly.length ? Number(top[0]) : 0;
}
function latestCandle(hourly, tfMin, nowMs, off = 0) {
  if (!hourly || !hourly.length) return null;
  const cs = resample(hourly, tfMin, off), ends = new Set(hourly.map((b) => b[0] + HOUR));
  let j = cs.length - 1;
  while (j >= 0 && cs[j][0] + tfMin * 60000 > nowMs) j--;
  if (j < 0) return null;
  const t = cs[j][0] + tfMin * 60000;
  if (!ends.has(t)) return null;
  if (j < WIN - 1) return { t, none: `only ${j + 1} closed candles (needs ${WIN})` };
  return { t, window: cs.slice(j - WIN + 1, j + 1) };
}

// The textbook rule on one chart window. Returns { none } or { take, side, why, info } and, when it takes,
// { stop, target, atr, close } in prices.
function judge(c) {
  const atr = chartread.atr(c);
  if (!(atr > 0)) return { none: 'the candles have no range' };
  const zz = chartread.zigzag(c, 1.5 * atr), tr = chartread.trendOf(c, zz.pivots), cd = chartread.candleOf(c);
  if (!tr.s) return { take: false, side: null, why: `no clear trend (${tr.why})`, info: { trend: tr.word, t: 0, candle: cd.word, k: 0, wave: '–', w: 0, score: 0 } };
  const side = Math.sign(tr.s), dir = side > 0 ? 'BUY' : 'SELL';
  const wv = chartread.waveOf(c, zz, side), k = cd.s * side;
  const info = { trend: tr.word, t: Math.abs(tr.s), candle: cd.word, k, wave: wv.word, w: wv.s, fib: wv.fib, score: Math.abs(tr.s) + k + wv.s };
  if (wv.s !== 1) return { take: false, side: dir, info, why: `no wave 2 or wave 4 pullback (${wv.word})` };
  if (k < 0) return { take: false, side: dir, info, why: `the last candle is against it (${cd.word})` };
  // the structure in the trade's direction (prices flipped for a sell, as in waveOf)
  const P = zz.pivots.map((p) => ({ v: p.p * side, top: (p.type === 'H') === (side > 0) }));
  const n = P.length - 1, close = c[c.length - 1][4], pv = close * side;
  const low = Math.min(zz.open ? zz.open.p * side : pv, pv);
  const wave4 = /wave 4/.test(wv.word) && n >= 3;
  const stopV = (wave4 ? P[n - 2].v : P[n - 1].v) - BUF * atr;
  const tgtV = wave4 ? low + (P[n - 2].v - P[n - 3].v) : low + 1.618 * (P[n].v - P[n - 1].v);
  const bad = geometry(pv, stopV, tgtV, atr);
  if (bad) return { take: false, side: dir, info, why: bad };
  // KG's three levels of the count (9 Dec, shown and used for alerts only, the trade is unchanged): the invalidation (the
  // pivot the stop sits just beyond), the confirmation (the top of the move taken again) and the Elliott target
  const invV = wave4 ? P[n - 2].v : P[n - 1].v, d = Math.max(0, -Math.floor(Math.log10(Math.abs(close) || 1)) + 5);
  const levels = { invalid: round(invV * side, d), confirm: round(P[n].v * side, d), target: round(tgtV * side, d) };
  return { take: true, side: dir, info, why: `${tr.word}, ${cd.word}, ${wv.word}`, stop: stopV * side, target: tgtV * side, atr, close, wave: wave4 ? 4 : 2, levels };
}
// the limits the test used: a stop 0.3-5 average candles away, a target 0.5-8 times the stop
function geometry(pv, stopV, tgtV, atr) {
  const sd = pv - stopV, td = tgtV - pv;
  if (!(sd >= 0.3 * atr)) return 'the stop would be too close';
  if (!(sd <= 5 * atr)) return 'the stop would be too far';
  if (!(td >= 0.5 * sd)) return 'the target is too close for the stop';
  if (!(td <= 8 * sd)) return 'the target is too far for the stop';
  return null;
}
// The same limits from the live price, which has moved on a little since the candle closed.
function recheck(j, price) {
  const side = j.side === 'BUY' ? 1 : -1;
  const bad = geometry(price * side, j.stop * side, j.target * side, j.atr);
  return bad ? `the price moved on since the candle closed: ${bad}` : null;
}
// The fix (8 Dec evening): XM's spread as a share of the stop distance from the live price it would enter at
// (the price, not the buy's fill: as the test measured it). Over 10%: no trade.
function spreadCheck(j, price, spread) {
  const side = j.side === 'BUY' ? 1 : -1, sd = side * (price - j.stop);
  if (!(spread > 0) || !(sd > 0)) return null;
  const share = spread / sd;
  return share > MAX_SPREAD_OF_STOP + 1e-9
    ? `XM's spread would be ${Math.round(share * 100)}% of the stop distance (the limit is ${Math.round(MAX_SPREAD_OF_STOP * 100)}%)`
    : require('./hispread').entryWhy(spread, j.atr);   // 17 Dec (user): and no more than 25% of a normal candle
}
// Version 2 only: a group of markets it reads but does not trade (the fix, 8 Dec evening).
function skip41(group) {
  return SKIP41[group] ? `it does not trade ${SKIP41[group]}: they lost in both test periods` : null;
}

// The upgrade's checks on a setup the textbook rule took (8 Dec). hourly: closed hourly bars; at: the candle's
// closing time. Daily candles start at 22:00 UTC (the futures day), 4-hour candles as the chart's.
function bucket(k, ms, off) {
  const out = [];
  let cur = null;
  for (const b of k) {
    const s0 = Math.floor((b[0] - off) / ms) * ms + off;
    if (!cur || cur[0] !== s0) { if (cur) out.push(cur); cur = [s0, b[1], b[2], b[3], b[4]]; }
    else { if (b[2] > cur[2]) cur[2] = b[2]; if (b[3] < cur[3]) cur[3] = b[3]; cur[4] = b[4]; }
  }
  if (cur) out.push(cur);
  return out;
}
function trendAt(hourly, ms, off, at) {
  const cs = bucket(hourly, ms, off).filter((c) => c[0] + ms <= at);     // closed candles only, as the test read them
  if (cs.length < BIG_MIN) return null;
  const w = cs.slice(-WIN), zz = chartread.zigzag(w, 1.5 * chartread.atr(w)), tr = chartread.trendOf(w, zz.pivots);
  return { s: tr.s, word: tr.word };
}
function topDown(j, c, hourly, at, off = 0) {
  const side = j.side === 'BUY' ? 1 : -1;
  const d1 = trendAt(hourly, 24 * HOUR, 22 * HOUR + off, at), h4 = trendAt(hourly, 4 * HOUR, off, at);
  const zz = chartread.zigzag(c, 1.5 * j.atr);
  const dv = chartread.divergenceOf(c, zz, side, j.atr), fz = chartread.fibZoneOf(j.wave, j.info.fib);
  const info = { ...j.info, d1: d1 ? d1.word : 'not enough daily candles', d1s: d1 ? d1.s : null, h4: h4 ? h4.word : 'not enough 4-hour candles', h4s: h4 ? h4.s : null,
    rsi: dv.word, rsiDiv: dv.kind, fibz: fz.word, fibOk: !!fz.s };
  const agree = (r) => r && r.s * side >= 1;
  let why = null;
  if (!agree(d1) || !agree(h4)) why = `the big picture does not agree: daily chart ${info.d1}, 4-hour chart ${info.h4}`;
  else if (!dv.s && !fz.s) why = `no RSI divergence and the pullback is outside the Fibonacci golden zone (${fz.word.replace(/^a /, '')})`;
  if (why) return { ...j, take: false, why, info };
  return { ...j, info, why: `daily and 4-hour ${side > 0 ? 'up' : 'down'}trends, ${j.why}, ${dv.s ? dv.kind + ' RSI divergence' : 'Fibonacci golden zone'}` };
}

// The daily target (user, 10 Dec: "chart readers also take 20 a day"): a candle the rule did NOT take, scored by how close it
// came, for the extra trades (api/_lib/quota.js). jd: judge() (and topDown() when judge took it); c: the chart window;
// price: the live price it would enter at. Returns { side, stop, atr, score, why } or null.
//   - a setup the whole rule took but a later check skipped (price moved, spread, an open trade, currencies): 20
//   - the textbook setup with the big picture or the RSI/Fibonacci check failing: 12 + the checks it passed (0-3)
//   - a trend with no clean wave 2/4 setup: 4 + the reading's score
//   - no trend on this chart: the 4-hour trend's side (else the daily's): 1 + its strength
// The stop is the setup's own when it has one (and is still beyond the price), otherwise 1.5 average candles away.
function near(jd, c, hourly, at, off, price) {
  if (!jd || jd.none || !c || !(price > 0)) return null;
  const atr = jd.atr || chartread.atr(c);
  if (!(atr > 0)) return null;
  let side = jd.side, score, why;
  if (jd.take) { score = 20; why = 'the rule\'s own setup, skipped by a later check'; }
  else if (jd.stop != null && jd.info && jd.info.d1s !== undefined) {
    const s = side === 'BUY' ? 1 : -1, ok = (v) => v != null && v * s >= 1;
    score = 12 + (ok(jd.info.d1s) ? 1 : 0) + (ok(jd.info.h4s) ? 1 : 0) + (jd.info.rsiDiv || jd.info.fibOk ? 1 : 0);
    why = `the textbook setup without the full check (${jd.why})`;
  } else if (side) { score = 4 + Math.max(0, (jd.info && jd.info.score) || 0); why = `${(jd.info && jd.info.trend) || 'trend'}, no clean setup (${jd.why})`; }
  else {
    const h4 = trendAt(hourly, 4 * HOUR, off, at), d1 = h4 && h4.s ? null : trendAt(hourly, 24 * HOUR, 22 * HOUR + off, at);
    const t = h4 && h4.s ? { ...h4, chart: '4-hour' } : d1 && d1.s ? { ...d1, chart: 'daily' } : null;
    if (!t) return null;
    side = t.s > 0 ? 'BUY' : 'SELL'; score = 1 + Math.abs(t.s); why = `no trend on this chart; the ${t.chart} chart: ${t.word}`;
  }
  const s = side === 'BUY' ? 1 : -1;
  const stop = jd.stop != null && s * (price - jd.stop) >= 0.3 * atr && s * (price - jd.stop) <= 5 * atr ? jd.stop : price - s * 1.5 * atr;
  return { side, stop, atr, score, why: `extra trade (near miss, score ${score}): ${why}` };
}

// Yahoo prices: closed hourly bars (six months: the daily chart needs 120 days) for every market; five-minute bars (five days) for the
// markets with an open trade, to see exactly when a stop or target was reached. markets: MARKETS (version 1) or ALL
// (version 2: 41 markets, read 8 at a time so Yahoo is not asked for everything at once). off: see offsetOf.
// 15 Dec (user: "use hourly prices not minute prices"): no 5-minute bars; stops, targets and trailing stops are checked on
// closed hourly bars (the level is still the fill price; a stop hit inside an hour is booked when that hour closes).
// Tests may pass opts.fineBars = true to check the old 5-minute path.
let FINE = false;
const setFine = (v) => { FINE = !!v; };
async function load({ fetchChart, nowMs = Date.now(), fine = [], markets = MARKETS, limit = 8, xm = true } = {}) {
  const fc = fetchChart || require('./market').fetchChart;
  const keys = Object.keys(markets), out = {};
  let next = 0;
  const one = async (mk) => {
    try {
      const h = await fc(markets[mk].yahoo, '60m', '6mo');
      const hourly = h.candles.filter((b) => b.t + HOUR <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
      let five = [];
      if (FINE && fine.includes(mk)) {
        try { five = (await fc(markets[mk].yahoo, '5m', '5d')).candles.filter((b) => b.t + 300000 <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]); } catch (e) { five = []; }
      }
      const last = five.length ? five[five.length - 1][4] : hourly.length ? hourly[hourly.length - 1][4] : null;
      out[mk] = { hourly, five, price: Number.isFinite(h.price) ? h.price : last, off: offsetOf(hourly) };
    } catch (e) { out[mk] = null; }
  };
  await Promise.all(Array.from({ length: Math.min(limit, keys.length) }, async () => { while (next < keys.length) await one(keys[next++]); }));
  // XM's live prices (14 Dec, api/_lib/xmlive.js): the hourly bar that just closed, finished with XM's prices, may be judged
  // 2 minutes after the close instead of 15; the live price is XM's now (both on Yahoo's scale)
  if (xm) Object.defineProperty(out, '_xm', { value: await require('./xmlive').patch(out, nowMs), enumerable: false });
  return out;
}

// Exit of an open own trade: the first bar after it opened that reaches the stop (checked first) or the
// target, up to the 48th candle of its chart; at that candle's close if neither. A sell closes one spread
// above the level. px = load()[market].
// Upgraded trades (p.own.trail, from 8 Dec) have no target: from the stop they started with (trail.sl0), the stop
// moves at each hourly close to 1.5 average candles behind the best price so far, once the best price is one stop
// distance in profit. walk() also returns where the stop is now (sl), so the page can show it.
// Wilder's average true range (smoothed: (previous x (n - 1) + true range) / n), one value per candle (null at first).
function atrWilder(c, n) {
  const out = new Array(c.length).fill(null);
  let a = null, s = 0;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(c[i][2] - c[i][3], Math.abs(c[i][2] - c[i - 1][4]), Math.abs(c[i][3] - c[i - 1][4]));
    if (i <= n) { s += tr; if (i === n) a = s / n; else continue; } else a = (a * (n - 1) + tr) / n;
    out[i] = a;
  }
  return out;
}
// The books (9 Dec): version 1's trades (p.own.vol) exit on Wilder's Volatility System: at each closed candle of their chart
// (built from the hourly bars, counted only when the hourly bar that ends it exists), a close beyond the exit level closes
// the trade at that close; then the level moves to the best close since the entry -/+ C x ATR(n), only ever the trade's
// way. The wave-count stop (sl0) is still checked on every bar. walk() returns the level as vstop.
// Version 2's trades (p.own.trail.be) move the stop to break-even after the spread once one stop distance in profit.
function walk(p, px, nowMs) {
  if (!px || !p.own) return null;
  const openMs = Date.parse(p.opened_at), side = p.direction === 'BUY' ? 1 : -1, tr = p.own.trail || null, vol = p.own.vol || null;
  const after = px.hourly.filter((b) => b[0] >= openMs);
  const holdBars = HOLD * p.own.tf / 60;
  const deadline = after.length >= holdBars ? after[holdBars - 1][0] + HOUR : Infinity;
  const fineFrom = px.five.length ? px.five[0][0] : Infinity;
  const bars = [...after.filter((b) => b[0] + HOUR <= fineFrom).map((b) => [b[0], b[2], b[3], b[4], HOUR]),
    ...px.five.filter((b) => b[0] >= openMs).map((b) => [b[0], b[2], b[3], b[4], 300000])];
  const sp = p.spread || 0, close = (price, reason, at) => ({ exit: { price: side < 0 ? round(price + sp, 5) : price, reason, at: Math.min(at, nowMs) } });
  const sl0 = tr ? tr.sl0 : vol ? vol.sl0 : p.sl, sd = Math.abs(p.entry - sl0), off = p.own.off || 0;   // hourly closes at :30 for US stocks
  // break-even after the spread: a buy filled one spread above the price, a sell closes one spread above the level
  const beAt = side > 0 ? p.entry : round(p.entry - sp, 10);
  let stop = sl0, best = p.entry, lastBefore = null;
  // the volatility exit's chart: candles of the trade's chart from the hourly bars, with Wilder's ATR
  let V = null;
  if (vol) {
    const tfms = p.own.tf * 60000, cs = resample(px.hourly, p.own.tf, off), ends = new Set(px.hourly.map((b) => b[0] + HOUR));
    V = { tfms, cs, a: atrWilder(cs, vol.n), idx: new Map(cs.map((c, i) => [c[0] + tfms, i]).filter(([e]) => ends.has(e))), bestC: p.entry, vstop: null };
  }
  for (const [t, h, l, cl, len] of bars) {
    if (t + len > deadline) break;
    if (p.own.hs) stop = require('./hispread').floor(p.own.hs, t, stop, side);   // 17 Dec: high-spread protection
    if (side > 0 ? l <= stop : h >= stop) {
      const why = stop === sl0 ? 'stop-loss' : tr && tr.be && stop === beAt ? 'break-even' : 'trailing-stop';
      return close(stop, why, t + len);
    }
    if (!tr && !vol && (side > 0 ? h >= p.tp : l <= p.tp)) return close(p.tp, 'elliott-target', t + len);
    lastBefore = cl;
    // step lock (16 Dec, user: "giving back open profit is the real worry"; ml-lab versions_2y_gb.js): from +2R the stop sits 1R
    // behind the best whole R (at +2R it locks +1R, at +3R +2R, ...); only trades opened since then carry own.step
    if (p.own.step) {
      best = side > 0 ? Math.max(best, h) : Math.min(best, l);
      const upR = side * (best - p.entry) / sd;
      if (upR >= 2) { const lk = Number((p.entry + side * (Math.floor(upR) - 1) * sd).toPrecision(8)); stop = side > 0 ? Math.max(stop, lk) : Math.min(stop, lk); }
    }
    if (V) {
      const q = (t + len - off) % V.tfms === 0 ? V.idx.get(t + len) : undefined;
      if (q != null && V.a[q] != null) {
        const c = V.cs[q][4];
        V.bestC = side > 0 ? Math.max(V.bestC, c) : Math.min(V.bestC, c);
        if (V.vstop != null && side * (c - V.vstop) < 0) return close(c, 'volatility-stop', t + len);
        const v = Number((V.bestC - side * vol.C * V.a[q]).toPrecision(8));
        V.vstop = V.vstop == null ? v : side > 0 ? Math.max(V.vstop, v) : Math.min(V.vstop, v);
      }
      continue;
    }
    if (!tr) continue;
    best = side > 0 ? Math.max(best, h) : Math.min(best, l);
    const inProfit = side * (best - p.entry) >= tr.act * sd;
    if (tr.be && inProfit) stop = side > 0 ? Math.max(stop, beAt) : Math.min(stop, beAt);
    // the stop moves only at an hourly close (as tested on hourly bars)
    if ((t + len - off) % HOUR === 0 && inProfit) {
      const ts = Number((best - side * tr.mult * tr.atr).toPrecision(8));   // saved as it is used: the exit price = the stop shown
      stop = side > 0 ? Math.max(stop, ts) : Math.min(stop, ts);
    }
  }
  if (deadline <= nowMs) return close(lastBefore != null ? lastBefore : px.price, 'time-limit', deadline);
  return V ? { sl: stop, vstop: V.vstop } : { sl: stop };
}
function exitOf(p, px, nowMs) { const w = walk(p, px, nowMs); return w && w.exit ? w.exit : null; }

module.exports = { setFine, MARKETS, ALL, V2, TFS, WIN, HOLD, SETTLE_MS, FRESH_MS, BACKTEST, BACKTEST41: universe.BACKTEST41, BOOKS, TRAIL, VOL, BE, MAX_SPREAD_OF_STOP, SKIP41,
  atrWilder, resample, offsetOf, latestCandle, judge, topDown, near, trendAt, recheck, spreadCheck, skip41, load, walk, exitOf };
