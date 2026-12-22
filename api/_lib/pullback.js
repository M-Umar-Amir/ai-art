// The large-candle pullback, Fibonacci version (user 17 Dec 2026: "deploy this bot ... replace $500 with this superbot"; ml-lab
// scripts/bigcandle_exits.js MULT=1.618 FIBE=0.618, superbot_pb.js, fib_tier_stats.js; PDF trading-automation/docs/
// Pullback-Bot-Fibonacci-2026-12-17.pdf). Part of the Superbot (versions.js, V.sb).
//   candle  a closed hourly candle whose range is at least 3x (1.618x until 21 Dec) the average true range of the 14 hours before it, body at
//           least 70% of the range, closing in its top 20% (buy) or bottom 20% (sell)
//   filters the daily trend agrees (yesterday's close vs the average of the 20 daily closes before today, UTC days), no
//           high-impact ForexFactory release for the market's currency from 1 hour before the candle to 1 hour after it closed,
//           XM's spread at most 25% of that average range (hispread.js)
//   entry   a limit order at the 50% retracement (61.8% until 21 Dec) of the candle (from its high for a buy, its low for a sell), valid for the
//           12 hourly candles after it; fills as XM fills a limit (fillOf below)
//   stop    the candle's open -/+ 0.1 x the average range; the stop must be more than 0.2 x the average range away
//   exit    Chart reader 5's: Wilder's volatility exit on the 1-hour chart + the step lock from +2R (exit 'vols'), 48 hours;
//           no 10 pm close (it cut this bot's long runs in the lab)
//   risk    0.375% (22 Dec; 0.5% on 21 Dec; was by size: 3x+ 1%, 2.5x-3x 0.25%, 1.618x-2.5x 0.1%)
// Lab (2 years, 41 markets, XM spreads): PF 1.38 earlier / 1.42 unseen on its own; in the superbot profit per dip 1.51 vs 1.10.
// 21 DEC AUDIT (user: Algovibes "100 YouTube strategies" video -> "do all 3, make sure it uses xm costs"; ml-lab out/audit/):
// the lab filled too kindly - a buy limit on a bid touch, and a stop touched in the fill bar only counted on a close past it.
// With XM's real fills (a buy limit fills when the ASK = bid + XM spread reaches it, a sell limit on the bid; in the fill bar a
// touch of the stop is a stop-out, a sell's stop on the ask) the 1.618x-2.5x and 2.5x-3x candles lost (PF 0.78 / 0.84); 3x+
// held (PF 1.31 earlier / 1.11 unseen). So: 3x+ candles only, 0.5% risk; superbot profit per dip 1.10 vs 1.04 without P.
const HOUR = 3600000, DAY = 86400000;
const MULT = 3, FIB = 0.5,  // 21 Dec (user: "pullback level 31.4-50%"; lab out/audit/pbfib: 50% unseen PF 1.30 vs 61.8% 1.11, wallet fall -18% vs -22%; was 0.618)
      BODY = 0.7, CLOSE_IN = 0.2, ATR_N = 14, WAIT = 12, HOLD_H = 48;
const TIERS = [[3, 0.375]];   // 0.375% since 22 Dec (50:15:15:20 split); 21 Dec audit: only 3x+ candles, 0.5% (the 1.618x / 2.5x tiers lost with real XM fills)
const tierOf = (big) => (TIERS.find(([mn]) => big >= mn) || [0, 0])[1];

