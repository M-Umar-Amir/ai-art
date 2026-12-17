// Inverse accounts (user 17 Dec 2026: "instead of skipping setups activate them on inverse setup, so skipped buy = activate sell and
// skipped sell = activate buy, i want to see if its wrong is actually wrong or not and i get more data as well"; answers: chart-rule
// skips only, a separate inverse account per bot, EWP left out, Dollar V3 keeps its $20 cap).
// When a bot's own chart rule rejects a setup that has a direction (chart readers: judge() or the daily/4-hour + RSI/Fibonacci
// check; Dollar: the dollar's lean too weak), its inverse account opens the opposite trade: same stop distance mirrored (the
// setup's own stop, else 1.5 average candles), the parent's exit. Safety skips (news, spread, an open trade, the linked-markets
// limit, currencies for A+, risk limits) are not inverted. One inverse trade per market and chart at a time.
// The V1 bots run in experiment.js: their rejected setups wait in Redis (QUEUE) for versions.js, which owns the accounts.
const QUEUE = 'xv:invq';
const PARENT = { ta: 'i_ta', ta41: 'i_ta41', usd: 'i_usd', c5v2: 'i_c5v2', c5v3: 'i_c5v3', apv2: 'i_apv2', apv3: 'i_apv3', usd2: 'i_usd2', usd4: 'i_usd4' };
const flip = (side) => (side === 'BUY' ? 'SELL' : 'BUY');
// the inverse trade of a rejected setup: { side, stop, sd } or null. side = the setup's side; stop = its stop (or null)
function of(side, price, stop, atr) {
  if (!side || !(price > 0)) return null;
  const sd = stop != null && Number.isFinite(stop) && Math.abs(price - stop) > 0 ? Math.abs(price - stop) : atr > 0 ? 1.5 * atr : null;
  if (!(sd > 0)) return null;
  const inv = flip(side), s = inv === 'BUY' ? 1 : -1;
  return { side: inv, stop: price - s * sd, sd };
}
module.exports = { QUEUE, PARENT, flip, of };
