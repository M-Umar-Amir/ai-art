// Every new signal of the Signals tab as a phone alert (1 Jan 2027, user: all confidence levels). Runs every 5 minutes (api/trade-scan.mjs).
// Same files as the page (trade/signals), so an alert is exactly the signal on screen. Light on purpose: candles come from Binance,
// only for candle lengths that just closed. Upstash per check: 3 small reads and 1 small write; the day profiles (about 60 KB)
// are read only by a new server instance and written once a day.
// Keys: sig:mark (last checked candle per market and style), sig:days (finished day profiles), sig:cfg (level), sig:lock.
globalThis.localStorage ??= {};
const { get } = await import('../../trade/flow/feed.js');
const { dayProfiles, dayOf, todayBig, minutes, closed, BACK } = await import('../../trade/flow/zones.js');
const { MARKETS } = await import('../../trade/flow/markets.js');
const { STYLES } = await import('../../trade/signals/engine.js');
const { due, fresh, messages, lastClose, LEVELS } = await import('../../trade/signals/alerts.js');
const K = { mark: 'sig:mark', days: 'sig:days', cfg: 'sig:cfg', lock: 'sig:lock' }, CAP = 1800, KEEP = 24;
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v), L = globalThis.localStorage, PRE = 'flow-days2-';
const candle = (x) => ({ openTime: x[0], open: +x[1], high: +x[2], low: +x[3], close: +x[4], volume: +x[5], delta: 2 * x[9] - x[5] });
/** The same number of candles as the page: the 200-candle average needs the same run-up. */
const binance = async (market, style) => { const ms = STYLES[style].ms, n = ms < 36e5 ? 1500 : 1000; return (await get('klines', { symbol: MARKETS[market].symbol, interval: STYLES[style].tf, limit: n }, n > 1000 ? 10 : 5, CAP)).map(candle); };
async function profiles(market, now) { const y = MARKETS[market].symbol, f = await dayProfiles(y, dayOf(y, now) - BACK, now, (q, a, b) => minutes(q, a, b, CAP)); return { ...f, big: f.big.concat(await todayBig(y, f.list, now)) }; }

let loaded = false, kept = '';
function pack(now) { const o = {}; for (const k of Object.keys(L).filter((q) => q.startsWith(PRE)).sort()) { const d = JSON.parse(L[k]), from = dayOf(k.slice(PRE.length), now) - KEEP; for (const q of Object.keys(d)) if (+q < from) delete d[q]; L[k] = JSON.stringify(d); o[k] = d; } return JSON.stringify(o); }

export async function run({ db, send, now = Date.now(), bars = binance, days = profiles, markets = Object.keys(MARKETS) }) {
  if (!(await db.set(K.lock, 1, { nx: true, ex: 280 }))) return { skipped: 'already running' };
  try {
    const cfg = parse(await db.get(K.cfg)), min = LEVELS[cfg?.level] ?? 0, marks = parse(await db.get(K.mark)) ?? {}, next = { ...marks }, found = [], errors = [];
    if (min === Infinity) return { off: true };
    if (!loaded) { const d = parse(await db.get(K.days)); for (const [k, v] of Object.entries(d ?? {})) L[k] ??= JSON.stringify(v); kept = d ? JSON.stringify(d) : ''; loaded = true; }
    await Promise.all(markets.map(async (m) => {
      try {
        const Y = due(marks, m, now).filter((y) => STYLES[y].ms >= 864e5 || !closed(MARKETS[m].symbol, lastClose(y, now) - STYLES[y].ms)), B = {}; // at the weekend only coins have candles that count
        if (!Y.length) return;
        await Promise.all(Y.map(async (y) => { const b = await bars(m, y); if (!b.length || b.at(-1).openTime < lastClose(y, now) - STYLES[y].ms) throw new Error('the last candle is not there yet'); B[y] = b; }));
        const z = Y.some((y) => STYLES[y].ms <= 36e5) ? await days(m, now) : null; // without the zones two strategies would be missing, so then this market waits for the next check
        found.push(...fresh(m, B, z, marks, now)); for (const y of Y) next[`${m}:${y}`] = lastClose(y, now);
      } catch (e) { errors.push(`${m}: ${e.message}`); }
    }));
    const out = messages(found, min, now); let sent = 0;
    for (const { ttl, ...a } of out) { const r = await send(a, ttl); if (r?.sent) sent++; else if (r?.phones !== 0) errors.push(`alert: ${r?.why ?? 'not sent'}`); }
    await db.set(K.mark, JSON.stringify(next));
    const p = pack(now); if (p !== kept && p !== '{}') { await db.set(K.days, p); kept = p; }
    return { signals: found.length, alerts: out.length, sent, errors };
  } finally { await db.del(K.lock); }
}
