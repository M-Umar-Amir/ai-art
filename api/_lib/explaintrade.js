// "Why this trade?" for the experiment page (7 Dec 2026, user: "add a visual explanation for all of its
// trades in simple language", without changing the chart reader). Read-only: for one of a bot's own trades
// (chart reader or model bot) it rebuilds the chart the bot read when the candle closed, from the same Yahoo
// hourly prices and the same chartread.js readings, finds the swings it counted as waves, and adds what
// the price did afterwards. The page draws it and writes the story; nothing here trades or writes.
// Upgraded trades (8 Dec) carry trail { mult, act, atr, sl0 }: sl is where the trailing stop is now (or closed).
// Version 2 (8 Dec, 41 markets): own.off = the minute its hourly bars start at (US stocks: 30), so its candles are rebuilt the same way.
const chartread = require('./chartread');
const own = require('./ownsignals');

const HOUR = 3600000, AFTER_MAX = own.HOLD + 2, BEFORE = 10, MIN_SHOWN = 48;

async function explainTrade(p, { fetchChart, nowMs = Date.now(), mark = null } = {}) {
  const fc = fetchChart || require('./market').fetchChart;
  const m = own.MARKETS[p.own.mk] || own.ALL[p.own.mk];
  if (!m) return { error: 'unknown market' };
  const tf = p.own.tf, tfMs = tf * 60000, candleT = Date.parse(p.own.candle);
  // enough history for the 120-candle window before the trade (4-hour charts: 20 days) and the 48 after
  const days = (nowMs - candleT) / 86400000 + own.WIN * tf / 1440 + 3;
  const range = days < 85 ? '3mo' : days < 360 ? '1y' : '730d';
  const h = await fc(m.yahoo, '60m', range);
  const hourly = h.candles.filter((b) => b.t + HOUR <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
  const cs = own.resample(hourly, tf, p.own.off || 0);
  const j = cs.findIndex((c) => c[0] + tfMs === candleT);
  if (j < own.WIN - 1) return { error: 'Yahoo no longer has the prices for this chart' };
  const win = cs.slice(j - own.WIN + 1, j + 1);
  const side = p.direction === 'BUY' ? 1 : -1;
  const atr = chartread.atr(win), zz = chartread.zigzag(win, 1.5 * atr);
  const tr = chartread.trendOf(win, zz.pivots), cd = chartread.candleOf(win), wv = chartread.waveOf(win, zz, side);
  const P = zz.pivots, n = P.length - 1;
  const kind = p.own.wave === 4 || p.own.wave === 2 ? p.own.wave : /wave 4/.test(wv.word) && n >= 3 ? 4 : 2;
  // the swings it counted: wave 2 entry = start of wave 1, top of wave 1, the pullback (wave 2) now;
  // wave 4 entry = start of wave 1, wave 1, wave 2, wave 3, the pullback (wave 4) now
  const marks = kind === 4 && n >= 3 ? [[P[n - 3], '0'], [P[n - 2], '1'], [P[n - 1], '2'], [P[n], '3'], [zz.open, '4']]
    : n >= 1 ? [[P[n - 1], '0'], [P[n], '1'], [zz.open, '2']] : [];
  const firstIdx = marks.length ? Math.min(...marks.map(([q]) => q.i)) : win.length - MIN_SHOWN;
  const from = Math.max(0, Math.min(firstIdx - BEFORE, win.length - MIN_SHOWN));
  // after the decision: chart candles until the trade closed (or now), at most 48 + 2
  const endMs = p.closed_at ? Date.parse(p.closed_at) : nowMs;
  const after = cs.slice(j + 1).filter((c) => c[0] < endMs).slice(0, AFTER_MAX);
  const closes = win.map((c) => c[4]), e20 = chartread.ema(closes, 20), e50 = chartread.ema(closes, 50);
  const dg = (v) => Number(Number(v).toPrecision(8));
  const shown = [...win.slice(from), ...after].map(([t, o, hi, lo, c]) => [t, dg(o), dg(hi), dg(lo), dg(c)]);
  const decision = win.length - 1 - from;
  const waves = marks.map(([q, label]) => ({ i: q.i - from, p: dg(q.p), label }));
  const legLen = (a, b) => (a && b ? Math.abs(b.p - a.p) : null);
  const wave1 = kind === 4 && n >= 3 ? legLen(P[n - 3], P[n - 2]) : n >= 1 ? legLen(P[n - 1], P[n]) : null;
  const wave3 = kind === 4 && n >= 3 ? legLen(P[n - 1], P[n]) : null;
  const exitIndex = p.closed_at ? shown.length - 1 : null;
  const same = !p.ta || (p.ta.wave === wv.word && p.ta.trend === tr.word && p.ta.candle === cd.word);
  return {
    id: p.id, market: m.name, symbol: p.symbol, tf: p.tf, tf_min: tf, direction: p.direction, kind,
    open: !p.closed_at, entry: p.entry, sl: p.sl, tp: p.tp, trail: p.own.trail || null, exit: p.exit ?? null, reason: p.reason || null, pnl: p.pnl ?? null,
    risk_amount: p.risk_amount, opened_at: p.opened_at, closed_at: p.closed_at || null, mark, spread: p.spread || 0,
    edge: p.edge ?? null, chance: p.p ?? null, volume: p.volume,
    decision: { t: candleT, index: decision, close: dg(win[win.length - 1][4]) },
    // what the bot read when it decided (stored with the trade), and the same reading redone now
    readings: p.ta || null,
    replay: { trend: tr.word, trend_why: tr.why, candle: cd.word, wave: wv.word, fib: wv.fib, same },
    wave1: wave1 == null ? null : dg(wave1), wave3: wave3 == null ? null : dg(wave3), atr: dg(atr),
    waves, candles: shown, ema20: e20.slice(from).map(dg), ema50: e50.slice(from).map(dg), exit_index: exitIndex,
  };
}

module.exports = { explainTrade };
