// Losing-streak brake (user 17 Dec: "add brake"; ml-lab aplus_dip_lab.js, 2 years, today's rules): after 3 losing trades in a row,
// A+ V1 and A+ V2 risk half (1% instead of 2%) on their new rule trades until a trade wins. Lab: A+ V1 dip -21.8R -> -15.6R (picking)
// and -21.4R -> -18.7R (unseen) with the same profit; A+ V2 -22.0 -> -18.6 and -19.0 -> -16.3.
// Counts each bot's closed rule trades (not the 0.25% extras, not the user's TradingView signals, not partial takes); a loss adds 1, a win resets, break-even leaves it.
// The count lives in one small hash per engine (exp:brake / xv:brake) so the bots never re-read their trade lists.
const BOTS = ['ta41', 'apv2'];
const N = 3, FACTOR = 0.5;
function step(n, recs) {
  for (const c of [...recs].filter((x) => x && !x.part && !x.extra && !x.tv).sort((a, b) => Date.parse(a.closed_at) - Date.parse(b.closed_at))) {
    if (c.pnl < 0) n += 1; else if (c.pnl > 0) n = 0;
  }
  return n;
}
const on = (n) => n >= N;
// counts per bot: from the hash, else (first run) from the bot's latest closed trades
async function load(db, key, closedKeyOf, bots) {
  const h = (await db().hgetall(key)) || {}, out = {};
  for (const b of bots) {
    if (h[b] != null) { out[b] = Number(h[b]) || 0; continue; }
    const list = ((await db().lrange(closedKeyOf(b), 0, 49)) || []).map((v) => (typeof v === 'string' ? JSON.parse(v) : v));
    // newest first in the list: count back from the newest until a win
    let n = 0; for (const c of list.filter((x) => x && !x.part && !x.extra && !x.tv)) { if (c.pnl < 0) n++; else if (c.pnl > 0) break; }
    out[b] = n;
  }
  return out;
}
async function save(db, key, counts) { if (Object.keys(counts).length) await db().hset(key, Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, String(v)]))); }
module.exports = { BOTS, N, FACTOR, step, on, load, save };
