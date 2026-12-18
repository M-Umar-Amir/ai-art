// Market sessions (user 18 Dec 2026, client idea "trade each market in its best country's hours"; lab ml-lab
// scripts/session_score.js + superbot_hours.js WINFILE=out/sess_user_full.json). Every bot except EWP opens a new trade
// only inside its market's allowed sessions; trades already open are not touched.
// Lab, last 6 months, Superbot $2,000: +318% fall -18% (any hour) -> +257% fall -10%, profit per dip 2.31 -> 2.85.
// Sessions in UTC (Pakistan = UTC+5):
const SESSIONS = [
  ['asia', 0, 7, 'Asian session (5am-12pm Pakistan)'],
  ['london', 7, 12, 'London morning (12pm-5pm Pakistan)'],
  ['lonny', 12, 16, 'London + New York (5pm-9pm Pakistan)'],
  ['lateny', 16, 21, 'late New York (9pm-2am Pakistan)'],
  ['quiet', 21, 24, 'quiet hours (2am-5am Pakistan)'],
];
const ALL = SESSIONS.map((s) => s[0]);
const but = (...x) => ALL.filter((s) => !x.includes(s));
// market key (ownsignals ALL) -> allowed sessions; a market not listed trades at any hour
const ALLOWED = {
  GOLD: ['lateny'],
  OIL: ['lonny', 'lateny'],
  SILVER: ['asia', 'lateny'],
  BTC: but('lateny'),
  SPX: but('asia'),
  NI225: [],       // lost in both lab periods
  GBPJPY: [],      // the only currency pair that lost in both lab periods
};
const EXEMPT = ['ewp'];   // EWP follows only Sir Mudassir's course (user rule 17 Dec)
const sessionOf = (ms) => { const h = new Date(ms).getUTCHours(); return SESSIONS.find(([, a, b]) => h >= a && h < b); };
const NAMES = { GOLD: 'Gold', OIL: 'Crude oil', SILVER: 'Silver', BTC: 'Bitcoin', SPX: 'The S&P 500', NI225: 'The Nikkei 225', GBPJPY: 'GBP/JPY' };
// why a new trade on market mk at time ms is not allowed, or null
const state = { off: false };   // tests of other rules switch the timetable off
function blockWhy(mk, ms, bot) {
  if (state.off || !mk || EXEMPT.includes(bot)) return null;
  const ok = ALLOWED[mk];
  if (!ok) return null;
  const s = sessionOf(ms);
  if (ok.includes(s[0])) return null;
  const n = NAMES[mk] || mk;
  if (!ok.length) return `${n} is not traded (market sessions, 18 Dec: it lost money in both lab periods)`;
  return `${n} trades only in the ${ok.map((k) => SESSIONS.find((x) => x[0] === k)[3]).join(' and ')}; now is the ${s[3]}`;
}
module.exports = { state, SESSIONS, ALLOWED, EXEMPT, sessionOf, blockWhy };
