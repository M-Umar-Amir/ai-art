// The Trading Assistant (client, 9 Dec 2026: "a GPT like Trading Assistant, as if I would hire someone to trade for me, on
// my ideas, and get trained along with me, while I share the trade setups ... entry, exit, take profit, stop-loss, and
// trailing stop-loss ... videos, snapshots, the fibonacci ... alert me when the EWP is invalidated, and on the potential
// setups; if I agree, it could trade for me"; user: "implemented in the chart reader section, and it doesn't take
// tradepedia signals"). It lives with the chart readers on epical.art/trade/experiment and writes only exp:asst:* keys:
//   - the client's setups: market, buy/sell, chart, entry (now / at a price / on a break), stop, take profit, trailing stop
//     (none / break-even at +1R / x average candles / a price distance), the wave, the invalidation and confirmation
//     levels, the Fibonacci levels, notes and links to snapshots or videos;
//   - a second opinion on each: the chart reader's own reading of that chart (trend, wave, last candle, RSI divergence,
//     Fibonacci golden zone, Wilder's ADX), the rulebook checks (stop beyond the invalidation, target 1 at least 1:2, XM's
//     spread under 10% of the stop, 1% risk) and the client's own record on similar setups;
//   - every 15 minutes (api/trade-exp-poll.mjs) on Yahoo's prices: alerts when a count is invalidated, when the
//     confirmation level is taken, when the entry is reached (it waits for "Trade it", or trades by itself if the client
//     ticked that), when a trade's stop moves or it closes; and when a chart reader finds a setup of its own;
//   - "Trade it": a paper trade on its own $5,000 account, 1% risk, the client's stop / target / trailing stop;
//   - learning: every closed trade and every invalidated count is kept, and the page shows what has worked for the client
//     (by market, wave, chart, side, and whether the chart reader agreed); the client's own written rules are kept too;
//   - a chat (the free AI writer, Pollinations, as Brand Studio uses), given the client's rules, setups, record, alerts,
//     the method (Elliott, KG, Wilder: what the tests kept and dropped) and the chart reader's reading of the markets named.
// Alerts also reach the MT5 Expert Advisor (api/trade.js ea-sync ALERT lines: Alert() and a push to the MT5 phone app).
// 10 Dec, after the client's first use (a gold sell on 9 Dec, stopped in the Fed press-conference spike; in the chat the
// assistant said it could not see the chart): everything is in XM's prices (Yahoo's gold futures sat $26 above XM's gold);
// the chat gets the swings of the chart (highs and lows with times, retracement levels, where a count breaks), the open
// trade's profit or loss and the news, and keeps the market of the conversation; a stop on the wrong side of the price or a
// level far from it (a typo: 3186.855 for 3816.855) is refused; big news warns on the setup and alerts 40 minutes before.
const { db } = require('./store');
const { INSTRUMENTS, pnl, round } = require('./instruments');
const registry = require('./registry');
const market = require('./market');
const chartread = require('./chartread');
const own = require('./ownsignals');
const experiment = require('./experiment');

const A = {
  setups: 'exp:asst:setups',   // hash id -> setup
  alerts: 'exp:asst:alerts',   // list, newest first
  chat: 'exp:asst:chat',       // list, newest first
  rules: 'exp:asst:rules',     // the client's own written rules (array)
  bal: 'exp:asst:balance',
  pos: 'exp:asst:pos',         // hash id -> open paper trade
  closed: 'exp:asst:closed',   // list, newest first
  seen: 'exp:asst:reader_seen',// when the chart readers' trades were last read (ms)
  marks: 'exp:asst:marks',     // latest price of each open trade (for the page)
  pushAt: 'exp:asst:push_at',  // when the newest alert for MT5 was made (ms)
  eaCur: 'exp:asst:ea_cursor', // the newest alert MT5 has been sent (ms)
  lock: 'exp:asst:lock',
  gap: 'exp:asst:gap',         // hash market -> { s: [[ms, XM minus Yahoo]] }: XM's prices (10 Dec)
  cal: 'exp:asst:calendar',    // the week's high-impact news (ForexFactory's free calendar), cached
  news: 'exp:asst:news_seen',  // the news already alerted (array)
};
const START_BALANCE = 5000, RISK_PCT = 1, MAX_SETUPS = 60, KEEP_ALERTS = 200, KEEP_CHAT = 60, KEEP_CLOSED = 300;
const HOUR = 3600000, TFS = { M15: 15, H1: 60, H4: 240, D1: 1440 }, WIN = 120;
const TFWORD = { M15: '15-minute', H1: '1-hour', H4: '4-hour', D1: 'daily' };
const TRAILS = ['none', 'breakeven', 'atr', 'distance'];
const ENTRY_TYPES = ['market', 'limit', 'stop'];
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const iso = (ms) => new Date(ms).toISOString();
const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : NaN);
const newId = (now) => `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

// ---- markets: the 41 the chart readers know (Yahoo prices), by key, XM symbol, name or common alias ----
const ALIAS = { XAUUSD: 'GOLD', XAGUSD: 'SILVER', NAS100: 'NASDAQ', USTEC: 'NASDAQ', NDX: 'NASDAQ', US100: 'NASDAQ', USOIL: 'OIL', WTI: 'OIL',
  XTIUSD: 'OIL', BTCUSD: 'BTC', BITCOIN: 'BTC', ETHUSD: 'ETH', US500: 'SPX', SP500: 'SPX', US30: 'DJI', DOW: 'DJI', GER40: 'DAX', JP225: 'NI225' };
function resolveMarket(text) {
  const t = String(text || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!t) return null;
  const bare = t.replace(/CASH$|\.M$/, '');
  const key = own.ALL[t] ? t : ALIAS[t] || ALIAS[bare] || Object.keys(own.ALL).find((k) => {
    const m = own.ALL[k];
    return String(m.symbol).toUpperCase() === t || String(m.symbol).toUpperCase().replace(/CASH$/, '') === bare || m.name.toUpperCase().replace(/\s+/g, '') === t;
  });
  return key && own.ALL[key] ? { mk: key, m: own.ALL[key] } : null;
}
const spreadOf = (m, price, dg) => (m.spread != null ? m.spread : round(m.bp / 1e4 * price, dg));
const marketsIn = (text) => {
  const out = [];
  for (const w of String(text || '').toUpperCase().split(/[^A-Z0-9.]+/)) { const f = resolveMarket(w); if (f && !out.some((x) => x.mk === f.mk)) out.push(f); if (out.length >= 2) break; }
  return out;
};

// Outside calls the tests replace: XM's live price (Tradepedia's price feed: prices only, never its signals) and the web.
const io = { quote: (symbol) => market.liveQuote(symbol), fetch: (...a) => fetch(...a) };
const UA = 'Mozilla/5.0 (compatible; trade-assistant/1.0)';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const dayTime = (ms) => { const d = new Date(ms); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${hhmm(ms)}`; };
const dgOf = (m, price) => (INSTRUMENTS[m.symbol] || {}).digits ?? (price >= 10 ? 2 : price >= 1 ? 4 : 5);
const keyOf = (m) => Object.keys(own.ALL).find((k) => own.ALL[k] === m);

// ---- XM's prices (10 Dec) ----
// The chart readers read Yahoo, but the client trades on XM, and Yahoo's gold, silver, oil, US indexes and Nikkei are
// futures that sit away from XM's cash prices (10 Dec 06:58 UTC: Yahoo's gold 3,807.7, spot gold 3,781.4). On 9 Dec the
// client's gold levels were checked and traded $26 off. The gap = XM's live mid minus Yahoo's latest price, sampled at most
// every 10 minutes while Yahoo's price is fresh (its futures run ~10 minutes late; the median of the last 24 samples
// smooths that out), is added to every Yahoo candle the assistant uses, so all it shows and checks is in XM's prices.
// No XM price yet: Yahoo's own, and it says so.
const GAP_EVERY = 10 * 60000, GAP_KEEP = 24, GAP_AGE = 7 * 24 * HOUR;
const WARM = ['GOLD', 'SILVER', 'NASDAQ', 'OIL', 'BTC'];   // the chart reader's five: their gap is sampled every check
async function gapFor(k, y, nowMs, ref) {
  const m = own.ALL[k];
  if (!m) return { gap: 0, xm: false };
  const g = parse(await db().hget(A.gap, k)) || { s: [] };   // one field, not the whole hash (Upstash bandwidth, 15 Dec)
  const fresh = y && Number.isFinite(y.price) && y.price > 0 && !(y.time && nowMs - y.time > 20 * 60000);
  if (fresh && nowMs - (g.s.length ? g.s[g.s.length - 1][0] : 0) >= GAP_EVERY) {
    const q = await Promise.resolve().then(() => io.quote(m.symbol)).catch(() => null);
    if (q && q.mid > 0 && Math.abs(q.mid / y.price - 1) < 0.1) {       // a wrong symbol would be far off
      g.s = [...g.s, [nowMs, q.mid - y.price]].slice(-GAP_KEEP);
      await db().hset(A.gap, { [k]: g });
    }
  }
  const v = g.s.filter(([t]) => nowMs - t < GAP_AGE).map((x) => x[1]).sort((a, b) => a - b);
  if (!v.length) return { gap: 0, xm: false };
  const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  const base = ref || (y && y.price) || 0;
  return { gap: base && Math.abs(med) < 0.0003 * base ? 0 : round(med, dgOf(m, base || 1)), xm: true };
}
const shift = (rows, gap, dg) => (gap ? rows.map(([t, o, h, l, c]) => [t, round(o + gap, dg), round(h + gap, dg), round(l + gap, dg), round(c + gap, dg)]) : rows);

