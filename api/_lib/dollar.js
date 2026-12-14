// The dollar link (epical.art/trade/experiment): how gold, silver, Bitcoin, the Nasdaq 100 and crude oil
// (WTI, added 7 Dec: Yahoo has more WTI history than Brent) have moved against the US dollar lately, and what
// the dollar's latest move points to for each of them.
//
// Prices: Yahoo Finance hourly closes (the dollar index DX-Y.NYB and the futures/coin below), three
// months back, read at most every 30 minutes. Each pair is compared hour by hour on the hours both
// traded (gaps over 4 hours, such as weekends for the futures, are left out), as the correlation of
// their hourly % changes: +1 = they always move together, -1 = always opposite, 0 = no link.
//
// "Points to": the dollar's change over the last 24 hours x how much the market has moved per 1% of
// dollar over the last 30 days (beta). It only counts when the link is clear: at least 0.2 either way (0.3 until 10 Dec: no market reached it, the bot never traded)
// over 30 days, the same sign and at least 0.2 over the last 7 days, and a dollar move of 0.1% or more.
// Example: gold r = -0.5, beta -1.2, dollar -0.4% in 24 h -> gold points to +0.5%, so a BUY agrees.
const { db } = require('./store');

const MARKETS = {
  usd: { name: 'US dollar', yahoo: 'DX-Y.NYB' },
  gold: { name: 'Gold', yahoo: 'GC=F', match: /^(GOLD|XAUUSD)/ },
  silver: { name: 'Silver', yahoo: 'SI=F', match: /^(SILVER|XAGUSD)/ },
  btc: { name: 'Bitcoin', yahoo: 'BTC-USD', match: /^BTCUSD/ },
  nasdaq: { name: 'Nasdaq 100', yahoo: 'NQ=F', match: /^(US100|NAS100|USTEC|NDX|NASDAQ)/ },
  oil: { name: 'Crude oil (WTI)', yahoo: 'CL=F', match: /^(OIL|WTI|USOIL|XTIUSD)/ },
};
const LINKED = ['gold', 'silver', 'btc', 'nasdaq', 'oil'];
const KEY = 'exp:usd';
const H = 3600000, DAY = 24 * H;
const FRESH_MS = 30 * 60000;
const RULE = { minR30: 0.2, minR7: 0.2, minMovePct: 0.1 };   // minR30 0.3 -> 0.2 (user, 10 Dec: "start the dollar bot")
const round = (v, d = 3) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

// Which of the four markets a desk/Tradepedia symbol is, or null.
function marketOf(symbol) {
  const s = String(symbol || '').toUpperCase();
  return LINKED.find((k) => MARKETS[k].match.test(s)) || null;
}

// Yahoo candles -> [[hourMs, close]], one per hour (the latest close in that hour), oldest first.
function hourly(candles) {
  const by = new Map();
  for (const c of candles || []) if (c && c.c > 0) by.set(Math.floor(c.t / H) * H, c.c);
  return [...by.entries()].sort((a, b) => a[0] - b[0]);
}

// Hour-by-hour % changes of a and b over the same hours, inside (from, to].
function pairedReturns(a, b, from, to) {
  const mb = new Map(b);
  const out = [];
  let prev = null;
  for (const [t, ca] of a) {
    if (t <= from - 4 * H || t > to) continue;
    const cb = mb.get(t);
    if (cb == null) continue;
    if (prev && t - prev[0] <= 4 * H && t > from) out.push([Math.log(ca / prev[1]), Math.log(cb / prev[2])]);
    prev = [t, ca, cb];
  }
  return out;
}

function corr(pairs) {
  const n = pairs.length;
  if (n < 20) return { r: null, beta: null, n };
  let sx = 0, sy = 0;
  for (const [x, y] of pairs) { sx += x; sy += y; }
  const mx = sx / n, my = sy / n;
  let vx = 0, vy = 0, cxy = 0;
  for (const [x, y] of pairs) { vx += (x - mx) ** 2; vy += (y - my) ** 2; cxy += (x - mx) * (y - my); }
  if (!(vx > 0 && vy > 0)) return { r: null, beta: null, n };
  // pairs are [market, dollar]: beta = market % move per 1% of dollar
  return { r: cxy / Math.sqrt(vx * vy), beta: cxy / vy, n };
}

// The close at or just before t.
function closeAt(series, t) {
  let v = null;
  for (const [ts, c] of series) { if (ts <= t) v = c; else break; }
  return v;
}
const changePct = (series, t, back) => {
  const a = closeAt(series, t - back), b = closeAt(series, t);
  return a && b ? (b / a - 1) * 100 : null;
};

