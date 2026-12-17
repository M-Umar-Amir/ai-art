// ForexFactory news rules for the bots (user 17 Dec 2026: "use forex factory for fundamentals (for all bots) because it impacts
// markets", then "for all add"). The calendar is ForexFactory's free weekly feed, high impact only (assistant.calendar, cached).
// Each family got the rule that tested best with the 10 pm close on top (ml-lab scripts/ff_eve_lab.js on 36 months of
// ForexFactory high-impact events, data/ff/):
//   CLOSE     trades in profit close shortly before a high-impact release for the market's currency (Dollar V1 +125 -> +171R
//             picking, +44 -> +61R unseen; Chart reader 5 slightly worse unseen, the user chose it anyway)
//   NO_ENTRY  no new trade from 1 hour before to 1 hour after one (A+ V1 +44 -> +58R, V2 -15 -> +7R, V3 +8 -> +23R picking;
//             unseen unchanged)
// EWP keeps its own course rule (no entry within an hour of big news, ewp.js).
const HOUR = 3600000;
const CLOSE = ['ta', 'usd', 'c5v2', 'c5v3', 'usd2', 'usd4', 'w500'];
const NO_ENTRY = ['ta41', 'apv2', 'apv3'];
const AHEAD = 30 * 60000;   // "shortly before": the checks run every few minutes; the lab used the last hourly close before
const REASON = 'closed in profit before big news';
const CUR = { DAX: ['EUR'], SX5E: ['EUR'], CAC: ['EUR'], UKX: ['GBP'], SMI: ['CHF'], NI225: ['JPY', 'USD'], ASX: ['AUD'], HSI: ['CNY'] };
function cursOf(mk, ALL) { const m = ALL[mk]; return !m ? ['USD'] : m.group === 'fx' ? [m.symbol.slice(0, 3), m.symbol.slice(3, 6)] : CUR[mk] || ['USD']; }
const label = (e) => `${e.cur} ${e.title}`;
// a high-impact release for the market within an hour either side: the reason not to open, or null
function blockWhy(mk, events, nowMs, ALL) {
  const c = cursOf(mk, ALL), e = (events || []).find((x) => c.includes(x.cur) && Math.abs(x.t - nowMs) <= HOUR);
  return e ? `big news within an hour (${label(e)} at ${new Date(e.t).toISOString().slice(11, 16)} UTC): no new trade (ForexFactory rule)` : null;
}
// the next high-impact release for the market within AHEAD, or null
function soon(mk, events, nowMs, ALL) {
  const c = cursOf(mk, ALL);
  return (events || []).filter((x) => c.includes(x.cur) && x.t > nowMs && x.t - nowMs <= AHEAD).sort((a, b) => a.t - b.t)[0] || null;
}
module.exports = { CLOSE, NO_ENTRY, AHEAD, REASON, HOUR, cursOf, blockWhy, soon, label };