// ---- big news (10 Dec): ForexFactory's free weekly calendar, high impact only, cached 6 hours (it's rate-limited: 429s). KG stays aside around
// rate decisions and jobs reports, and the client's 9 Dec gold sell went in 18 minutes after the Fed's decision and was
// stopped in the press-conference spike. The chart readers' tests dropped a news-day rule, so it warns and never blocks. ----
const CAL_URL = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
async function calendar(nowMs) {
  const c = parse(await db().get(A.cal));
  if (c && nowMs - c.at >= 0 && nowMs - c.at < (c.ok ? 6 * HOUR : 30 * 60000)) return c.events || [];
  let events = null;
  try {
    const r = await io.fetch(CAL_URL, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const j = await r.json();
      if (Array.isArray(j)) events = j.filter((e) => e && e.impact === 'High').map((e) => ({ t: Date.parse(e.date), cur: clean(e.country, 4), title: clean(e.title, 80),
        f: clean(e.forecast, 20) || null, p: clean(e.previous, 20) || null })).filter((e) => Number.isFinite(e.t));
    }
  } catch (e) { events = null; }
  const keep = events || (c && c.events) || [];
  await db().set(A.cal, { at: nowMs, ok: !!events, events: keep });
  return keep;
}
const CUR = { DAX: ['EUR'], SX5E: ['EUR'], CAC: ['EUR'], UKX: ['GBP'], SMI: ['CHF'], NI225: ['JPY', 'USD'], ASX: ['AUD'], HSI: ['CNY'] };
function newsFor(k, events, nowMs, back, ahead) {
  const m = own.ALL[k];
  if (!m || !events) return [];
  const cur = m.group === 'fx' ? [m.symbol.slice(0, 3), m.symbol.slice(3, 6)] : CUR[k] || ['USD'];
  return events.filter((e) => cur.includes(e.cur) && e.t >= nowMs - back && e.t <= nowMs + ahead).sort((a, b) => a.t - b.t);
}
const ago = (ms, nowMs) => {
  const m = Math.round((ms - nowMs) / 60000), a = Math.abs(m), w = a < 90 ? `${a} minute${a === 1 ? '' : 's'}` : `${Math.round(a / 60)} hours`;
  return m >= 0 ? `in ${w}` : `${w} ago`;
};
function newsList(evs, nowMs) {
  const g = new Map();
  for (const e of evs) { const k = `${e.t}|${e.cur}`, x = g.get(k) || { ...e, titles: [] }; if (!x.titles.includes(e.title)) x.titles.push(e.title); g.set(k, x); }
  return [...g.values()].map((x) => `${x.cur} ${x.titles.join(', ')} at ${hhmm(x.t)} UTC (${ago(x.t, nowMs)})`).join('; ');
}

