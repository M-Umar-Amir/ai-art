// Order Flow tab (28 Dec 2026): stores ONE small record, exp:flow = { events, trades }. The chart and the practice bot run in the
// user's browser on Binance / Deribit public data (trade/flow), so there is no job, no polling and no price fetching here.
//   events: bot settings with the time they were saved ({ t, set, keep }) and bot trades closed by hand ({ t, close, price })
//   trades: the user's own journal. Simulated money only: nothing here reaches a broker or the other bots.
const { db } = require('./store');
const KEY = 'exp:flow', MAX_EVENTS = 400, MAX_TRADES = 1000, KINDS = ['control', 'defense', 'exhaustion', 'shift'], MARKETS = ['BTC', 'ETH', 'Gold', 'Silver', 'Oil', 'Brent', 'Gas', 'Copper', 'Platinum', 'Palladium', 'Nasdaq', 'SP500', 'Nvidia', 'Tesla']; // same list as trade/flow/markets.js
const REASONS = ['Wall', 'Most traded price', "Yesterday's high or low", 'Label', 'Signal', 'Other'];
const num = (x, lo, hi) => typeof x === 'number' && x >= lo && x <= hi;
const some = (a, ok) => Array.isArray(a) && a.length > 0 && a.length <= ok.length && a.every((x) => ok.includes(x)) && new Set(a).size === a.length;
const read = async () => { const v = await db().get(KEY); return v ? (typeof v === 'string' ? JSON.parse(v) : v) : { events: [], trades: [] }; };
const write = async (d) => { await db().set(KEY, JSON.stringify(d)); return d; };

const act = {
  settings(d, b, now) {
    const s = b.set || {};
    if (!num(s.risk, 0.1, 2)) return 'Risk per trade must be 0.1% to 2%';
    if (!num(s.dayLimit, 1, 10)) return 'Daily loss limit must be 1% to 10%';
    if (!num(s.maxFall, 5, 30)) return 'Total fall limit must be 5% to 30%';
    if (!num(s.wallet, 100, 1e6)) return 'Practice wallet must be $100 to $1,000,000';
    if (!['15m', '1h'].includes(s.tf)) return 'Unknown candle length';
    const none = Array.isArray(s.kinds) && s.kinds.length === 0; if (!none && !some(s.kinds, KINDS)) return 'Unknown signal';
    if (!some(s.markets, MARKETS)) return 'Choose at least one market';
    const zones = s.zones ?? []; if (zones.length !== 0 && !some(zones, MARKETS)) return 'Unknown market for the zones rule';
    const bubbles = s.bubbles ?? []; if (bubbles.length !== 0 && !some(bubbles, MARKETS)) return 'Unknown market for the bubble rule';
    if (none && !zones.length && !bubbles.length) return 'Choose at least one signal or rule';   // 29 Dec: the old signals may all be off while a zone or bubble rule runs
    if (d.events.length >= MAX_EVENTS) return 'Too many changes stored';
    const { risk, dayLimit, maxFall, wallet, tf, kinds, markets } = s;
    d.events.push({ t: now, set: { on: s.on === true, risk, dayLimit, maxFall, wallet, tf, kinds, markets, zones, bubbles }, ...(b.keep === true ? { keep: true } : {}) });
  },
  closebot(d, b, now) {
    if (!MARKETS.includes(String(b.id).split('-')[0]) || !/^\w+-\d{13}(-[zb])?$/.test(String(b.id)) || !num(b.price, 1, 1e7)) return 'Trade not found';
    if (d.events.some((e) => e.close === b.id)) return 'Already closed';
    if (d.events.length >= MAX_EVENTS) return 'Too many changes stored';
    d.events.push({ t: now, close: b.id, price: b.price });
  },
  trade(d, b, now) {
    if (!MARKETS.includes(b.market)) return 'Unknown market';
    if (b.dir !== 1 && b.dir !== -1) return 'Choose Buy or Sell';
    if (!REASONS.includes(b.reason)) return 'Choose a reason';
    if (![b.entry, b.stop, b.target].every((x) => num(x, 0.01, 1e7)) || !num(b.lots, 0.01, 1000) || !num(b.risk, 0.01, 1e6)) return 'Fill in every box';
    if ((b.entry - b.stop) * b.dir <= 0 || (b.target - b.entry) * b.dir <= 0) return 'The stop and target are on the wrong side';
    if (d.trades.length >= MAX_TRADES) return 'The journal is full';
    const { market, dir, reason, entry, stop, target, lots, risk } = b;
    d.trades.push({ id: d.trades.reduce((m, t) => Math.max(m, t.id), 0) + 1, by: 'me', market, dir, reason, entry, stop, target, lots, risk, opened: now, closed: null });
  },
  done(d, b, now) {
    const t = d.trades.find((x) => x.id === b.id); if (!t) return 'Trade not found';
    if (t.closed) return 'Already closed';
    if (!['stop', 'target', 'closed by hand'].includes(b.why) || !num(b.exit, 0.01, 1e7) || !num(b.result, -1e6, 1e6) || !num(b.closed, t.opened, now + 60000)) return 'That did not work. Try again';
    Object.assign(t, { why: b.why, exit: b.exit, result: b.result, r: +(b.result / t.risk).toFixed(2), closed: b.closed });
  },
  result(d, b) {
    const t = d.trades.find((x) => x.id === b.id); if (!t || !t.closed) return 'Trade not found';
    if (!num(b.dollars, -1e6, 1e6)) return 'Type the result in dollars';
    t.result = +b.dollars.toFixed(2); t.r = +(t.result / t.risk).toFixed(2); t.fixed = true;
  },
};
async function post(b, now = Date.now()) {
  if (!b || !Object.hasOwn(act, b.act)) return { error: 'unknown action' };
  const d = await read(), error = act[b.act](d, b, now);
  return error ? { error } : write(d);
}
module.exports = { read, post, KEY };