// hourly bars [t, o, h, l, c] (a bar with no range is dropped, as in the lab)
const clean = (hourly) => (hourly || []).filter((b) => b[2] > b[3]);
// the average true range of the ATR_N bars before index i
function atrBefore(k, i) {
  if (i < ATR_N + 1) return null;
  let s = 0;
  for (let j = i - ATR_N; j < i; j++) s += Math.max(k[j][2], k[j - 1][4]) - Math.min(k[j][3], k[j - 1][4]);
  return s / ATR_N;
}
// +1 / -1: yesterday's close above / below the average of the 20 daily closes before today (UTC days); 0 without enough days
function trendAt(k, t) {
  const close = new Map();
  for (const b of k) if (b[0] < Math.floor(t / DAY) * DAY) close.set(Math.floor(b[0] / DAY), b[4]);
  const days = [...close.keys()].sort((a, b) => a - b);
  if (days.length < 20) return 0;
  const last20 = days.slice(-20), avg = last20.reduce((a, d) => a + close.get(d), 0) / 20, prev = close.get(days[days.length - 1]);
  return prev > avg ? 1 : -1;
}
// The candle at index i of the cleaned hourly bars: { setup } or { why } (why = the reason it is not a trade; null when the
// candle is simply not large). events: [{ t, cur, title }] high impact; curs: the market's currencies; spread: XM's in price.
function judge(k, i, { events = [], curs = ['USD'], spread = 0 } = {}) {
  const b = k[i]; if (!b) return { why: null };
  const [t, o, h, l, c] = b, rng = h - l, atr = atrBefore(k, i);
  if (!(atr > 0)) return { why: null };
  const big = rng / atr;
  if (big < MULT) return { why: null };
  const up = c > o, body = Math.abs(c - o) / rng, pos = (c - l) / rng, side = up ? 1 : -1;
  const word = `a ${big.toFixed(2)}x candle`;
  if (!(body >= BODY && (up ? pos >= 1 - CLOSE_IN : pos <= CLOSE_IN))) return { why: `${word}, but not a strong one (body ${Math.round(body * 100)}% of it, closed ${Math.round(pos * 100)}% up its range)` };
  const tr = trendAt(k, t);
  if (tr !== side) return { why: `${word} ${up ? 'up' : 'down'}, but the daily trend ${tr === 0 ? 'is unknown' : `points ${tr > 0 ? 'up' : 'down'}`}` };
  const ev = events.find((e) => curs.includes(e.cur) && e.t >= t - HOUR && e.t <= t + 2 * HOUR);
  if (ev) return { why: `${word}, but big news near it (${ev.cur} ${ev.title || ''}): ForexFactory rule` };
  if (spread > 0.25 * atr) return { why: `${word}, but XM's spread is ${Math.round(spread / atr * 100)}% of a normal candle (25% at most)` };
  const limit = side > 0 ? h - FIB * rng : l + FIB * rng, stop = o - side * 0.1 * atr;
  return { setup: { side: up ? 'BUY' : 'SELL', s: side, t, o, h, l, c, atr, big: Number(big.toFixed(3)), risk: tierOf(big), limit, stop, until: t + (WAIT + 1) * HOUR,
    why: `${word} ${up ? 'up' : 'down'} (body ${Math.round(body * 100)}%) with the daily trend: a limit order at its 50% retracement` } };
}
// A waiting order against the bars after its candle: { fill: { t, price, stopped } } (the bar it filled in; price = the bid-chart
// price the desk sizes from, so a buy's recorded entry = price + spread = XM's ask; stopped = that bar reached the stop after
// the fill), { expired: true }, or null (still waiting). Only closed bars count. spread = XM's spread in price (21 Dec audit):
//   buy   fills when the bar's low + spread (the ask) reaches the limit, at the limit (or the ask at a gap open below it);
//         stopped when the low (bid) reaches the stop in that bar (the limit sits above the stop, so the low came after the fill)
//   sell  fills when the bar's high (bid) reaches the limit, at the limit (or a gap open above it); stopped when the high +
//         spread (the ask) reaches the stop in that bar
function fillOf(pend, k, nowMs, spread = 0) {
  const sp = spread > 0 ? spread : 0;
  for (const b of k) {
    if (b[0] <= pend.t) continue;
    if (b[0] >= pend.until || b[0] + HOUR > nowMs) break;
    const [t, o, h, l] = b;
    if (pend.s > 0 ? l + sp <= pend.limit : h >= pend.limit) {
      const price = pend.s > 0 ? Math.min(pend.limit, o + sp) - sp : Math.max(pend.limit, o);
      return { fill: { t, price, stopped: pend.s > 0 ? l <= pend.stop : h + sp >= pend.stop } };
    }
  }
  const lastClosed = Math.floor(nowMs / HOUR) * HOUR - HOUR;
  return lastClosed + HOUR >= pend.until ? { expired: true } : null;
}
module.exports = { HOUR, MULT, FIB, TIERS, WAIT, HOLD_H, tierOf, clean, atrBefore, trendAt, judge, fillOf };