// ---- prices ----
async function candlesFor(m, tf, fetchChart, nowMs) {
  const fc = fetchChart || market.fetchChart;
  const [iv, range] = tf === 'M15' ? ['15m', '5d'] : tf === 'D1' ? ['1d', '1y'] : ['60m', tf === 'H4' ? '6mo' : '1mo'];
  const r = await fc(m.yahoo, iv, range);
  const len = (tf === 'M15' ? 15 : tf === 'D1' ? 1440 : 60) * 60000;
  let rows = r.candles.filter((b) => b.t + len <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
  if (tf === 'H4') rows = own.resample(rows, 240, own.offsetOf(rows)).filter((b) => b[0] + 4 * HOUR <= nowMs);
  const yp = Number.isFinite(r.price) ? r.price : rows.length ? rows[rows.length - 1][4] : null;
  const { gap, xm: onXm } = await gapFor(keyOf(m), r, nowMs, yp), dg = dgOf(m, yp || 1);
  return { rows: shift(rows.slice(-WIN), gap, dg), price: yp == null ? null : gap ? round(yp + gap, dg) : yp, gap, xm: onXm };
}

// The swings of a chart for the chat, on XM's prices: the last highs and lows with their times, the last finished swing's
// retracement levels, and where a count built on it breaks or confirms (the client: "couldn't you access the chart?").
function structure(c, price, dg, label, nowMs) {
  const atr = chartread.atr(c), zz = chartread.zigzag(c, 1.5 * atr), P = zz.pivots.slice(-6), f = (v) => round(v, dg);
  if (P.length < 2 || price == null) return `${label} chart: no clear swings yet.`;
  const pts = P.map((p) => `${p.type === 'H' ? 'high' : 'low'} ${f(p.p)} (${dayTime(c[p.i][0])})`);
  if (zz.open && zz.open.type && zz.open.i > P[P.length - 1].i) pts.push(`${zz.open.type === 'H' ? 'highest since' : 'lowest since'} ${f(zz.open.p)} (${dayTime(c[zz.open.i][0])})`);
  const a = P[P.length - 2], b = P[P.length - 1], up = b.p > a.p, lvl = (x) => f(b.p - (b.p - a.p) * x);
  let out = `${label} swings, oldest first: ${pts.join(' -> ')}; price now ${f(price)}. `
    + `The last finished swing ran ${up ? 'up' : 'down'} from ${f(a.p)} to ${f(b.p)} (${f(Math.abs(b.p - a.p))}); the price has given back ${Math.round((b.p - price) / (b.p - a.p) * 100)}% of it. `
    + `Its retracements: 38.2% ${lvl(0.382)}, 50% ${lvl(0.5)}, 61.8% ${lvl(0.618)}, 78.6% ${lvl(0.786)}. `
    + `If that swing is a wave 1 (or A) ${up ? 'up' : 'down'}, the pullback is wave 2 (or B): wrong ${up ? 'below' : 'above'} ${f(a.p)}, usual zone ${lvl(0.5)} to ${lvl(0.618)}; taking ${f(b.p)} again confirms wave 3 (or C).`;
  if (nowMs) {
    const d0 = nowMs - (nowMs % (24 * HOUR)), td = c.filter((x) => x[0] >= d0);
    if (td.length) out += ` Today since 00:00 UTC: high ${f(Math.max(...td.map((x) => x[2])))}, low ${f(Math.min(...td.map((x) => x[3])))}.`;
  }
  return out;
}

// Wilder's ADX(14) on the window (information only: as a filter it did not hold up, chartread_books.js).
function adxOf(c, n = 14) {
  let tr = 0, p = 0, q = 0, ad = null, k = 0, sum = 0;
  for (let i = 1; i < c.length; i++) {
    const up = c[i][2] - c[i - 1][2], dn = c[i - 1][3] - c[i][3];
    const pd = up > dn && up > 0 ? up : 0, md = dn > up && dn > 0 ? dn : 0;
    const t = Math.max(c[i][2] - c[i][3], Math.abs(c[i][2] - c[i - 1][4]), Math.abs(c[i][3] - c[i - 1][4]));
    if (i <= n) { tr += t; p += pd; q += md; if (i < n) continue; } else { tr = tr - tr / n + t; p = p - p / n + pd; q = q - q / n + md; }
    const pdi = tr ? 100 * p / tr : 0, mdi = tr ? 100 * q / tr : 0, dx = pdi + mdi ? 100 * Math.abs(pdi - mdi) / (pdi + mdi) : 0;
    if (ad == null) { sum += dx; k++; if (k === n) ad = sum / n; } else ad = (ad * (n - 1) + dx) / n;
    if (i === c.length - 1) return { adx: ad == null ? null : round(ad, 1), pdi: round(pdi, 1), mdi: round(mdi, 1) };
  }
  return { adx: null, pdi: null, mdi: null };
}

// The chart reader's reading of a chart for a trade in direction side (+1 buy, -1 sell).
function reading(c, side) {
  const atr = chartread.atr(c), zz = chartread.zigzag(c, 1.5 * atr);
  const tr = chartread.trendOf(c, zz.pivots), wv = chartread.waveOf(c, zz, side), cd = chartread.candleOf(c);
  const wave = /wave 4/.test(wv.word) ? 4 : 2, dv = chartread.divergenceOf(c, zz, side, atr), fz = chartread.fibZoneOf(wave, wv.fib);
  const t = tr.s * side, dm = adxOf(c);
  const verdict = t <= -1 ? 'against' : t >= 1 && (wv.s === 1 || dv.s || fz.s) ? 'agrees' : 'mixed';
  return { trend: tr.word, t, wave: wv.word, w: wv.s, candle: cd.word, k: cd.s * side, rsi: dv.word, div: !!dv.s, fibz: fz.word, fibOk: !!fz.s && wv.s === 1,
    adx: dm.adx, dmi: dm.pdi == null ? null : side * (dm.pdi - dm.mdi) > 0, atr, verdict };
}

// ---- the client's record (learning) ----
function record(closed, setups) {
  const rs = closed.filter((x) => x.r != null);
  const g = (by, keyOf) => {
    const m = new Map();
    for (const x of rs) { const k = keyOf(x); if (k == null || k === '') continue; const a = m.get(k) || []; a.push(x.r); m.set(k, a); }
    return [...m.entries()].map(([key, v]) => ({ by, key, n: v.length, avgR: round(v.reduce((a, b) => a + b, 0) / v.length, 2), won: v.filter((r) => r > 0).length }));
  };
  const groups = [
    ...g('market', (x) => x.market), ...g('wave', (x) => (x.wave ? `wave ${x.wave}` : null)), ...g('chart', (x) => TFWORD[x.tf] && `${TFWORD[x.tf]} chart`),
    ...g('side', (x) => (x.direction === 'BUY' ? 'buys' : 'sells')), ...g('reader', (x) => x.verdict && `chart reader ${x.verdict === 'agrees' ? 'agreed' : x.verdict === 'against' ? 'was against' : 'was mixed'}`),
    ...g('fib', (x) => (x.fibOk == null ? null : x.fibOk ? 'pullback in the golden zone' : 'pullback outside the golden zone')),
    ...g('rr', (x) => (x.rr == null ? null : x.rr < 2 ? 'target under 1:2' : x.rr < 3 ? 'target 1:2 to 1:3' : 'target 1:3 or more')),
  ];
  const invalid = setups.filter((s) => s.status === 'invalidated').length;
  const notes = [];
  const solid = groups.filter((x) => x.n >= 3).sort((a, b) => b.avgR - a.avgR);
  if (solid.length) {
    const best = solid[0], worst = solid[solid.length - 1];
    notes.push(`Best so far: ${best.key} (${best.avgR >= 0 ? '+' : ''}${best.avgR}R on average over ${best.n} trades, ${best.won} won).`);
    if (worst !== best && worst.avgR < 0) notes.push(`Weakest: ${worst.key} (${worst.avgR}R over ${worst.n}).`);
  }
  const ag = groups.find((x) => x.by === 'reader' && /agreed/.test(x.key)), no = groups.filter((x) => x.by === 'reader' && !/agreed/.test(x.key));
  if (ag && no.length) notes.push(`When the chart reader agreed: ${ag.avgR >= 0 ? '+' : ''}${ag.avgR}R over ${ag.n}; when it did not: ${no.map((x) => `${x.avgR}R over ${x.n}`).join(', ')}.`);
  if (!rs.length) notes.push('No closed trades yet: the record starts with the first setup it trades.');
  return { n: rs.length, won: rs.filter((x) => x.r > 0).length, avgR: rs.length ? round(rs.reduce((a, x) => a + x.r, 0) / rs.length, 2) : null,
    totalR: round(rs.reduce((a, x) => a + x.r, 0), 2), invalidated: invalid, groups, notes };
}
function similar(rec, s) {
  const hit = (by, key) => rec.groups.find((x) => x.by === by && x.key === key);
  return [hit('market', s.market), s.wave ? hit('wave', `wave ${s.wave}`) : null, hit('chart', `${TFWORD[s.tf]} chart`)].filter(Boolean)
    .map((x) => `${x.key}: ${x.n} trade${x.n === 1 ? '' : 's'}, ${x.avgR >= 0 ? '+' : ''}${x.avgR}R on average`);
}

// ---- the second opinion ----
async function opinion(s, { fetchChart, nowMs, rec, equity, events }) {
  const side = s.direction === 'BUY' ? 1 : -1, mk = own.ALL[s.mk];
  const out = { at: iso(nowMs), checks: [] };
  let price = null;
  try {
    const { rows, price: p, xm: onXm, gap } = await candlesFor(mk, s.tf, fetchChart, nowMs);
    price = p;
    out.price = p;
    out.xm = onXm;
    if (gap) out.gap = gap;
    if (rows.length >= 45) out.reading = reading(rows, side);
    else out.none = `only ${rows.length} closed ${s.tf} candles at Yahoo`;
  } catch (e) { out.none = `no prices from Yahoo (${e.message})`; }
  const entry = s.entry_type === 'market' ? price : s.entry;
  const C = (ok, text) => out.checks.push({ ok, text });
  if (entry != null && s.sl != null) {
    const sd = side * (entry - s.sl);
    if (!(sd > 0)) C(false, `The stop is on the wrong side of the entry for a ${side > 0 ? 'buy' : 'sell'}.`);
    else {
      if (s.invalidation != null) {
        const beyond = side * (s.invalidation - s.sl) >= 0;
        C(beyond, beyond ? 'The stop is beyond your invalidation level: it is hit only once the count is wrong.'
          : `The stop is inside your count (${side > 0 ? 'above' : 'below'} the invalidation at ${s.invalidation}): a normal wiggle can stop you out before the count is proven wrong.`);
      }
      if (s.tp1 != null) {
        const rr = side * (s.tp1 - entry) / sd;
        out.rr = round(rr, 2);
        C(rr >= 2, rr > 0 ? `Take profit pays ${round(rr, 2)} times the stop distance${rr >= 2 ? ' (the rulebook asks for 1:2 or more).' : ': under the rulebook\'s 1:2.'}` : 'The take profit is on the wrong side of the entry.');
      }
      const dg = (INSTRUMENTS[mk.symbol] || {}).digits ?? 5, spread = spreadOf(mk, entry, dg), share = spread / sd;
      C(share <= 0.10, `XM's spread is about ${Math.round(share * 100)}% of the stop distance${share <= 0.10 ? '.' : ': the chart readers skip anything over 10% (it lost in every test).'}`);
      if (equity != null) C(null, `Risk: 1% of the assistant's $${Math.round(equity).toLocaleString('en-US')}, about $${Math.round(equity * RISK_PCT / 100)} if the stop is hit.`);
    }
  }
  const R = out.reading;
  if (R) {
    C(R.verdict === 'agrees' ? true : R.verdict === 'against' ? false : null, R.verdict === 'agrees' ? `The chart reader agrees: ${R.trend}, ${R.wave}.`
      : R.verdict === 'against' ? `The chart reader is against it: ${R.trend} on this chart.` : `The chart reader is not sure: ${R.trend}, ${R.wave}.`);
    if (R.div || R.fibOk) C(true, R.div ? R.rsi.replace(/^./, (x) => x.toUpperCase()) + '.' : `${R.fibz.replace(/^a /, 'A ')}.`);
  }
  if (events) {
    const N = newsFor(s.mk, events, nowMs, HOUR, 24 * HOUR), near = N.filter((e) => Math.abs(e.t - nowMs) <= HOUR);
    if (near.length) C(false, `Big news: ${newsList(near, nowMs)}. Prices jump around news and can hit a stop in the spike; KG stays aside around rate decisions and jobs reports.`);
    else if (N.length) C(null, `Big news in the next day: ${newsList(N.slice(0, 6), nowMs)}.`);
  }
  if (rec) { const sim = similar(rec, s); if (sim.length) C(null, `Your record: ${sim.join('; ')}.`); }
  return out;
}

// ---- storage ----
async function loadAll() {
  const [h, pos, closed, alerts, chat, rules, bal] = await Promise.all([db().hgetall(A.setups), db().hgetall(A.pos), db().lrange(A.closed, 0, KEEP_CLOSED - 1),
    db().lrange(A.alerts, 0, KEEP_ALERTS - 1), db().lrange(A.chat, 0, KEEP_CHAT - 1), db().get(A.rules), db().get(A.bal)]);
  return { setups: h ? Object.values(h).map(parse) : [], positions: pos ? Object.values(pos).map(parse) : [], closed: (closed || []).map(parse),
    alerts: (alerts || []).map(parse), chat: (chat || []).map(parse), rules: parse(rules) || [], balance: bal == null ? START_BALANCE : Number(bal) };
}
const saveSetup = (s) => db().hset(A.setups, { [s.id]: s });
async function alert(a, nowMs) {
  const rec = { id: `${nowMs.toString(36)}${Math.random().toString(36).slice(2, 5)}`, at: iso(nowMs), push: true, ...a };
  await db().lpush(A.alerts, rec);
  await db().ltrim(A.alerts, 0, KEEP_ALERTS - 1);
  if (rec.push) await db().set(A.pushAt, nowMs);
  return rec;
}
const event = (s, nowMs, text) => { s.events = [...(s.events || []), { at: iso(nowMs), text }].slice(-30); };

// ---- a new setup ----
async function addSetup(b, { fetchChart, nowMs = Date.now() } = {}) {
  const found = resolveMarket(b.market || b.symbol);
  if (!found) return { error: 'Pick one of the markets the chart readers know (gold, silver, Nasdaq, oil, Bitcoin, the indexes, big US stocks, currencies...).' };
  const direction = String(b.direction || '').toUpperCase();
  if (!['BUY', 'SELL'].includes(direction)) return { error: 'Buy or sell?' };
  const tf = TFS[b.tf] ? b.tf : 'H1';
  const entry_type = ENTRY_TYPES.includes(b.entry_type) ? b.entry_type : 'market';
  const f = { entry: num(b.entry), sl: num(b.sl), tp1: num(b.tp1), tp2: num(b.tp2), invalidation: num(b.invalidation), confirmation: num(b.confirmation) };
  if (Object.values(f).some((v) => Number.isNaN(v) || (v != null && v <= 0))) return { error: 'Prices must be positive numbers.' };
  if (f.sl == null) return { error: 'A stop-loss is needed: it decides the size (1% risk).' };
  if (entry_type !== 'market' && f.entry == null) return { error: 'Give the entry price (or choose "now").' };
  const side = direction === 'BUY' ? 1 : -1;
  if (f.entry != null && !(side * (f.entry - f.sl) > 0)) return { error: `For a ${side > 0 ? 'buy' : 'sell'} the stop must be ${side > 0 ? 'below' : 'above'} the entry.` };
  if (f.entry != null && f.tp1 != null && !(side * (f.tp1 - f.entry) > 0)) return { error: `For a ${side > 0 ? 'buy' : 'sell'} the take profit must be ${side > 0 ? 'above' : 'below'} the entry.` };
  const trailKind = TRAILS.includes(b.trail) ? b.trail : 'none', trailValue = num(b.trail_value);
  if ((trailKind === 'atr' || trailKind === 'distance') && !(trailValue > 0)) return { error: 'Give the trailing distance (average candles, or a price distance).' };
  const all = await loadAll();
  if (all.setups.filter((x) => ['watching', 'ready', 'open'].includes(x.status)).length >= MAX_SETUPS) return { error: `At most ${MAX_SETUPS} live setups.` };
  const media = (Array.isArray(b.media) ? b.media : String(b.media || '').split(/\s+/)).map((u) => clean(u, 300)).filter((u) => /^https:\/\//i.test(u)).slice(0, 6);
  const s = { id: newId(nowMs), created_at: iso(nowMs), status: 'watching', mk: found.mk, market: found.m.name, symbol: found.m.symbol, direction, tf, entry_type, ...f,
    trail: { kind: trailKind, value: trailKind === 'atr' || trailKind === 'distance' ? trailValue : null },
    wave: clean(b.wave, 12), fib: clean(b.fib, 300), notes: clean(b.notes, 1500), media, auto: !!b.auto,
    valid_until: iso(nowMs + Math.min(30 * 24, Math.max(1, Number(b.valid_hours) || 72)) * HOUR), from: clean(b.from, 40) || 'you', events: [] };
  const acct = { balance: all.balance, positions: all.positions };
  s.opinion = await opinion(s, { fetchChart, nowMs, rec: record(all.closed, all.setups), equity: experiment.accountNow(acct, {}).equity, events: await calendar(nowMs).catch(() => null) });
  // against the price now (9 Dec: a sell saved with its stop typed 3186.855 for 3816.855, then the same as a buy)
  const px = s.opinion.price;
  if (px > 0) {
    const where = `${found.m.name} is at ${px}${s.opinion.xm ? ' on XM' : ''}`;
    const far = [['entry', f.entry, 0.15], ['stop', f.sl, 0.15], ['invalidation', f.invalidation, 0.15], ['confirmation', f.confirmation, 0.15], ['take profit 1', f.tp1, 0.3]]
      .find(([, v, lim]) => v != null && Math.abs(v / px - 1) > lim);
    if (far) return { error: `The ${far[0]} (${far[1]}) is ${Math.round(Math.abs(far[1] / px - 1) * 100)}% away from the price: ${where}. Is it a typo?` };
    if (entry_type === 'market' && !(side * (px - f.sl) > 0)) return { error: `For a ${side > 0 ? 'buy' : 'sell'} now the stop must be ${side > 0 ? 'below' : 'above'} the price: ${where}. Check the stop, and buy or sell.` };
    if (entry_type === 'market' && f.tp1 != null && !(side * (f.tp1 - px) > 0)) return { error: `For a ${side > 0 ? 'buy' : 'sell'} now the take profit must be ${side > 0 ? 'above' : 'below'} the price: ${where}.` };
  }
  event(s, nowMs, `Saved. ${entry_type === 'market' ? 'Waiting for your "Trade it".' : `Watching for the entry at ${s.entry}.`}`);
  await saveSetup(s);
  return { setup: s };
}

// ---- trades on its own paper account ----
async function openTrade(s, price, { nowMs, fetchChart, onXm }) {
  const all = await loadAll();
  await db().set(A.bal, START_BALANCE, { nx: true });
  const side = s.direction === 'BUY' ? 1 : -1, mk = own.ALL[s.mk];
  if (s.sl == null || !(side * (price - s.sl) > 0)) return { error: `The price (${price}) is already past the stop (${s.sl}).` };
  if (s.invalidation != null && !(side * (price - s.invalidation) > 0)) return { error: `The price (${price}) is already past the invalidation (${s.invalidation}): the count is wrong.` };
  let sym = mk.symbol;
  try { const r = await registry.ensure(mk.symbol, { ref: price }); if (r && r.symbol) sym = r.symbol; } catch (e) { /* sizeCore says so */ }
  const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, spread = spreadOf(mk, price, dg);
  const acct = { balance: all.balance, positions: all.positions };
  const size = experiment.sizeCore(acct, {}, { sym, label: mk.name, direction: s.direction, en: price, sl: s.sl, tp: s.tp1, spread, sellSpreadInRisk: false }, new Date(nowMs));
  if (!size.ok) return { error: size.why };
  let atr = null;
  if (s.trail.kind === 'atr') { try { const { rows } = await candlesFor(mk, s.tf, fetchChart, nowMs); atr = chartread.atr(rows); } catch (e) { atr = null; } }
  if (s.trail.kind === 'atr' && !(atr > 0)) return { error: 'No average candle size for the trailing stop (no prices from Yahoo).' };
  const R = s.opinion && s.opinion.reading;
  const p = { id: `as-${s.id}`, setup: s.id, symbol: sym, market: mk.name, mk: s.mk, yahoo: mk.yahoo, direction: s.direction, volume: size.volume,
    entry: round(size.fill, dg), sl: s.sl, tp: s.tp1, spread, risk_amount: round(size.riskAmount, 2), opened_at: iso(nowMs), tf: s.tf,
    trail: { kind: s.trail.kind, value: s.trail.value, sl0: s.sl, atr: atr ? Number(atr.toPrecision(8)) : null }, wave: s.wave || null,
    verdict: R ? R.verdict : null, fibOk: R ? R.fibOk : null, rr: s.opinion ? s.opinion.rr ?? null : null, invalidation: s.invalidation, prices: onXm ? 'XM' : 'Yahoo' };
  await db().hset(A.pos, { [p.id]: p });
  return { position: p };
}
// The exit of an open trade, on Yahoo's hourly bars, then five-minute bars: stop first, then take profit; the trailing
// stop moves from +1R (break-even: to the entry after the spread; x candles: at each hourly close, behind the best price;
// a distance: on every bar). Returns { exit } or { sl }.
function walk(p, px, nowMs) {
  const openMs = Date.parse(p.opened_at), side = p.direction === 'BUY' ? 1 : -1, sp = p.spread || 0;
  const fineFrom = px.five.length ? px.five[0][0] : Infinity;
  const bars = [...px.hourly.filter((b) => b[0] >= openMs && b[0] + HOUR <= fineFrom).map((b) => [b[0], b[2], b[3], b[4], HOUR]),
    ...px.five.filter((b) => b[0] >= openMs).map((b) => [b[0], b[2], b[3], b[4], 300000])];
  const close = (price, reason, at) => ({ exit: { price: side < 0 ? round(price + sp, 6) : price, reason, at: Math.min(at, nowMs) } });
  const tr = p.trail || { kind: 'none' }, sl0 = tr.sl0 != null ? tr.sl0 : p.sl, sd = Math.abs(p.entry - sl0), beAt = side > 0 ? p.entry : round(p.entry - sp, 10);
  let stop = sl0, best = p.entry;
  for (const [t, h, l, , len] of bars) {
    if (side > 0 ? l <= stop : h >= stop) return close(stop, stop === sl0 ? 'stop-loss' : stop === beAt ? 'break-even' : 'trailing-stop', t + len);
    if (p.tp != null && (side > 0 ? h >= p.tp : l <= p.tp)) return close(p.tp, 'take-profit', t + len);
    best = side > 0 ? Math.max(best, h) : Math.min(best, l);
    if (tr.kind === 'none' || side * (best - p.entry) < sd) continue;
    let v = null;
    if (tr.kind === 'breakeven') v = beAt;
    else if (tr.kind === 'distance') v = best - side * tr.value;
    else if (tr.kind === 'atr' && (t + len) % HOUR === 0) v = best - side * tr.value * tr.atr;
    if (v != null) { v = Number(v.toPrecision(8)); stop = side > 0 ? Math.max(stop, v) : Math.min(stop, v); }
  }
  return { sl: stop };
}
async function closeTrade(p, ex, all) {
  if (!(await db().hdel(A.pos, p.id))) return null;
  let profit = 0;
  try { profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, ex.price), 2); } catch (e) { profit = 0; }
  const bal = await db().incrbyfloat(A.bal, profit);
  const rec = { ...p, exit: ex.price, pnl: profit, reason: ex.reason, r: p.risk_amount ? round(profit / p.risk_amount, 2) : null, closed_at: iso(ex.at), balance_after: round(Number(bal), 2) };
  await db().lpush(A.closed, rec);
  await db().ltrim(A.closed, 0, KEEP_CLOSED - 1);
  if (all) all.closed.unshift(rec);
  return rec;
}
const ENDS = { 'stop-loss': 'hit its stop', 'take-profit': 'reached its take profit', 'trailing-stop': 'closed by its trailing stop', 'break-even': 'came back to break-even', manual: 'closed by you' };
const money = (v) => `${v >= 0 ? '+' : '−'}$${Math.abs(v).toFixed(2)}`;

