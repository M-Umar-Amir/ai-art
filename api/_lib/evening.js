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
module.exports = { EVE_UTC, REASON, dayDue, greens, HOUR };
