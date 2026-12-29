// Options of the big US funds for the Order Flow tab (29 Dec 2026): GLD stands in for gold, SLV silver, USO oil, QQQ Nasdaq 100, SPY S&P 500.
// CME futures options have no free feed. Open contracts change once a day, so one fund is asked at most every 12 hours, and only when
// somebody opens that market. Stored: exp:opt:<fund>, a few KB. Yahoo's own volatility is useless while the market is shut, so it is
// worked out here from the last prices of the call and put nearest the fund's price.
const { db } = require('./store');
const FUNDS = ['GLD', 'SLV', 'USO', 'QQQ', 'SPY', 'NVDA', 'TSLA'], KEEP = 12 * 36e5, RETRY = 15 * 6e4, DAY = 864e5, YEAR = 31536e6;
const UA = { 'user-agent': 'Mozilla/5.0' }, HOST = 'https://query1.finance.yahoo.com';
const cdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), p = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return x >= 0 ? 1 - p : p; };
/** Price of call + put at one strike, no interest. */
function straddle(S, K, v, T) { const s = v * Math.sqrt(T), d = Math.log(S / K) / s + s / 2, c = S * cdf(d) - K * cdf(d - s); return 2 * c - S + K; }
/** Volatility that gives this call + put price, or null when no sensible one does. */
function volOf(S, K, price, T) { let a = 0.03, b = 3; if (!(T > 0) || price <= straddle(S, K, a, T) || price >= straddle(S, K, b, T)) return null; for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (straddle(S, K, m, T) < price) a = m; else b = m; } return +((a + b) / 2).toFixed(4); }
/** One expiry from Yahoo's lists -> [expiry time, volatility or null, [[strike, open calls, open puts], ...]]. The market closes at about 21:00 UTC. */
function pack(o, px, at) {
  const t = o.expirationDate * 1000 + 21 * 36e5, m = new Map(), near = { d: Infinity };
  for (const [k, l] of [['c', o.calls], ['p', o.puts]]) for (const x of l || []) { const s = m.get(x.strike) || m.set(x.strike, { c: 0, p: 0 }).get(x.strike); s[k] = x.openInterest || 0; s[k + 'x'] = x.lastPrice || 0; }
  for (const [K, s] of m) if (s.cx > 0 && s.px > 0 && Math.abs(K - px) < near.d) Object.assign(near, { d: Math.abs(K - px), K, s });
  const rows = [...m].filter(([K, s]) => s.c + s.p > 0 && Math.abs(K / px - 1) < 0.25).map(([K, s]) => [K, s.c, s.p]).sort((a, b) => a[0] - b[0]);
  return [t, near.s && near.d / px < 0.02 ? volOf(px, near.K, near.s.cx + near.s.px, (t - at) / YEAR) : null, rows];
}
async function ask(url, o = {}) { const r = await fetch(url, { ...o, headers: { ...UA, ...o.headers }, signal: AbortSignal.timeout(8000) }); return r; }
async function pull(fund, now) {
  const cookie = ((await ask('https://fc.yahoo.com')).headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; '), headers = { cookie };
  const c = await ask(`${HOST}/v1/test/getcrumb`, { headers }), crumb = await c.text(); if (!c.ok || !crumb || crumb.length > 40) throw new Error(`no session (${c.status})`);
  const get = async (date) => { const r = await ask(`${HOST}/v7/finance/options/${fund}?crumb=${encodeURIComponent(crumb)}${date ? `&date=${date}` : ''}`, { headers }); if (!r.ok) throw new Error(`answer ${r.status}`); const x = (await r.json()).optionChain?.result?.[0]; if (!x) throw new Error('empty answer'); return x; };
  const first = await get(), px = first.quote.regularMarketPrice, at = first.quote.regularMarketTime * 1000; if (!(px > 0)) throw new Error('no price');
  const dates = first.expirationDates.filter((d) => d * 1000 + 21 * 36e5 > now && d * 1000 < now + 45 * DAY).slice(0, 14), ex = [];
  for (let i = 0; i < dates.length; i += 5) ex.push(...(await Promise.all(dates.slice(i, i + 5).map(async (d) => pack((await get(d)).options[0], px, at)))));
  if (!ex.some((e) => e[1])) throw new Error('no volatility');
  return { fund, px, at, got: now, ex };
}
async function read(fund, now = Date.now(), load = pull) {
  if (!FUNDS.includes(fund)) return { error: 'Unknown fund' };
  const key = 'exp:opt:' + fund, v = await db().get(key), old = v ? (typeof v === 'string' ? JSON.parse(v) : v) : null;
  if (old && now - (old.tried || old.got) < (old.tried ? RETRY : KEEP)) return old.ex ? old : { error: 'Options are not available right now' };
  try { const d = await load(fund, now); await db().set(key, JSON.stringify(d), { ex: 7 * 86400 }); return d; }
  catch (e) { console.error('[options]', fund, e.message); await db().set(key, JSON.stringify({ ...old, tried: now }), { ex: 7 * 86400 }); return old?.ex ? old : { error: 'Options are not available right now' }; }
}
module.exports = { read, pull, pack, volOf, straddle, FUNDS };