// ---- actions from the page ----
async function act({ id, act: what }, { fetchChart, nowMs = Date.now() } = {}) {
  const all = await loadAll();
  const s = all.setups.find((x) => x.id === id);
  if (!s) return { error: 'No such setup.' };
  if (what === 'cancel') {
    if (!['watching', 'ready'].includes(s.status)) return { error: `It is ${s.status}.` };
    s.status = 'cancelled'; event(s, nowMs, 'Cancelled by you.'); await saveSetup(s); return { setup: s };
  }
  if (what === 'recheck') {
    s.opinion = await opinion(s, { fetchChart, nowMs, rec: record(all.closed, all.setups), equity: experiment.accountNow({ balance: all.balance, positions: all.positions }, {}).equity,
      events: await calendar(nowMs).catch(() => null) });
    await saveSetup(s); return { setup: s };
  }
  if (what === 'auto') { s.auto = !s.auto; event(s, nowMs, s.auto ? 'It may now trade this by itself when the entry is reached.' : 'It will ask before trading this.'); await saveSetup(s); return { setup: s }; }
  if (what === 'trade') {
    if (!['watching', 'ready'].includes(s.status)) return { error: `It is ${s.status}.` };
    let price, onXm = false;
    try { const c = await candlesFor(own.ALL[s.mk], 'M15', fetchChart, nowMs); price = c.price; onXm = c.xm; } catch (e) { return { error: `No price from Yahoo (${e.message}).` }; }
    const out = await openTrade(s, price, { nowMs, fetchChart, onXm });
    if (out.error) return out;
    s.status = 'open'; s.position = out.position.id; event(s, nowMs, `Traded at ${out.position.entry} on your OK (risk $${out.position.risk_amount}).`);
    await saveSetup(s);
    await alert({ kind: 'opened', setup: s.id, text: `${s.direction === 'BUY' ? 'Bought' : 'Sold'} ${s.market} at ${out.position.entry} (stop ${s.sl}${s.tp1 ? `, target ${s.tp1}` : ''})`, push: false }, nowMs);
    return { setup: s, position: out.position };
  }
  if (what === 'close') {
    const p = all.positions.find((x) => x.setup === s.id);
    if (!p) return { error: 'No open trade.' };
    let price;
    try { price = (await candlesFor(own.ALL[s.mk], 'M15', fetchChart, nowMs)).price; } catch (e) { return { error: `No price from Yahoo (${e.message}).` }; }
    const rec = await closeTrade(p, { price: p.direction === 'SELL' ? round(price + (p.spread || 0), 6) : price, reason: 'manual', at: nowMs }, all);
    if (!rec) return { error: 'Already closed.' };
    s.status = 'closed'; s.result = { pnl: rec.pnl, r: rec.r, reason: 'manual', at: rec.closed_at }; event(s, nowMs, `Closed by you at ${rec.exit}: ${money(rec.pnl)}.`);
    await saveSetup(s); return { setup: s, closed: rec };
  }
  return { error: 'Unknown action.' };
}

