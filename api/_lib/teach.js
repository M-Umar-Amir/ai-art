// Teach the assistant (user, 26 Dec 2026: "chart diya hua ho, us pe hum khud lines laga sakein aur line ka text rakh dein, aur us
// se learn kar lo"). The page (trade/teach) draws TradingView's Lightweight Charts; the user's lines are kept as prices and times,
// not as a picture, so no paid picture-reading AI is needed. This file
//   1. reads each line in the market's own words (yesterday's middle, the last swing low, EMA 50, a Fibonacci level...),
//   2. joins the examples of one setup into one plain rule (the most common reading; the middle value for distances),
//   3. tests that rule on past candles, XM's spread included, and
//   4. when the user switches alerts on, tells them when the rule appears on a live chart. It never places a trade.
// Only closed candles are used, and every level is worked out from the candles before the one it is judged on.
const { db } = require('./store');
const { round } = require('./instruments');
const chartread = require('./chartread');
const own = require('./ownsignals');
const market = require('./market');
const asst = require('./assistant');

const X = { ex: 'exp:teach:ex', rules: 'exp:teach:rules' };   // hash id -> example; hash setup name -> { rule, test, alert, seen }
const MAX_EX = 80, MAX_LINES = 12, KEEP_ROWS = 160, HOUR = 3600000, DAY = 24 * HOUR;
const TFS = { M15: 15, H1: 60, H4: 240, D1: 1440 };
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const med = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const mode = (a) => { const m = new Map(); for (const v of a) m.set(v, (m.get(v) || 0) + 1); return [...m.entries()].sort((x, y) => y[1] - x[1])[0]; };

const NAMES = { pdh: "yesterday's high", pdl: "yesterday's low", pdm: "yesterday's middle", dopen: "today's open", dhi: "today's high so far", dlo: "today's low so far",
  shi: 'the last swing high', slo: 'the last swing low', f38: 'the 38.2% retracement', f50: 'the 50% retracement', f62: 'the 61.8% retracement',
  e21: 'the 21-candle average (EMA 21)', e50: 'the 50-candle average (EMA 50)', e200: 'the 200-candle average (EMA 200)', hi20: 'the 20-candle high', lo20: 'the 20-candle low' };
