// Evening close (user 17 Dec 2026: "close trades around 7-10 pm local time because they are green there", then after the
// 10pm / 11pm / 12am comparison: "all bots"). Once a day, at the first check from 17:00 UTC (10 pm in Pakistan), every bot closes
// its open trades that are IN PROFIT at that moment; losing trades keep their stops. One Redis key per engine says the day is done.
// Lab (scratchpad evening2y_green.js on ml-lab out/trades_2y_px.json, R): since Jun 2026 better on every chart reader at 10 pm
// (CR5 V1 46 -> 55, A+ V2 34 -> 59, A+ V3 39 -> 63) and on the Dollar bots over 2 years (Dollar V2 6 -> 50); over the full
// 2 years it cost the chart readers (CR5 V1 185 -> 78): the user chose it for all bots knowing that.
const HOUR = 3600000, DAY = 86400000;
const EVE_UTC = 17;
const REASON = 'evening close (10 pm PKT, in profit)';
// the UTC day number once it is 17:00 UTC or later, else null
function dayDue(nowMs) { return new Date(nowMs).getUTCHours() >= EVE_UTC ? Math.floor(nowMs / DAY) : null; }
// the open trades in profit: floatOf(p) -> open profit in dollars or null (no price: left alone)
function greens(positions, floatOf) {
  return positions.filter((p) => { const f = floatOf(p); return f != null && f > 0; });
}
// 17 Dec (user "yes to all", ml-lab rules_check2.js, 2 years): the chart readers lose half their winners' size to the close, so for
// Chart reader 5 V1, A+ V1 and A+ V2 a trade at +1R or more closes; one in profit but under +1R gets its stop moved to break-even
// and rides on (CR5 V1 picking +46R -> +85R, unseen +68R -> +72R; A+ V1 +82/+74 -> +109/+78; A+ V2 +49/+67 -> +80/+69; dips same
// or smaller). Dollar bots, $500 wallet and EWP keep the plain close (it helps the Dollar bot).
const SOFT = ['ta', 'ta41', 'apv2'];
const BE_REASON = 'stop moved to break-even at 10 pm PKT (in profit, under +1R)';
// 'close' | 'be' for a trade in profit: profit and risk in dollars
function softPlan(profit, risk) { return risk > 0 && profit >= risk ? 'close' : 'be'; }
// the break-even level after the spread: a buy filled at the ask, a sell closes at the ask
function beLevel(p) { return p.direction === 'BUY' ? p.entry : p.entry - (p.spread || 0); }
module.exports = { EVE_UTC, REASON, dayDue, greens, HOUR, SOFT, BE_REASON, softPlan, beLevel };