// KG's confirmation and red flag, for a setup still waiting or with its trade open: the confirmation level taken (any
// five-minute bar since the last check), then an hourly candle closing back through it = a red flag ("we don't want to
// see the 44.9 taken again ... this might turn into a red flag": it can still be an expanding flat). Alerts once each.
async function countWatch(s, P, say, nowMs) {
  if (s.confirmation == null) return false;
  const side = s.direction === 'BUY' ? 1 : -1, from = Date.parse(s.checked_at || s.created_at);
  let changed = false;
  if (!s.confirmed) {
    const b = P.five.find((x) => x[0] + 300000 > from && side * ((side > 0 ? x[2] : x[3]) - s.confirmation) >= 0);
    if (b) {
      s.confirmed = iso(nowMs); s.confirmed_bar = b[0]; changed = true;
      event(s, nowMs, `Confirmation: the price took ${s.confirmation}.`);
      await say({ kind: 'confirmed', setup: s.id, text: `Confirmation: ${s.market} took ${s.confirmation}, your ${side > 0 ? 'buy' : 'sell'} count is confirmed` });
    }
  }
  if (s.confirmed_bar && !s.red_flag) {
    const hit = P.hourly.find((x) => x[0] + HOUR > s.confirmed_bar + 300000 && x[0] + HOUR <= nowMs && side * (x[4] - s.confirmation) < 0);
    if (hit) {
      s.red_flag = iso(hit[0] + HOUR); changed = true;
      event(s, nowMs, `Red flag: an hourly candle closed back ${side > 0 ? 'below' : 'above'} the confirmation (${s.confirmation}).`);
      await say({ kind: 'redflag', setup: s.id, text: `Red flag: ${s.market} closed back ${side > 0 ? 'below' : 'above'} ${s.confirmation} after confirming your ${side > 0 ? 'buy' : 'sell'} count. It can still be an expanding flat: be careful.` });
    }
  }
  return changed;
}