// what the text on a line says it is
const ROLE = [['stop', /\b(sl|stop|stop ?loss|s\/l)\b/i], ['target', /\b(tp\d?|target|take ?profit|exit|profit)\b/i], ['entry', /\b(entry|enter|buy|sell|long|short|kharid|bech)\b/i]];
const roleOf = (t) => (ROLE.find(([, re]) => re.test(t || '')) || ['level'])[0];
// levels the text may name ("kal ka high", "PDH", "previous day midpoint")
const SAYS = [['pdm', /\b(pdm|(prev(ious)?|yesterday'?s?|kal ka) ?(day)?'?s? ?(mid(dle|point)?|50 ?%))\b/i], ['pdh', /\b(pdh|(prev(ious)?|yesterday'?s?|kal ka) ?(day)?'?s? ?high)\b/i],
  ['pdl', /\b(pdl|(prev(ious)?|yesterday'?s?|kal ka) ?(day)?'?s? ?low)\b/i], ['e200', /\b(ema|ma) ?200\b/i], ['e50', /\b(ema|ma) ?50\b/i], ['e21', /\b(ema|ma) ?2[01]\b/i],
  ['f62', /\b(0?\.618|61\.8 ?%?)/i], ['f38', /\b(0?\.382|38\.2 ?%?)/i], ['shi', /\bswing high\b/i], ['slo', /\bswing low\b/i], ['dopen', /\b(day|today'?s?|daily) ?open\b/i]];
const saysOf = (t) => (SAYS.find(([, re]) => re.test(t || '')) || [null])[0];

// ---- candles in XM's prices ----
async function rowsFor(m, mk, tf, { fetchChart, nowMs, long = false }) {
  const fc = fetchChart || market.fetchChart;
  const [iv, range] = tf === 'M15' ? ['15m', long ? '60d' : '1mo'] : tf === 'D1' ? ['1d', long ? '10y' : '2y'] : ['60m', long ? '730d' : tf === 'H4' ? '1y' : '3mo'];
  const r = await fc(m.yahoo, iv, range), len = (tf === 'M15' ? 15 : tf === 'D1' ? 1440 : 60) * 60000;
  let rows = r.candles.filter((b) => b.t + len <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
  if (tf === 'H4') rows = own.resample(rows, 240, own.offsetOf(rows)).filter((b) => b[0] + 4 * HOUR <= nowMs);
  const p = Number.isFinite(r.price) ? r.price : rows.length ? rows[rows.length - 1][4] : 1, dg = asst.dgOf(m, p);
  const { gap, xm } = await asst.gapFor(mk, r, nowMs, p);
  return { rows: asst.shift(rows, gap, dg), dg, xm };
}
async function chart({ market: mkt, tf }, { fetchChart, nowMs = Date.now() } = {}) {
  const f = asst.resolveMarket(mkt); if (!f) return { error: 'Unknown market.' };
  const T = TFS[tf] ? tf : 'H1';
  try { const c = await rowsFor(f.m, f.mk, T, { fetchChart, nowMs }); return { mk: f.mk, name: f.m.name, tf: T, digits: c.dg, xm: c.xm, rows: c.rows.slice(-600) }; }
  catch (e) { return { error: `No prices now (${e.message}).` }; }
}

// ---- the levels of a chart, known at the close of candle i (index i itself included) ----
// prep walks the candles once; levelsAt(i) uses only candles 0..i. "Yesterday" = the last UTC day before candle i's that has candles.
function prep(rows) {
  const n = rows.length, A = new Array(n).fill(null), E = { e21: [], e50: [], e200: [] }, day = [], P = [];
  let tr = 0, cur = null, prev = null, D = null;
  for (let i = 0; i < n; i++) {
    const [t, o, h, l, c] = rows[i], pc = i ? rows[i - 1][4] : c, x = Math.max(h, pc) - Math.min(l, pc);
    tr = i ? tr + (x - tr) / Math.min(i + 1, 14) : x; A[i] = tr;
    for (const [k, len] of [['e21', 21], ['e50', 50], ['e200', 200]]) E[k][i] = i ? E[k][i - 1] + (c - E[k][i - 1]) * 2 / (len + 1) : c;
    const d = Math.floor(t / DAY);
    if (d !== D) { prev = cur; cur = { o, h, l, from: i }; D = d; } else { cur = { ...cur, h: Math.max(cur.h, h), l: Math.min(cur.l, l) }; }
    day[i] = { cur, prev };
  }
  return { rows, A, E, day, P, swing: new Map() };
}
function swingAt(C, i) {
  if (C.swing.has(i)) return C.swing.get(i);
  const w = C.rows.slice(Math.max(0, i - 119), i + 1), z = w.length >= 20 ? chartread.zigzag(w, 1.5 * chartread.atr(w)).pivots : [];
  const v = { hi: [...z].reverse().find((p) => p.type === 'H'), lo: [...z].reverse().find((p) => p.type === 'L'), a: z[z.length - 2], b: z[z.length - 1] };
  C.swing.set(i, v); return v;
}
function level(C, i, k) {
  if (i < 0) return null;
  const { cur, prev } = C.day[i];
  if (k === 'pdh') return prev && prev.h; if (k === 'pdl') return prev && prev.l; if (k === 'pdm') return prev && (prev.h + prev.l) / 2;
  if (k === 'dopen') return cur.o; if (k === 'dhi') return cur.h; if (k === 'dlo') return cur.l;
  if (C.E[k]) return i >= (k === 'e200' ? 200 : 50) ? C.E[k][i] : null;
  if (k === 'hi20' || k === 'lo20') { if (i < 19) return null; const w = C.rows.slice(i - 19, i + 1); return k === 'hi20' ? Math.max(...w.map((r) => r[2])) : Math.min(...w.map((r) => r[3])); }
  const s = swingAt(C, i);
  if (k === 'shi') return s.hi ? s.hi.p : null; if (k === 'slo') return s.lo ? s.lo.p : null;
  const f = { f38: 0.382, f50: 0.5, f62: 0.618 }[k];
  return f && s.a && s.b ? s.b.p - (s.b.p - s.a.p) * f : null;
}

// ---- 1. one example ----
const barAt = (rows, t) => { let a = 0, b = rows.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (rows[m][0] <= t) a = m; else b = m - 1; } return a; };
const priceOf = (d, t) => (d.kind === 'trend' ? (d.t2 === d.t1 ? d.p1 : d.p1 + (d.p2 - d.p1) * (t - d.t1) / (d.t2 - d.t1)) : d.kind === 'zone' ? (d.p1 + d.p2) / 2 : d.p1);
// the market level a line sits on: the one its text names when it is close enough, else the nearest within 0.35 of an average candle
function nameLine(C, i, p, text) {
  const atr = C.A[i], said = saysOf(text), near = (k) => { const v = level(C, i, k); return v == null ? null : Math.abs(v - p) / atr; };
  if (said) { const d = near(said); if (d != null && d <= 0.8) return { lvl: said, by: 'text' }; if (d != null) return { lvl: said, by: 'text', off: round(d, 1) }; }
  const best = Object.keys(NAMES).map((k) => [k, near(k)]).filter((x) => x[1] != null && x[1] <= 0.35).sort((a, b) => a[1] - b[1])[0];
  return best ? { lvl: best[0], by: 'place' } : { lvl: null };
}
function readExample(rows, lines) {
  const L = lines.map((d) => ({ ...d, role: roleOf(d.text) })), en = L.find((d) => d.role === 'entry'), st = L.find((d) => d.role === 'stop'), tg = L.find((d) => d.role === 'target');
  if (!en) return { error: 'Write "entry" on the line where you get in (for example "entry: yesterday\'s middle").' };
  if (!st) return { error: 'Write "stop" on the line where you are wrong.' };
  const C = prep(rows); let i = barAt(rows, en.kind === 'trend' ? Math.max(en.t1, en.t2) : en.t1);
  if (i < 30) return { error: 'The entry is too close to the left edge: pick a later candle.' };
  // the entry must be a price that was really traded: on the clicked candle, else on the first later one that reaches the line
  const reach = (j) => { const p = priceOf(en, rows[j][0]), a = 0.15 * C.A[j]; return rows[j][3] - a <= p && rows[j][2] + a >= p; };
  if (!reach(i)) { let j = i + 1; while (j < rows.length && j <= i + 48 && !reach(j)) j++; if (j >= rows.length || j > i + 48) return { error: 'The price never reached your entry line at that candle or soon after. Move the entry to a candle that touches the line.' }; i = j; }
  const t = rows[i][0], E = priceOf(en, t), S = priceOf(st, t), atr = C.A[i - 1];
  const say = L.map((d) => d.text).join(' '), side = E > S ? 'BUY' : 'SELL', s = side === 'BUY' ? 1 : -1;
  if (!(Math.abs(E - S) > 0.05 * atr)) return { error: 'The entry and the stop are at the same price.' };
  if (/\bsell|short|bech/i.test(en.text) && side === 'BUY') return { error: 'The entry says sell, but the stop is below it. A sell needs its stop above.' };
  if (/\bbuy|long|kharid/i.test(en.text) && side === 'SELL') return { error: 'The entry says buy, but the stop is above it. A buy needs its stop below.' };
  const T = tg ? priceOf(tg, t) : null;
  if (T != null && (T - E) * s <= 0) return { error: `The target is on the wrong side of the entry for a ${side === 'BUY' ? 'buy' : 'sell'}.` };
  // levels as they stood before the entry candle
  const e = nameLine(C, i - 1, E, en.text), sn = nameLine(C, i - 1, S, st.text), tn = T != null ? nameLine(C, i - 1, T, tg.text) : { lvl: null };
  // the entry's words and its place must agree, or it would learn a level the user did not draw
  if (e.off > 1.5) { const v = level(C, i - 1, e.lvl), f = (x) => Number(x.toPrecision(7)); return { error: `Your text says ${NAMES[e.lvl]}, which was ${f(v)} at that moment, but you drew the entry at ${f(E)}. Move the line or change its text.` }; }
  // did the price come from the side it is bought on (a bounce) or through it (a break)?
  const before = rows.slice(Math.max(0, i - 3), i).map((r) => r[4]), from = med(before);
  const how = /\b(break|breakout|cross)/i.test(say) ? 'break' : /\b(bounce|reject|retest|test)/i.test(say) ? 'bounce' : (from - E) * s >= 0 ? 'bounce' : 'break';
  const tests = e.lvl ? Math.max(1, touches(C, how === 'break' ? i - 1 : i, e.lvl, how, s)) : 1;   // a bounce may be entered on the testing candle itself
  const said = /\b([2-4])(nd|rd|th)? ?(x|times?|tests?|touch(es)?|dafa|baar)\b/i.exec(say) || (/\b(second|twice|double|do) ?(test|touch|dafa|baar)?\b/i.test(say) ? [0, 2] : null);
  const trend = rows[i - 1][4] > C.E.e50[i - 1] ? 1 : -1;
  const lv = (n, p, base, d) => ({ lvl: n.lvl, off: n.lvl ? round((p - level(C, i - 1, n.lvl)) * d / atr, 2) : null, ...base });
  const out = { side, how, entry: lv(e, E, {}, s), stop: lv(sn, S, { atr: round(Math.abs(E - S) / atr, 2) }, -s), target: T == null ? null : lv(tn, T, { r: round(Math.abs(T - E) / Math.abs(E - S), 2) }, s),
    tests: said ? Number(said[1]) : tests, withTrend: trend === s, at: t,
    lines: L.map((d) => { const n = nameLine(C, i - 1, priceOf(d, t), d.text); return { text: d.text, role: d.role, lvl: n.lvl, means: n.lvl ? NAMES[n.lvl] : d.role === 'level' ? 'your own level (it matches no level I know)' : null,
      warn: n.off ? `The text says ${NAMES[n.lvl]}, but the line is ${n.off} candles' height away from it.` : null }; }) };
  if (!e.lvl) out.warn = 'The entry line matches no level I know, so I cannot look for it on other charts. Move it onto the level you mean, or name it in the text (yesterday\'s high, EMA 50, 61.8%, swing low...).';
  return out;
}
// separate tests of a level earlier the same day: candles that reach it and close back; at least one candle that stays away between two tests
function touches(C, i, k, how, s) {
  const from = C.day[i].cur.from; let n = 0, away = true;
  for (let j = Math.max(1, from); j <= i; j++) {
    const v = level(C, j - 1, k); if (v == null) continue;
    const [, , h, l, c] = C.rows[j], hit = l <= v && h >= v, side = how === 'bounce' ? s : -s;
    if (hit && (c - v) * side > 0) { if (away) n++; away = false; } else if (!hit) away = true;
    if ((c - v) * side < 0) n = 0;      // closed through it: the count starts again
  }
  return n;
}

// ---- 2. the rule of a setup ----
function learn(examples) {
  const G = examples.map((x) => x.read).filter((r) => r && !r.error && r.entry && r.entry.lvl);
  if (!G.length) return null;
  const [lvl, nL] = mode(G.map((r) => r.entry.lvl)), Q = G.filter((r) => r.entry.lvl === lvl), [how, nH] = mode(Q.map((r) => r.how));
  const both = new Set(Q.map((r) => r.side)).size > 1, stL = mode(Q.map((r) => r.stop.lvl || '-')), tg = Q.filter((r) => r.target);
  const tgL = tg.length ? mode(tg.map((r) => r.target.lvl || '-')) : ['-', 0], trend = Q.filter((r) => r.withTrend).length;
  const useSt = stL[0] !== '-' && stL[0] !== lvl && stL[1] > Q.length / 2, useTg = tgL[0] !== '-' && tgL[0] !== lvl && tgL[1] > tg.length / 2;
  return { entry: { lvl }, how, side: both ? 'BOTH' : Q[0].side, tests: Math.max(1, Math.round(med(Q.map((r) => r.tests)))),
    stop: useSt ? { lvl: stL[0], off: med(Q.filter((r) => r.stop.lvl === stL[0]).map((r) => r.stop.off)) } : { atr: med(Q.map((r) => r.stop.atr)) },
    target: !tg.length ? { r: 2, assumed: true } : useTg ? { lvl: tgL[0] } : { r: med(tg.map((r) => r.target.r)) },
    trend: Q.length >= 3 && trend === Q.length, examples: G.length, agree: Math.round(Math.min(nL, G.length) / G.length * nH / Q.length * 100) };
}
const flip = { pdh: 'pdl', pdl: 'pdh', dhi: 'dlo', dlo: 'dhi', shi: 'slo', slo: 'shi', hi20: 'lo20', lo20: 'hi20' };
function words(R) {
  const n = (x) => `${Math.round(x * 100) / 100}`, sd = R.side === 'BOTH' ? 'Buy or sell' : R.side === 'BUY' ? 'Buy' : 'Sell';
  const when = R.how === 'bounce' ? `when a candle reaches ${NAMES[R.entry.lvl]} and closes back on the side it came from` : `when a candle closes through ${NAMES[R.entry.lvl]}`;
  return [`${sd} ${when}${R.tests > 1 ? (R.how === 'bounce' ? `, on test number ${R.tests} of the day` : `, after ${R.tests} tests that day`) : ''}${R.trend ? ', only in the direction of the 50-candle average' : ''}.`,
    R.stop.lvl ? `Stop: ${R.stop.off > 0.02 ? `${n(R.stop.off)} average candles beyond ` : 'at '}${NAMES[R.stop.lvl]}.` : `Stop: ${n(R.stop.atr)} average candles from the entry.`,
    R.target.lvl ? `Target: ${NAMES[R.target.lvl]}.` : `Target: ${n(R.target.r)} times the stop distance${R.target.assumed ? ' (you drew no target, so I assumed 2)' : ''}.`];
}

// ---- the rule on candle i: a trade to enter at the next open, or null ----
function signal(C, i, R) {
  if (i < 60) return null;
  const [, , h, l, c] = C.rows[i], pc = C.rows[i - 1][4], atr = C.A[i];
  for (const side of R.side === 'BOTH' ? ['BUY', 'SELL'] : [R.side]) {
    const s = side === 'BUY' ? 1 : -1, mirror = R.side === 'BOTH' && s < 0;    // taught both ways: a sell uses the mirrored levels
    const k = mirror ? flip[R.entry.lvl] || R.entry.lvl : R.entry.lvl, v = level(C, i - 1, k); if (v == null) continue;
    const hit = R.how === 'bounce' ? l <= v && h >= v && (c - v) * s > 0 && (pc - v) * s > 0 : (c - v) * s > 0 && (pc - v) * s <= 0;
    if (!hit || (R.trend && (c - C.E.e50[i]) * s <= 0)) continue;
    if (R.tests > 1 && touches(C, R.how === 'break' ? i - 1 : i, k, R.how, s) !== R.tests) continue;
    const sl = R.stop.lvl ? level(C, i, mirror ? flip[R.stop.lvl] || R.stop.lvl : R.stop.lvl) : null;
    const stop = R.stop.lvl ? (sl == null ? null : sl - s * Math.max(0, R.stop.off || 0) * atr) : c - s * R.stop.atr * atr;
    if (stop == null || !((c - stop) * s > 0.15 * atr) || Math.abs(c - stop) > 8 * atr) continue;
    const tp = R.target.lvl ? level(C, i, mirror ? flip[R.target.lvl] || R.target.lvl : R.target.lvl) : c + s * R.target.r * Math.abs(c - stop);
    if (tp == null || !((tp - c) * s > 0.25 * Math.abs(c - stop))) continue;
    return { i, side, stop, tp, level: v };
  }
  return null;
}
// ---- 3. the test: next open, spread paid, the stop first when a candle holds both, one trade at a time ----
const HOLD = { M15: 96, H1: 120, H4: 60, D1: 40 };
function backtest(rows, R, spread, tf) {
  const C = prep(rows), out = []; let free = 0;
  for (let i = 60; i < rows.length - 1; i++) {
    if (i < free) continue;
    const g = signal(C, i, R); if (!g) continue;
    const s = g.side === 'BUY' ? 1 : -1, e = rows[i + 1][1] + s * spread / 2, risk = (e - g.stop) * s; if (!(risk > 0) || spread > 0.25 * risk || (g.tp - e) * s <= 0) continue;
    let x = null, why = 'time', j = i + 1;
    for (; j < rows.length; j++) {
      const [, o, h, l, c] = rows[j], half = s * spread / 2;
      if (s > 0 ? l - spread / 2 <= g.stop : h + spread / 2 >= g.stop) { x = j > i + 1 && (o - half - g.stop) * s < 0 ? o - half : g.stop; why = 'stop'; break; }
      if (s > 0 ? h - spread / 2 >= g.tp : l + spread / 2 <= g.tp) { x = g.tp; why = 'target'; break; }
      if (j - i >= HOLD[tf]) { x = c - half; break; }
    }
    if (x == null) break;                         // still open at the end of the candles
    out.push({ t: rows[i + 1][0], to: rows[j][0], side: g.side, e, stop: g.stop, x, why, r: (x - e) * s / risk }); free = j;
  }
  return out;
}
function summary(tr, rows) {
  const n = tr.length, w = tr.filter((x) => x.r > 0), g = w.reduce((a, x) => a + x.r, 0), b = -tr.filter((x) => x.r <= 0).reduce((a, x) => a + x.r, 0);
  const weeks = Math.max(1, (rows[rows.length - 1][0] - rows[0][0]) / (7 * DAY)); let eq = 0, top = 0, fall = 0;
  for (const x of tr) { eq += x.r; top = Math.max(top, eq); fall = Math.max(fall, top - eq); }
  const half = (a) => a.reduce((q, x) => q + x.r, 0), mid = rows[Math.floor(rows.length / 2)][0];
  const m = n ? eq / n : 0, sd = n > 1 ? Math.sqrt(tr.reduce((a, x) => a + (x.r - m) ** 2, 0) / (n - 1)) : 0, t = sd ? m / sd * Math.sqrt(n) : 0;
  const first = half(tr.filter((x) => x.t < mid)), second = half(tr.filter((x) => x.t >= mid));
  const verdict = n < 30 ? 'few' : t >= 2 && first > 0 && second > 0 ? 'good' : eq > 0 ? 'weak' : 'loses';
  return { n, won: n ? Math.round(w.length / n * 100) : 0, pf: b ? round(g / b, 2) : null, avgR: round(m, 3), totalR: round(eq, 1), weekR: round(eq / weeks, 2), monthR: round(eq / weeks * 4.345, 2), perWeek: round(n / weeks, 1),
    fall: round(fall, 1), first: round(first, 1), second: round(second, 1), from: rows[0][0], to: rows[rows.length - 1][0], verdict };
}

// ---- storage and the page's actions ----
async function all() {
  const [e, r] = await Promise.all([db().hgetall(X.ex), db().hgetall(X.rules)]);
  return { ex: e ? Object.values(e).map(parse).sort((a, b) => a.saved - b.saved) : [], rules: r ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, parse(v)])) : {} };
}
function view(A) {
  const names = [...new Set(A.ex.map((x) => x.setup))];
  return { setups: names.map((name) => { const S = A.rules[name] || {}, R = S.rule || null;
    return { name, rule: R, words: R ? words(R) : null, edited: !!S.edited, alert: !!S.alert, test: S.test || null,
      examples: A.ex.filter((x) => x.setup === name).map(({ rows, ...x }) => x) }; }) };
}
const list = async () => view(await all());
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
async function save(b, { nowMs = Date.now() } = {}) {
  const f = asst.resolveMarket(b.market), setup = clean(b.setup, 40), tf = TFS[b.tf] ? b.tf : null;
  if (!f || !tf) return { error: 'Pick a market and a chart.' };
  if (!setup) return { error: 'Give the setup a name.' };
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, MAX_LINES).map((d) => ({ kind: ['h', 'trend', 'zone'].includes(d.kind) ? d.kind : 'h', text: clean(d.text, 80), t1: num(d.t1), p1: num(d.p1), t2: num(d.t2), p2: num(d.p2) }))
    .filter((d) => d.t1 != null && d.p1 > 0 && (d.kind === 'h' || (d.t2 != null && d.p2 > 0)));
  const rows = (Array.isArray(b.rows) ? b.rows : []).slice(-600).map((r) => (Array.isArray(r) ? r.slice(0, 5).map(Number) : [])).filter((r) => r.length === 5 && r.every(Number.isFinite));
  if (rows.length < 60) return { error: 'The chart has too few candles.' };
  if (!lines.length) return { error: 'Draw at least an entry and a stop line.' };
  const read = readExample(rows, lines); if (read.error) return read;
  const A = await all(); if (A.ex.length >= MAX_EX) return { error: `The memory holds ${MAX_EX} charts: delete an old one first.` };
  const id = `${nowMs.toString(36)}${Math.random().toString(36).slice(2, 6)}`, at = barAt(rows, read.at);
  const ex = { id, setup, mk: f.mk, market: f.m.name, tf, lines, note: clean(b.note, 300), read, saved: nowMs, rows: rows.slice(Math.max(0, at - 110), at + KEEP_ROWS - 110) };
  await db().hset(X.ex, { [id]: ex }); A.ex.push(ex);
  await relearn(A, setup); return { ok: true, read, ...view(A) };
}
// a new or deleted example reads the rule again, drops its old test and any hand correction, and switches its alert off
async function relearn(A, setup) {
  const rule = learn(A.ex.filter((x) => x.setup === setup));
  if (rule) { A.rules[setup] = { rule, alert: false, test: null }; await db().hset(X.rules, { [setup]: A.rules[setup] }); } else { delete A.rules[setup]; await db().hdel(X.rules, setup); }
}
async function remove({ id }) {
  const A = await all(), x = A.ex.find((e) => e.id === id); if (!x) return { error: 'That chart is already gone.' };
  await db().hdel(X.ex, id); A.ex = A.ex.filter((e) => e.id !== id); await relearn(A, x.setup); return { ok: true, ...view(A) };
}
// the user's corrections ("not that level", "second test", "target 3") and the alert switch
async function set({ setup, patch = {}, alert }) {
  const A = await all(), S = A.rules[setup]; if (!S) return { error: 'No rule for that setup yet.' };
  const R = JSON.parse(JSON.stringify(S.rule)), P = patch || {}; let ch = false;
  if (NAMES[P.level]) { R.entry.lvl = P.level; ch = true; }
  if (['bounce', 'break'].includes(P.how)) { R.how = P.how; ch = true; }
  if (['BUY', 'SELL', 'BOTH'].includes(P.side)) { R.side = P.side; ch = true; }
  if (num(P.tests) >= 1 && num(P.tests) <= 4) { R.tests = Math.round(num(P.tests)); ch = true; }
  if (num(P.stopAtr) >= 0.2 && num(P.stopAtr) <= 8) { R.stop = { atr: num(P.stopAtr) }; ch = true; }
  if (num(P.targetR) >= 0.3 && num(P.targetR) <= 10) { R.target = { r: num(P.targetR) }; ch = true; }
  if (typeof P.trend === 'boolean') { R.trend = P.trend; ch = true; }
  if (ch) { S.rule = R; S.edited = true; S.test = null; S.alert = false; }
  if (typeof alert === 'boolean') { if (alert && !S.test) return { error: 'Test the rule first, then switch its alerts on.' }; S.alert = alert; }
  await db().hset(X.rules, { [setup]: S }); return { ok: true, ...view(A) };
}
async function test({ setup, market: mkt, tf }, { fetchChart, nowMs = Date.now() } = {}) {
  const A = await all(), S = A.rules[setup]; if (!S) return { error: 'No rule for that setup yet.' };
  const last = [...A.ex].reverse().find((x) => x.setup === setup), f = asst.resolveMarket(mkt || last.mk), T = TFS[tf] ? tf : last.tf;
  if (!f) return { error: 'Unknown market.' };
  let c; try { c = await rowsFor(f.m, f.mk, T, { fetchChart, nowMs, long: true }); } catch (e) { return { error: `No prices now (${e.message}).` }; }
  if (c.rows.length < 200) return { error: 'Too few past candles to test on.' };
  const spread = asst.spreadOf(f.m, c.rows[c.rows.length - 1][4], c.dg), tr = backtest(c.rows, S.rule, spread, T);
  S.test = { ...summary(tr, c.rows), mk: f.mk, market: f.m.name, tf: T, at: nowMs, last: tr.slice(-12).map((x) => ({ ...x, e: round(x.e, c.dg), stop: round(x.stop, c.dg), x: round(x.x, c.dg), r: round(x.r, 2) })) };
  await db().hset(X.rules, { [setup]: S }); return { ok: true, ...view(A) };
}
// ---- 4. live alerts: the newest closed candle of the market and chart the rule was tested on, once per candle ----
async function check({ fetchChart, nowMs = Date.now() } = {}) {
  const h = await db().hgetall(X.rules); if (!h) return { rules: 0 };
  let n = 0, sent = 0; const errors = [];
  for (const [setup, raw] of Object.entries(h)) {
    const S = parse(raw); if (!S.alert || !S.test) continue; n++;
    try {
      const f = asst.resolveMarket(S.test.mk), c = await rowsFor(f.m, f.mk, S.test.tf, { fetchChart, nowMs }), i = c.rows.length - 1, t = c.rows[i][0];
      if (S.seen === t || nowMs - t > 2 * TFS[S.test.tf] * 60000 + HOUR) continue;
      const g = signal(prep(c.rows), i, S.rule); S.seen = t; await db().hset(X.rules, { [setup]: S });
      if (!g) continue;
      await asst.alert({ kind: 'taught', market: f.m.name, text: `Your setup "${setup}" on ${f.m.name}, ${S.test.tf}: ${g.side === 'BUY' ? 'buy' : 'sell'} near ${round(c.rows[i][4], c.dg)}, stop ${round(g.stop, c.dg)}, target ${round(g.tp, c.dg)}. In its test it won ${S.test.won}% of ${S.test.n} trades (${S.test.totalR > 0 ? '+' : ''}${S.test.totalR}R).` }, nowMs); sent++;
    } catch (e) { errors.push(`${setup}: ${e.message}`); }
  }
  return { rules: n, sent, ...(errors.length ? { errors } : {}) };
}
module.exports = { X, NAMES, roleOf, saysOf, prep, level, touches, readExample, learn, words, signal, backtest, summary, chart, list, save, remove, set, test, check };