// What the dollar's move points to for one market, from its link (r30, r7, beta) and the dollar's
// 24-hour change. side: 'BUY' | 'SELL' | null, with the reason when null.
function lean(link, usd24, over) {
  const RULE_ = over ? { ...RULE, ...over } : RULE;
  if (!link || link.r30 == null || link.r7 == null || link.beta == null) return { side: null, points: null, why: 'not enough prices yet' };
  const points = usd24 == null ? null : link.beta * usd24;
  const clear = Math.abs(link.r30) >= RULE_.minR30 && Math.abs(link.r7) >= RULE_.minR7 && Math.sign(link.r7) === Math.sign(link.r30);
  if (!clear) return { side: null, points: round(points, 2), why: 'its link with the dollar is too weak lately' };
  if (usd24 == null || Math.abs(usd24) < RULE_.minMovePct) return { side: null, points: round(points, 2), why: 'the dollar has hardly moved in 24 hours' };
  return { side: points > 0 ? 'BUY' : 'SELL', points: round(points, 2), why: null };
}

// Everything the page shows, as of `at` (ms): the link of each market with the dollar over 30 and
// 7 days, the dollar's own move, what it points to, and a 60-day line of the 7-day link.
function analyse(px, at = Date.now(), { days = 60 } = {}) {
  const usd = px.usd || [];
  const usd24 = changePct(usd, at, DAY), usd4 = changePct(usd, at, 4 * H);
  const markets = {};
  const rolling = {};
  for (const k of LINKED) {
    const s = px[k] || [];
    if (!s.length || !usd.length) { markets[k] = { r30: null, r7: null, beta: null, side: null, why: 'no prices' }; rolling[k] = []; continue; }
    const c30 = corr(pairedReturns(s, usd, at - 30 * DAY, at));
    const c7 = corr(pairedReturns(s, usd, at - 7 * DAY, at));
    const link = { r30: round(c30.r), r7: round(c7.r), beta: round(c30.beta), n30: c30.n, n7: c7.n };
    markets[k] = { ...link, price: closeAt(s, at), ch24: round(changePct(s, at, DAY), 2), ...lean(link, usd24) };
    const line = [];
    for (let t = at - days * DAY; t <= at + 1; t += DAY) {
      const c = corr(pairedReturns(s, usd, t - 7 * DAY, t));
      if (c.r != null) line.push([t, round(c.r, 3)]);
    }
    rolling[k] = line;
  }
  return {
    at: new Date(at).toISOString(), rule: RULE,
    usd: { price: closeAt(usd, at), ch24: round(usd24, 2), ch4: round(usd4, 2) },
    markets, rolling,
    // the dollar's last 3 days, so a signal can be judged with the dollar as it stood at its activation
    recent: usd.filter(([t]) => t > at - 80 * H),
  };
}

// The same judgement for a signal that activated at `t`: the dollar's 24-hour change as of then,
// with the market's 30/7-day link from the latest reading (at most 30 minutes old; a few hours more of
// prices barely move a 30-day figure).
function leanAt(snap, key, t, over) {
  if (!snap || !snap.markets || !snap.markets[key]) return null;
  const usd24 = changePct(snap.recent || [], t, DAY);
  return { ...lean(snap.markets[key], usd24, over), usd24: round(usd24, 2), r30: snap.markets[key].r30, r7: snap.markets[key].r7 };
}

async function fetchAll(fetchChart) {
  const fc = fetchChart || require('./market').fetchChart;
  const keys = Object.keys(MARKETS);
  const got = await Promise.all(keys.map(async (k) => {
    try { return [k, hourly((await fc(MARKETS[k].yahoo, '60m', '3mo')).candles)]; } catch (e) { return [k, null]; }
  }));
  return Object.fromEntries(got);
}

// The latest reading: from Redis when under 30 minutes old, otherwise fresh from Yahoo (5 requests).
// If Yahoo fails, the last reading is kept (and marked by its own time).
async function load({ maxAgeMs = FRESH_MS, now = Date.now(), fetchChart } = {}) {
  const old = await db().get(KEY);
  if (old && now - Date.parse(old.at) < maxAgeMs) return old;
  const px = await fetchAll(fetchChart);
  if (!px.usd || !px.usd.length || LINKED.every((k) => !px[k] || !px[k].length)) return old || null;
  const snap = analyse(px, now);
  await db().set(KEY, snap, { ex: 7 * 86400 });
  return snap;
}

const peek = () => db().get(KEY);

module.exports = { MARKETS, LINKED, RULE, KEY, marketOf, hourly, pairedReturns, corr, closeAt, changePct, lean, analyse, leanAt, fetchAll, load, peek };