// ---- every 15 minutes: watch the setups, run the trades, and pass on the chart readers' setups ----
async function check({ fetchChart, nowMs = Date.now() } = {}) {
  if (!(await db().set(A.lock, 1, { nx: true, ex: 120 }))) return { skipped: true };
  const out = { alerts: 0, opened: 0, closed: 0 };
  try {
    const all = await loadAll();
    const live = all.setups.filter((s) => ['watching', 'ready', 'open'].includes(s.status));
    const fc = fetchChart || market.fetchChart;
    const mkts = [...new Set([...live.map((s) => s.mk), ...all.positions.map((p) => p.mk)])].filter((k) => own.ALL[k]);
    const px = {};
    await Promise.all(mkts.map(async (k) => {
      try {
        const [h, f] = await Promise.all([fc(own.ALL[k].yahoo, '60m', '1mo'), fc(own.ALL[k].yahoo, '5m', '5d')]);
        const rows = (r, len) => r.candles.filter((b) => b.t + len <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
        const yp = Number.isFinite(f.price) ? f.price : null, { gap, xm: onXm } = await gapFor(k, f, nowMs, yp), dg = dgOf(own.ALL[k], yp || 1);
        px[k] = { hourly: shift(rows(h, HOUR), gap, dg), five: shift(rows(f, 300000), gap, dg), price: yp == null ? null : gap ? round(yp + gap, dg) : yp, xm: onXm };
      } catch (e) { px[k] = null; }
    }));
    const say = async (a) => { out.alerts++; return alert(a, nowMs); };
    // 1. open trades
    const marks = {};
    for (const p of all.positions) {
      const P = px[p.mk]; if (!P) continue;
      if (P.price != null) marks[p.id] = P.price;
      const s = all.setups.find((x) => x.id === p.setup);
      const w = walk(p, P, nowMs);
      if (w.exit) {
        const rec = await closeTrade(p, w.exit, all);
        if (!rec) continue;
        out.closed++;
        if (s) { s.status = 'closed'; s.result = { pnl: rec.pnl, r: rec.r, reason: rec.reason, at: rec.closed_at }; event(s, nowMs, `${ENDS[rec.reason] || rec.reason} at ${rec.exit}: ${money(rec.pnl)}.`); await saveSetup(s); }
        await say({ kind: 'closed', setup: p.setup, text: `${p.market} ${p.direction === 'BUY' ? 'buy' : 'sell'} ${ENDS[rec.reason] || rec.reason} at ${rec.exit}: ${money(rec.pnl)} (${rec.r >= 0 ? '+' : ''}${rec.r}R)` });
      } else if (w.sl !== p.sl) {
        const moved = { ...p, sl: w.sl };
        await db().hset(A.pos, { [p.id]: moved });
        const be = p.direction === 'BUY' ? p.entry : round(p.entry - (p.spread || 0), 10);
        await say({ kind: 'trail', setup: p.setup, text: `${p.market}: the stop moved to ${w.sl}${w.sl === be ? ' (break-even)' : ''}. Move it on MT5 too if you mirror it.` });
      }
      // the count's invalidation while the trade is open (the stop may sit further away)
      if (!w.exit && s && s.invalidation != null && !s.inv_alerted && P.price != null && (p.direction === 'BUY' ? P.price <= s.invalidation : P.price >= s.invalidation)) {
        s.inv_alerted = true; event(s, nowMs, `The price crossed the invalidation (${s.invalidation}) while the trade is open.`); await saveSetup(s);
        await say({ kind: 'invalidated', setup: s.id, text: `EWP invalidated: ${s.market} crossed ${s.invalidation} while your ${s.direction === 'BUY' ? 'buy' : 'sell'} is open (stop ${p.sl})` });
      }
      if (!w.exit && s) { await countWatch(s, P, say, nowMs); s.checked_at = iso(nowMs); await saveSetup(s); }
    }
    // 2. setups waiting for their entry or their OK
    for (const s of live.filter((x) => ['watching', 'ready'].includes(x.status))) {
      const P = px[s.mk]; if (!P) continue;
      const side = s.direction === 'BUY' ? 1 : -1, from = Date.parse(s.checked_at || s.created_at);
      const bars = P.five.filter((b) => b[0] + 300000 > from);
      let done = false;
      for (const [, , h, l] of bars) {
        const worst = side > 0 ? l : h, bestX = side > 0 ? h : l;
        if (s.invalidation != null && side * (worst - s.invalidation) <= 0) {
          s.status = 'invalidated'; event(s, nowMs, `Invalidated: the price reached ${s.invalidation}.`);
          await say({ kind: 'invalidated', setup: s.id, text: `EWP invalidated: ${s.market} reached ${s.invalidation}, your ${s.wave ? `wave ${s.wave} ` : ''}${side > 0 ? 'buy' : 'sell'} count is wrong. Nothing was traded.` });
          done = true; break;
        }
        if (s.status === 'watching' && s.entry_type !== 'market' && s.entry != null) {
          const hit = s.entry_type === 'limit' ? side * (worst - s.entry) <= 0 : side * (bestX - s.entry) >= 0;
          if (hit) { s.status = 'ready'; s.ready_at = iso(nowMs); event(s, nowMs, `The entry (${s.entry}) was reached.`); }
        }
      }
      if (!done) await countWatch(s, P, say, nowMs);
      if (!done && s.status === 'watching' && s.entry_type === 'market' && s.auto) s.status = 'ready';
      if (!done && s.status === 'ready') {
        if (s.auto) {
          const res = await openTrade(s, P.price, { nowMs, fetchChart, onXm: P.xm });
          if (res.error) { s.status = 'watching'; event(s, nowMs, `Could not trade it: ${res.error}`); await say({ kind: 'info', setup: s.id, text: `${s.market}: entry reached but not traded: ${res.error}` }); }
          else { s.status = 'open'; s.position = res.position.id; out.opened++; event(s, nowMs, `Traded by itself at ${res.position.entry} (you allowed it).`);
            await say({ kind: 'opened', setup: s.id, text: `${side > 0 ? 'Bought' : 'Sold'} ${s.market} at ${res.position.entry} by itself, as you allowed (stop ${s.sl}${s.tp1 ? `, target ${s.tp1}` : ''})` }); }
        } else if (!s.ready_alerted) {
          s.ready_alerted = iso(nowMs);
          await say({ kind: 'entry', setup: s.id, text: `Entry reached: ${s.market} ${side > 0 ? 'buy' : 'sell'} at ${s.entry} (stop ${s.sl}). Open the assistant and tap "Trade it" if you agree.` });
        }
      }
      if (!done && ['watching', 'ready'].includes(s.status) && Date.parse(s.valid_until) <= nowMs) {
        s.status = 'expired'; event(s, nowMs, 'Expired without a trade.');
        await say({ kind: 'expired', setup: s.id, text: `${s.market} setup expired without a trade`, push: false });
      }
      s.checked_at = iso(nowMs);
      await saveSetup(s);
    }
    // 3. the chart readers' own new setups: potential setups for the client
    const since = Number((await db().get(A.seen)) || 0) || nowMs - 30 * 60000;
    const [p1, p2] = await Promise.all([db().hgetall(experiment.X.pos('ta')), db().hgetall(experiment.X.pos('ta41'))]);
    const fresh = [...Object.values(p1 || {}).map(parse).map((p) => ({ ...p, bot: 'ta' })), ...Object.values(p2 || {}).map(parse).map((p) => ({ ...p, bot: 'ta41' }))]
      .filter((p) => p.own && Date.parse(p.opened_at) > since && Date.parse(p.opened_at) <= nowMs);
    const seenKey = new Set();
    for (const p of fresh) {
      const k = `${p.own.mk}|${p.tf}|${p.direction}`;
      if (seenKey.has(k)) continue;           // version 1 and 2 often take the same one
      seenKey.add(k);
      // the chart readers work on Yahoo's prices: their levels are passed on in XM's
      const L = p.levels || {}, m = own.ALL[p.own.mk];
      let gap = 0;
      if (m) { let y = null; try { y = await fc(m.yahoo, '5m', '1d'); } catch (e) { y = null; } gap = (await gapFor(p.own.mk, y, nowMs, p.entry)).gap; }
      const dg = m ? dgOf(m, p.entry) : 5, mv = (v) => (v == null ? null : gap ? round(v + gap, dg) : v);
      await say({ kind: 'reader', text: `Chart reader setup: ${p.direction === 'BUY' ? 'buy' : 'sell'} ${p.market} on the ${p.tf} chart (wave ${p.own.wave}) at ${mv(p.entry)}, stop ${mv(p.sl)}${L.invalid != null ? `, invalidation ${mv(L.invalid)}, confirmation ${mv(L.confirm)}` : ''}${gap ? ' (XM prices)' : ''}`,
        data: { market: p.own.mk, direction: p.direction, tf: p.tf, entry: mv(p.entry), sl: mv(p.sl), wave: String(p.own.wave || ''), invalidation: mv(L.invalid ?? null), confirmation: mv(L.confirm ?? null),
          tp1: mv(L.target ?? null), bot: p.bot, ...(gap ? { gap } : {}) } });
    }
    await db().set(A.seen, nowMs);
    // 4. big news in the next 40 minutes on a market with a live setup or an open trade: one alert per release
    const events = await calendar(nowMs).catch(() => []);
    const liveMk = new Set(all.setups.filter((s) => ['watching', 'ready', 'open'].includes(s.status)).map((s) => s.mk));
    const seenNews = parse(await db().get(A.news)) || [], due = new Map();
    for (const k of liveMk) {
      for (const e of newsFor(k, events, nowMs, 0, 40 * 60000)) {
        const id = `${e.t}|${e.cur}`;
        if (seenNews.includes(id)) continue;
        const x = due.get(id) || { evs: [], mk: new Set() };
        if (!x.evs.some((v) => v.title === e.title)) x.evs.push(e);
        x.mk.add(k); due.set(id, x);
      }
    }
    for (const x of due.values()) {
      const names = [...x.mk].map((k) => own.ALL[k].name), open = all.setups.some((s) => s.status === 'open' && x.mk.has(s.mk));
      await say({ kind: 'news', text: `Big news: ${newsList(x.evs, nowMs)}. You have ${open ? 'a trade open' : 'a setup'} on ${names.join(' and ')}: prices can jump and hit stops in the spike.` });
    }
    if (due.size) await db().set(A.news, [...seenNews, ...due.keys()].slice(-100));
    // 5. XM's gap kept fresh on the main markets, so a first chart or setup there is not on one late Yahoo price
    await Promise.all(WARM.filter((k) => !px[k] && own.ALL[k]).map(async (k) => {
      try { const y = await fc(own.ALL[k].yahoo, '5m', '1d'); await gapFor(k, y, nowMs, y.price); } catch (e) { /* the next check */ }
    }));
    await db().set(A.marks, marks);
  } finally { await db().del(A.lock); }
  return out;
}

// ---- the page ----
async function state({ nowMs = Date.now() } = {}) {
  const all = await loadAll();
  const acct = { balance: all.balance, positions: all.positions }, marks = parse(await db().get(A.marks)) || {};
  const now = experiment.accountNow(acct, marks);
  all.positions = all.positions.map((p) => ({ ...p, mark: marks[p.id] ?? null }));
  return { setups: all.setups.sort((a, b) => b.created_at.localeCompare(a.created_at)), alerts: all.alerts.slice(0, 60), chat: all.chat.slice().reverse(),
    rules: all.rules, account: { start: START_BALANCE, balance: round(all.balance, 2), equity: round(now.equity, 2), open: all.positions, closed: all.closed.slice(0, 50) },
    record: record(all.closed, all.setups), at: iso(nowMs),
    markets: Object.entries(own.ALL).map(([k, m]) => ({ k, name: m.name, group: m.group })) };
}
async function setRules({ add, remove }) {
  const rules = parse(await db().get(A.rules)) || [];
  if (add) { const t = clean(add, 300); if (t && rules.length < 50) rules.push({ text: t, at: new Date().toISOString() }); }
  if (remove != null) rules.splice(Number(remove), 1);
  await db().set(A.rules, rules);
  return { rules };
}

// ---- chat: the free AI writer with the client's context ----
const METHOD = `How the experiment trades (tested, per $10 at risk after XM's spread):
- Elliott (Frost & Prechter): wave 2 never goes past the start of wave 1; wave 3 is never the shortest; wave 4 never enters wave 1's range. Wave 2 usually retraces 50-61.8% (sharp), wave 4 about 38.2% (sideways): alternation. Corrections are never fives. Keep a preferred and an alternate count; the pattern gives the stop.
- KG Trading: every count has an invalidation level (the stop goes just beyond it) and a confirmation level (the high/low of the last move taken again, or the 1:1). Five waves up, three down, then the high taken = signal of strength. Probabilities in 5% steps: +10% when the confirmation is taken, +5% when the 1:1 is reached, 70% once it breaks decisively; 50/50 once an invalidation is taken, and back to 50/50 (wait, take neither side) when a new low comes right after nearly confirming. After a confirmation, the price taking the confirmation level back is a red flag (it can be an expanding flat). A wave 2 that lasts much longer than a fast wave 1 lowers the odds; a double 4-5 after a double 1-2 is what separates an impulse from a zigzag. Wave-2 boxes 0.5-0.618 (0.786 limit), wave 4 0.382 and the previous fourth, wave 5 = wave 1, zigzag C = A then 1.236/1.382. Stay aside around rate decisions and jobs reports. Lock profits.
- Wilder: ADX/ADXR, DMI, Parabolic SAR, the Volatility System (best close -/+ 3 x ATR(7), on closes), RSI 70/30 and divergence.
- What the chart readers' tests kept: daily and 4-hour trends agreeing, a wave 2/4 pullback, RSI divergence or the golden zone, XM's spread under 10% of the stop; version 1 exits on Wilder's volatility stop, version 2 trails 1.5 average candles with a break-even lock at +1R. Dropped (did worse): ADX/ADXR and DMI filters, Parabolic SAR, taking profit at the Elliott target or the 1:1, entering only on the confirmation break, the news-day rule.
- The rulebook: 1% risk per trade, target 1 at least 1:2 against the stop.`;
const imgOf = (u) => {
  const tv = /tradingview\.com\/x\/([A-Za-z0-9]{6,12})/.exec(u);
  if (tv) return `https://s3.tradingview.com/snapshots/${tv[1][0].toLowerCase()}/${tv[1]}.png`;
  return /^https:\/\/\S+\.(png|jpe?g|webp)(\?\S*)?$/i.test(u) ? u : null;
};
// The wave levels of a chart's last finished swing (the same swings the chat is given): where a wave 2 of it would be
// wrong, its usual zone (50-61.8%) and the price that confirms wave 3.
function waveLevels(c, dg) {
  if (!c || c.length < 20) return null;
  const zz = chartread.zigzag(c, 1.5 * chartread.atr(c)), P = zz.pivots;
  if (P.length < 2) return null;
  const a = P[P.length - 2], b = P[P.length - 1], lvl = (x) => round(b.p - (b.p - a.p) * x, dg);
  return { up: b.p > a.p, inval: round(a.p, dg), confirm: round(b.p, dg), zone: [lvl(0.5), lvl(0.618)].sort((x, y) => x - y) };
}

// ---- charts on the page (10 Dec, the client: "a chart shows in setup and user adjust himself, same in chat it shows a
// chart to support its answer"): the candles in XM's prices and the swings; the page draws them (Lightweight Charts) ----
async function chartData({ market: mkt, tf }, { fetchChart, nowMs = Date.now() } = {}) {
  const found = resolveMarket(mkt);
  if (!found) return { error: 'Unknown market.' };
  const T = TFS[tf] ? tf : 'H1';
  let c;
  try { c = await candlesFor(found.m, T, fetchChart, nowMs); } catch (e) { return { error: `No prices from Yahoo (${e.message}).` }; }
  const dg = dgOf(found.m, c.price || 1);
  const piv = c.rows.length >= 20 ? chartread.zigzag(c.rows, 1.5 * chartread.atr(c.rows)).pivots.slice(-10) : [];
  return { mk: found.mk, name: found.m.name, symbol: found.m.symbol, tf: T, digits: dg, price: c.price, xm: !!c.xm, gap: c.gap || 0, at: iso(nowMs),
    rows: c.rows, pivots: piv.map((p) => ({ t: c.rows[p.i][0], p: round(p.p, dg), type: p.type })) };
}

// The levels under a chat answer: the writer ends its answer with "CHART: 1-hour | invalidation 3713.7 | wave 2 zone
// 3767.6-3784.3 | ..." (the line is taken out of the text); without one, the swing's wave levels. Plus the client's trade
// and setup lines on that market. Levels further than 20% from the price are dropped (a misread number).
const TFWORDS = { '15-minute': 'M15', '15m': 'M15', m15: 'M15', '1-hour': 'H1', '1h': 'H1', h1: 'H1', hourly: 'H1', '4-hour': 'H4', '4h': 'H4', h4: 'H4', daily: 'D1', d1: 'D1', '1d': 'D1' };
const kindOf = (label) => (/stop/i.test(label) ? 'stop' : /invalid|wrong/i.test(label) ? 'inval' : /confirm/i.test(label) ? 'confirm' : /target|take profit|\btp/i.test(label) ? 'tp' : /entry|entered|sold|bought/i.test(label) ? 'entry' : 'level');
const numOf = (s) => Number(String(s).replace(/,/g, ''));
function chartLine(answer) {
  const m = /^[ \t>*_-]*CHART:?\**[ \t]*(.+)$/im.exec(answer || '');
  if (!m) return { text: answer, tf: null, levels: [], zones: [] };
  const text = answer.replace(m[0], '').replace(/\n{3,}/g, '\n\n').trim();
  let tf = null; const levels = [], zones = [];
  for (const part of m[1].replace(/\*+/g, '').split('|').map((x) => x.trim()).filter(Boolean)) {
    const t = TFWORDS[part.toLowerCase().replace(/\s+chart$/, '').replace(/\s+/g, '-')];
    if (t) { tf = t; continue; }
    const z = /^(.*?)[\s:=]*([\d,]*\.?\d+)\s*(?:-|–|to)\s*([\d,]*\.?\d+)\s*$/i.exec(part);
    if (z && clean(z[1], 40)) { const lo = Math.min(numOf(z[2]), numOf(z[3])), hi = Math.max(numOf(z[2]), numOf(z[3])); if (lo > 0) zones.push({ label: clean(z[1], 40), lo, hi }); continue; }
    const one = /^(.*?)[\s:=]*([\d,]*\.?\d+)\s*$/.exec(part);
    if (one && clean(one[1], 40) && numOf(one[2]) > 0) levels.push({ label: clean(one[1], 40), price: numOf(one[2]), kind: kindOf(one[1]) });
  }
  return { text, tf, levels: levels.slice(0, 8), zones: zones.slice(0, 3) };
}
function replyChart(f, ctx, drawn, all) {
  const price = ctx && ctx.price;
  if (!(price > 0)) return null;
  const near = (v) => v > 0 && Math.abs(v / price - 1) <= 0.2;
  let levels = drawn.levels.filter((l) => near(l.price)), zones = drawn.zones.filter((z) => near(z.lo) && near(z.hi));
  const from = levels.length || zones.length ? 'answer' : 'swings';
  if (from === 'swings' && ctx.wave) {
    const w = ctx.wave;
    levels = [{ label: `a wave 2 is wrong ${w.up ? 'below' : 'above'}`, price: w.inval, kind: 'inval' }, { label: 'wave 3 confirmed past', price: w.confirm, kind: 'confirm' }];
    zones = [{ label: 'usual wave 2 zone', lo: w.zone[0], hi: w.zone[1] }];
  }
  const mine = [];
  for (const p of all.positions.filter((x) => x.mk === f.mk)) {
    mine.push({ label: `your ${p.direction === 'BUY' ? 'buy' : 'sell'}`, price: p.entry, kind: 'entry' }, { label: 'your stop', price: p.sl, kind: 'stop' });
    if (p.tp != null) mine.push({ label: 'your take profit', price: p.tp, kind: 'tp' });
  }
  const s = all.setups.find((x) => x.mk === f.mk && ['watching', 'ready'].includes(x.status));
  if (s && !mine.length) {
    if (s.entry != null) mine.push({ label: 'your entry', price: s.entry, kind: 'entry' });
    mine.push({ label: 'your stop', price: s.sl, kind: 'stop' });
    if (s.invalidation != null) mine.push({ label: 'your invalidation', price: s.invalidation, kind: 'inval' });
    if (s.confirmation != null) mine.push({ label: 'your confirmation', price: s.confirmation, kind: 'confirm' });
  }
  for (const l of mine.filter((x) => near(x.price))) if (!levels.some((x) => Math.abs(x.price - l.price) <= price * 1e-5)) levels.push(l);
  return { mk: f.mk, tf: drawn.tf || 'H1', levels: levels.slice(0, 10), zones, from };
}

// ---- links the client pastes (10 Dec): a TradingView snapshot (/x/ID: the picture, and the symbol from its page), an
// idea (/chart/SYMBOL/ID-title: the picture, its title and the author's words), a saved chart layout (private to its
// owner: nothing to read), or a picture. Only TradingView's pages are fetched (no other address: nothing internal can be
// reached through the chat). Pollinations' free model no longer reads pictures (10 Dec: "This model does not support image
// input"), so the symbol and the words carry it, plus the assistant's own chart of that market; a model that reads
// pictures can be set with ASSISTANT_VISION_MODEL (and POLLINATIONS_TOKEN). ----
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const TV = /^https:\/\/(?:[a-z]{2,3}\.|www\.)?tradingview\.com\//i;
const unent = (s) => String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function metaOf(html, p) {
  const a = new RegExp(`<meta[^>]+(?:property|name)=["']${p}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html)
    || new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${p}["']`, 'i').exec(html);
  return a ? unent(a[1]) : null;
}
async function readLink(u) {
  const out = { url: u, image: imgOf(u), kind: 'picture' };
  if (!TV.test(u)) return out.image ? out : { url: u, kind: 'page' };
  out.kind = /\/x\/[A-Za-z0-9]{6,12}/.test(u) ? 'snapshot' : /\/chart\/[^/]+\/[A-Za-z0-9]{8}-/.test(u) ? 'idea' : /\/chart\//.test(u) ? 'layout' : 'page';
  if (out.kind !== 'layout') {
    try {
      const r = await io.fetch(u, { headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html' }, signal: AbortSignal.timeout(6000) });
      if (r.ok && TV.test(r.url || u)) {
        const html = (await r.text()).slice(0, 600000);
        out.title = clean(metaOf(html, 'og:title') || unent((/<title>([^<]*)<\/title>/i.exec(html) || [])[1]), 200) || null;
        out.words = clean(metaOf(html, 'og:description') || metaOf(html, 'description'), 600) || null;
        const og = metaOf(html, 'og:image');
        if (!out.image && og && /^https:\/\/s3\.tradingview\.com\//i.test(og)) out.image = og;
      }
    } catch (e) { /* the link itself only */ }
  }
  const sym = (/\/chart\/([A-Za-z0-9.!_]{2,20})\/[A-Za-z0-9]{8}-/.exec(u) || [])[1] || (/\b[A-Z0-9_]+:([A-Z0-9.!_]{2,20})\b/.exec(out.title || '') || [])[1];
  const f = sym ? resolveMarket(sym) : null;
  if (sym) out.symbol = sym;
  if (f) out.mk = f.mk;
  return out;
}
function linkWords(l) {
  const mk = l.mk ? ` (${own.ALL[l.mk].name}: its live chart is under "The charts now")` : '';
  if (l.kind === 'snapshot') return `a TradingView snapshot${l.symbol ? ` of ${l.symbol}` : ''}${mk}${l.title ? `, "${l.title}"` : ''}`;
  if (l.kind === 'idea') return `a TradingView idea${l.symbol ? ` on ${l.symbol}` : ''}${mk}: "${l.title || l.url}"${l.words ? `. The author writes: ${l.words}` : ''}`;
  if (l.kind === 'layout') return 'a saved TradingView chart layout: only its owner can open it, so ask for a snapshot link instead (the camera icon, then "Copy link")';
  if (l.kind === 'picture') return 'a picture';
  return `a web page (${l.url}) that you cannot open`;
}

// What the chat knows about one market: the price on XM, the chart reader's reading and the swings on the 1-hour and
// 4-hour charts, the client's open trade (live profit or loss) and setups there, its last closed trades, and the news.
async function marketContext(f, { fetchChart, nowMs, all, events }) {
  let h1;
  try { h1 = await candlesFor(f.m, 'H1', fetchChart, nowMs); } catch (e) { return { text: `${f.m.name}: no prices right now (${e.message}).`, price: null }; }
  const price = h1.price, dg = dgOf(f.m, price || 1), out = [];
  out.push(`${f.m.name} (XM symbol ${f.m.symbol}): price now ${price}, ${h1.xm ? `in XM's prices (Yahoo's ${f.m.yahoo} chart moved by ${h1.gap} to match XM)` : `in Yahoo's prices (${f.m.yahoo}; XM's own price is not available yet)`}.`);
  if (h1.rows.length >= 45) {
    const b = reading(h1.rows, 1), s = reading(h1.rows, -1);
    out.push(`1-hour chart reader: ${b.trend}; for a buy: ${b.wave}, ${b.rsi}, ${b.fibz}; for a sell: ${s.wave}, ${s.rsi}; ADX ${b.adx}; average candle ${round(b.atr, dg)}.`);
    out.push(structure(h1.rows, price, dg, '1-hour', nowMs));
  }
  try {
    const h4 = await candlesFor(f.m, 'H4', fetchChart, nowMs);
    if (h4.rows.length >= 45) out.push(`4-hour chart: ${reading(h4.rows, 1).trend}. ${structure(h4.rows, h4.price, dg, '4-hour')}`);
  } catch (e) { /* the 1-hour chart is enough */ }
  for (const p of all.positions.filter((x) => x.mk === f.mk)) {
    let pl = null;
    try { pl = price == null ? null : round(pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'SELL' ? price + (p.spread || 0) : price), 2); } catch (e) { pl = null; }
    out.push(`Open paper trade: ${p.direction === 'BUY' ? 'bought' : 'sold'} ${p.volume} lots at ${p.entry} on ${dayTime(Date.parse(p.opened_at))}, stop ${p.sl}${p.tp ? `, take profit ${p.tp}` : ''}${p.invalidation != null ? `, invalidation ${p.invalidation}` : ''}; now ${price}: `
      + `${pl == null ? 'no profit figure' : `${money(pl)} (${p.risk_amount ? round(pl / p.risk_amount, 2) : '?'}R)`}, the stop is ${price == null ? '?' : round(Math.abs(p.sl - price), dg)} away${p.prices === 'XM' ? '' : " (opened on Yahoo's prices, before the XM fix)"}.`);
  }
  for (const s of all.setups.filter((x) => x.mk === f.mk && ['watching', 'ready'].includes(x.status))) {
    out.push(`Setup waiting (${s.status === 'ready' ? 'entry reached, waiting for "Trade it"' : 'watching'}): ${s.direction} on the ${TFWORD[s.tf]} chart, entry ${s.entry_type === 'market' ? 'now' : s.entry}, stop ${s.sl}, take profit ${s.tp1 ?? '-'}, invalidation ${s.invalidation ?? '-'}, confirmation ${s.confirmation ?? '-'}, wave ${s.wave || '-'}.`);
  }
  const past = all.closed.filter((x) => x.mk === f.mk).slice(0, 3);
  if (past.length) {
    out.push(`Closed paper trades here: ${past.map((x) => `${x.direction === 'BUY' ? 'buy' : 'sell'} at ${x.entry} on ${dayTime(Date.parse(x.opened_at))}, stop ${x.trail && x.trail.sl0 != null ? x.trail.sl0 : x.sl}, `
      + `${ENDS[x.reason] || x.reason} at ${x.exit} on ${dayTime(Date.parse(x.closed_at))}: ${money(x.pnl)}${x.prices === 'XM' ? '' : " (on Yahoo's prices, before the XM fix: gold was then about $26 above XM's)"}`).join('; ')}.`);
  }
  const N = newsFor(f.mk, events, nowMs, 12 * HOUR, 24 * HOUR);
  out.push(N.length ? `Big news for it (last 12 hours, next 24): ${newsList(N, nowMs)}.` : 'No high-impact news for it in the last 12 hours or the next 24.');
  return { text: out.join('\n'), price, wave: h1.rows.length >= 45 ? waveLevels(h1.rows, dg) : null };
}

async function chat({ message }, { fetchChart, nowMs, fetchImpl = fetch } = {}) {
  const text = clean(message, 2000);
  if (!text) return { error: 'Write something.' };
  const t0 = nowMs == null ? Date.now() : nowMs;
  const all = await loadAll();
  // the markets of the conversation: named now, else in the client's last messages, else the open trade or the newest setup
  // (9 Dec: "existing order..." and "couldn't you access the chart?" named no market, so the assistant had no prices)
  const links = await Promise.all([...new Set(text.match(/https:\/\/[^\s<>"]+/g) || [])].slice(0, 3).map((u) => readLink(u.replace(/[).,;!?]+$/, ''))));
  let mkts = marketsIn(text);
  for (const l of links) if (l.mk && mkts.length < 2 && !mkts.some((x) => x.mk === l.mk)) mkts.push({ mk: l.mk, m: own.ALL[l.mk] });
  if (!mkts.length) mkts = all.chat.filter((m) => m.role === 'you').slice(0, 6).map((m) => marketsIn(m.text)).find((x) => x.length) || [];
  if (!mkts.length) {
    const k = [...all.positions.map((p) => p.mk), ...all.setups.slice().sort((a, b) => b.created_at.localeCompare(a.created_at))
      .filter((s) => ['watching', 'ready', 'open'].includes(s.status) || t0 - Date.parse(s.created_at) < 48 * HOUR).map((s) => s.mk)].find((x) => own.ALL[x]);
    if (k) mkts = [{ mk: k, m: own.ALL[k] }];
  }
  const events = await calendar(t0).catch(() => []);
  const ctxs = [];
  for (const f of mkts) ctxs.push(await marketContext(f, { fetchChart, nowMs: t0, all, events }));
  const charts = ctxs.map((c) => c.text);
  const vision = process.env.ASSISTANT_VISION_MODEL || null;
  const imgs = [...new Set(links.map((l) => l.image).filter(Boolean))].slice(0, 2);
  const rec = record(all.closed, all.setups);
  const live = all.setups.filter((s) => ['watching', 'ready', 'open'].includes(s.status)).slice(0, 12)
    .map((s) => `${s.market} ${s.direction} ${s.tf} ${s.status} entry ${s.entry_type === 'market' ? 'now' : s.entry} stop ${s.sl} tp ${s.tp1 ?? '-'} invalidation ${s.invalidation ?? '-'} wave ${s.wave || '-'}${s.notes ? ` notes: ${s.notes.slice(0, 160)}` : ''}`);
  const usd = newsFor('DXY', events, t0, 6 * HOUR, 24 * HOUR);
  const system = `You are the client's trading assistant on a paper-money experiment (epical.art/trade/experiment). You trade the client's own ideas: they share setups (entry, stop, take profit, trailing stop, Elliott wave count, Fibonacci levels) and you give an honest second opinion, alert them, and trade your $5,000 paper account only when they tap "Trade it" (or allowed it to trade by itself). Their MT5 account is theirs: you never trade it.
What you can see: the live prices and the swings of the charts under "The charts now" below, read again for every message (Yahoo's charts moved onto XM's prices, the prices the client trades). So never say you cannot see or access the chart or the market: answer from these numbers and quote them. ${vision && imgs.length ? 'When they attach a chart picture, read it.' : 'What you cannot see is any picture or the client\'s own drawing (their wave labels and lines): when a count depends on it, say what the swings below show first, then ask for the start and end prices.'}
A chart is drawn under your answer: end your answer with one line in exactly this form, naming the chart and the levels you used (at most 6; a zone as low-high): "CHART: 1-hour | invalidation 3713.7 | wave 2 zone 3767.6-3784.3 | confirmation 3854.9". Use 15-minute, 1-hour, 4-hour or daily. Leave the line out when no market is discussed.
When the client suggests a wave count, test it on the swings: name the wave's start and end prices, the price where the count is wrong (the invalidation), the usual retracement zone in prices, and what would confirm it; then give the main alternative count with its own levels. When they talk about a trade, give its live profit or loss in dollars and how far the stop is. Mention big news when it matters: prices jump around it.
Plain English, short (3 to 8 sentences unless they ask for more), numbers rather than adjectives, no jargon without a one-line explanation. Never promise profit; say when something is uncertain. Time now: ${iso(t0).slice(0, 16).replace('T', ' ')} UTC.
${METHOD}
The client's own rules: ${all.rules.length ? all.rules.map((r) => r.text).join(' | ') : 'none written yet'}.
Their record: ${rec.n} closed trades, ${rec.won} won, ${rec.avgR == null ? 'no average yet' : `${rec.avgR}R average`}; ${rec.invalidated} counts invalidated before entry. ${rec.notes.join(' ')}
Live setups: ${live.length ? live.join(' || ') : 'none'}.
${links.length ? `Links in this message: ${links.map(linkWords).join('; ')}.\n` : ''}Latest alerts: ${all.alerts.slice(0, 5).map((a) => `${dayTime(Date.parse(a.at))} ${a.text}`).join(' || ') || 'none'}.
US news (moves gold, oil, US indexes and Bitcoin): ${usd.length ? newsList(usd, t0) : 'nothing high-impact in the last 6 hours or the next 24'}.
The charts now:
${charts.length ? charts.join('\n\n') : 'No market named yet: ask which market they mean.'}`;
  const history = all.chat.slice(0, 10).reverse().map((m) => ({ role: m.role === 'you' ? 'user' : 'assistant', content: m.text }));
  const ask = async (withImgs) => {
    const pics = withImgs && vision && imgs.length;
    const content = pics ? [{ type: 'text', text }, ...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } }))] : text;
    const headers = { 'Content-Type': 'application/json', 'User-Agent': UA, ...(process.env.POLLINATIONS_TOKEN ? { Authorization: `Bearer ${process.env.POLLINATIONS_TOKEN}` } : {}) };
    const r = await fetchImpl('https://text.pollinations.ai/openai', { method: 'POST', headers,
      body: JSON.stringify({ model: pics ? vision : 'openai', private: true, messages: [{ role: 'system', content: system }, ...history, { role: 'user', content }] }), signal: AbortSignal.timeout(50000) });
    if (r.status === 402 || r.status === 429) throw new Error('the free AI writer has used up its free allowance for now');
    if (!r.ok) throw new Error(`the free AI writer answered ${r.status}`);
    const j = await r.json(), out = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!out) throw new Error('the free AI writer gave an empty answer');
    return out;
  };
  let answer, note = null;
  try { answer = await ask(true); }
  catch (e) {
    if (!(vision && imgs.length)) return { error: e.message };
    try { answer = await ask(false); note = 'It could not open the picture, so this answer is from your words and its own chart only.'; } catch (e2) { return { error: e2.message }; }
  }
  if (imgs.length && !vision) note = 'The free AI writer cannot see pictures: it used the link\'s symbol and words, and its own live chart of that market.';
  if (links.some((l) => l.kind === 'layout')) note = [note, 'A saved TradingView layout link opens only for its owner: share a snapshot instead (the camera icon, then "Copy link").'].filter(Boolean).join(' ');
  const drawn = chartLine(answer);
  answer = drawn.text || answer;
  const chart = mkts.length ? replyChart(mkts[0], ctxs[0], drawn, all) : null;
  const done = nowMs == null ? Math.max(Date.now(), t0 + 1) : t0 + 1;
  const mine = { at: iso(t0), role: 'you', text }, theirs = { at: iso(done), role: 'assistant', text: clean(answer, 6000), ...(note ? { note } : {}), ...(imgs.length ? { images: imgs } : {}),
    ...(mkts.length ? { markets: mkts.map((x) => x.mk) } : {}), ...(chart ? { chart } : {}) };
  await db().lpush(A.chat, mine);
  await db().lpush(A.chat, theirs);
  await db().ltrim(A.chat, 0, KEEP_CHAT - 1);
  return { reply: theirs };
}

// ---- alerts for the MT5 Expert Advisor (api/trade.js ea-sync, every 30 s): one read while nothing is new; each alert
// once, for 2 hours (EA 1.11 shows it and pushes it to the MT5 phone app; older EAs skip ALERT lines) ----
async function eaAlerts(nowMs = Date.now()) {
  const [pa, cur] = await db().mget(A.pushAt, A.eaCur);
  if (!pa || Number(pa) <= Number(cur || 0)) return [];
  const list = ((await db().lrange(A.alerts, 0, 19)) || []).map(parse)
    .filter((a) => a.push && Date.parse(a.at) > Number(cur || 0) && nowMs - Date.parse(a.at) < 2 * HOUR);
  await db().set(A.eaCur, Number(pa));
  return list.reverse().map((a) => `ALERT|${a.id}|${String(a.text).replace(/[|\r\n]+/g, ' ').slice(0, 240)}`);
}

module.exports = { A, START_BALANCE, TFS, io, resolveMarket, marketsIn, reading, record, opinion, addSetup, act, check, walk, state, setRules, chat, eaAlerts, imgOf,
  gapFor, calendar, newsFor, structure, chartData, chartLine, readLink, waveLevels };
