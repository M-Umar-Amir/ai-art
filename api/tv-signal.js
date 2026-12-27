// /api/tv-signal — a TradingView alert opens a paper trade on Chart reader A+ V2 (27 Dec 2026, see api/_lib/tvsignal.js)
const { metric, waitUntil } = require('@vercel/functions');
const tv = require('./_lib/tvsignal');
module.exports = (req, res) => tv.handler({ secret: process.env.TV_HOOK_KEY, db: require('./_lib/store').db, open: tv.open, flip: (plan) => tv.flip(plan, { fetchChart: require('./_lib/versions').memoChart(require('./_lib/market').fetchChart) }), later: waitUntil, metric,
  notify: () => require('./_lib/notify').run(), send: (p) => require('./_lib/ask').sendAll(p) })(req, res);
