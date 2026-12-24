// The daily target (user, 10 Dec 2026: "make it take 20 a day ... make a check that before day close their trades = 20").
// Every experiment bot aims for 20 trades per trading day (Monday-Friday, UTC). Its own rule still comes first. When a
// bot is behind schedule, it also takes the best setups its rule skipped (closest to its rule first), as EXTRA trades:
// tagged `extra: true`, sized at 0.25% risk (the bot's own trades keep their size), shown apart on the page so their
// own score can be judged. The last run before the day closes (20:30 UTC) takes as many as it still needs, as far as
// there are setups it can afford.
//
// Schedule: by a given minute of the day the bot should have 20 x (minutes since 00:00 + one hour) / (20:30 in minutes)
// trades (the hour of lead keeps it from falling behind before setups thin out late in the day), capped at 20.
const DAILY = 20;
const CLOSE_MIN = 20 * 60 + 30;          // the check: trades counted up to 20:30 UTC (the scalper's rollover pause starts)
const LEAD_MIN = 60;
const FINAL_MIN = 30;                    // runs in the last 30 minutes before the close are the final check
const EXTRA_RISK = { riskPct: 0.25, minPct: 0.1, maxPct: 0.5 };   // 0.25%, any lot step between 0.1% and 0.5% of the balance
// 23 Dec (user: fix the bots from what Insights shows): an extra is skipped when XM's spread is over 5% of its stop (was 25%).
// 2-year lab, 9,351 extras picked like live: spread over 10% of the stop lost in every period (-0.14R, -0.15R, -0.25R).
const EXTRA_MAX_SPREAD = 0.05;
const DAY = 86400000;

const dayOf = (ms) => Math.floor(ms / DAY);
const minuteOf = (ms) => Math.floor((ms % DAY) / 60000);
const weekday = (ms) => { const d = new Date(ms).getUTCDay(); return d >= 1 && d <= 5; };

// How many trades the bot should have by nowMs; null outside trading days / after the close.
function due(nowMs) {
  if (!weekday(nowMs)) return null;
  const m = minuteOf(nowMs);
  if (m >= CLOSE_MIN) return null;
  return Math.min(DAILY, Math.floor(DAILY * Math.min(1, (m + LEAD_MIN) / CLOSE_MIN)));
}
const isFinal = (nowMs) => weekday(nowMs) && minuteOf(nowMs) >= CLOSE_MIN - FINAL_MIN && minuteOf(nowMs) < CLOSE_MIN;

// How many extra trades to take now, given the day's count so far (own + extra).
function need(count, nowMs) {
  const d = due(nowMs);
  if (d == null) return 0;
  return Math.max(0, (isFinal(nowMs) ? DAILY : d) - count);
}

// The day's record for one bot: { day, own, extra }; reset on a new UTC day.
function fresh(rec, nowMs) {
  const d = dayOf(nowMs);
  return rec && rec.day === d ? { own: 0, extra: 0, ...rec } : { day: d, own: 0, extra: 0 };
}

// Best candidates first: higher score, then the earlier candle, then the market name (stable order).
function rank(cands) {
  return [...cands].sort((a, b) => b.score - a.score || a.t - b.t || String(a.mk).localeCompare(String(b.mk)));
}

// null = fine, else why the extra is skipped
const spreadWhy = (spread, sd) => (!(sd > 0) || spread > EXTRA_MAX_SPREAD * sd + 1e-9
  ? `XM's spread would be ${sd > 0 ? Math.round(spread / sd * 1000) / 10 : 100}% of the stop distance (extra trades: ${EXTRA_MAX_SPREAD * 100}% at most)` : null);

// 24 Dec: the near-miss test account (sbn) holds one trade per market. Its H1 and H4 setups could both open in the same run
// (ETH 23 Dec, oil 21 Dec): the same trade twice, double risk and counted twice in the test.
// With a side (A+ V2's extras, 24 Dec): one trade per market and direction, its own trades counted too.
const heldWhy = (positions, mk, side) => (positions.some((p) => p.x && p.x.mk === mk && (!side || p.direction === side)) ? `a ${side ? `${side.toLowerCase()} ` : ''}trade on this market is already open` : null);
// 24 Dec (user): A+ V2's extras are one trade per market and direction (up to ten before), at the usual 0.25%.
// 2-year lab with its own exit (insfix/stack_be2.py): light costs +270R / worst fall 147R stacked, +176R / 61R with one; with slippage
// on losses both lose, so the 0.5% tried for a few hours on 24 Dec was taken back.

module.exports = { heldWhy, EXTRA_MAX_SPREAD, spreadWhy, DAILY, CLOSE_MIN, LEAD_MIN, FINAL_MIN, EXTRA_RISK, dayOf, minuteOf, weekday, due, isFinal, need, fresh, rank };
