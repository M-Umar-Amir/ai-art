// Candles for one trade's "See why" chart (user 13 Dec 2026: "for all trades details make sure chart is there with explanation").
// Read-only and Redis-free: the page already has the trade (open or closed), so it sends the market's Yahoo symbol (or the
// Tradepedia uid), the chart's timeframe and the trade's open / close times; this returns the candles around it.
// Yahoo limits: 5-minute and 15-minute bars go back ~60 days, so older trades get hourly candles instead (said in `note`).
const own = require('./ownsignals');
const { INSTRUMENTS } = require('./instruments');

const MIN = 60000, HOUR = 3600000, DAY = 86400000;
const TF_MIN = { M1: 1, M5: 5, M10: 10, M12: 12, M15: 15, M20: 20, M30: 30, H1: 60, H2: 120, H4: 240, D1: 1440 };
const BEFORE = 60, AFTER = 12, MAX = 420;

// every Yahoo symbol the bots trade (so this cannot be used to fetch anything else)
function known() {
  const s = new Set();
  for (const m of Object.values({ ...own.ALL, ...own.MARKETS })) if (m && m.yahoo) s.add(m.yahoo);
  for (const i of Object.values(INSTRUMENTS)) if (i && i.yahoo) s.add(i.yahoo);
  return s;
}

// which Yahoo bars to ask for: the trade's own timeframe where Yahoo has it that far back, else the nearest that it has
function plan(tf, fromMs, nowMs) {
  const want = TF_MIN[tf] || 60, age = nowMs - fromMs;
  if (want <= 5 && age < 55 * DAY) return { iv: '5m', base: 5, range: age < 4 * DAY ? '5d' : '1mo', tf: want };
  if (want < 60 && age < 55 * DAY) return { iv: '15m', base: 15, range: age < 4 * DAY ? '5d' : '1mo', tf: Math.max(15, want) };
  const range = age < 25 * DAY ? '1mo' : age < 85 * DAY ? '3mo' : age < 175 * DAY ? '6mo' : '1y';
  return { iv: '60m', base: 60, range, tf: Math.max(60, want) };
}

async function candles({ y, tf = 'H1', from, to, off = 0 }, { fetchChart = require('./market').fetchChart, nowMs = Date.now() } = {}) {
  if (!known().has(String(y))) return { error: 'unknown market', status: 400 };
  const t0 = Number(from) || nowMs, t1 = Math.min(nowMs, Number(to) || nowMs);
  const P = plan(tf, t0 - BEFORE * (TF_MIN[tf] || 60) * MIN, nowMs);
  let r;
  try { r = await fetchChart(String(y), P.iv, P.range); } catch (e) { return { error: `no prices: ${e.message}`.slice(0, 160), status: 502 }; }
  let k = r.candles.filter((c) => c.h >= c.l).map((c) => [c.t, c.o, c.h, c.l, c.c]);
  if (P.tf !== P.base) k = own.resample(k, P.tf, P.tf >= 60 ? Number(off) || 0 : 0);
  const step = P.tf * MIN;
  const lo = t0 - BEFORE * step, hi = t1 + AFTER * step;
  let out = k.filter((c) => c[0] >= lo && c[0] <= hi);
  if (out.length > MAX) out = out.slice(-MAX);
  if (out.length < 20) out = k.slice(-120);
  const shown = Object.keys(TF_MIN).find((n) => TF_MIN[n] === P.tf) || tf;
  return {
    tf: shown, asked: tf, feed: 'yahoo', price: r.price ?? null,
    note: shown !== tf ? `${tf} candles are not kept that far back, so this shows ${shown} candles.` : null,
    candles: out.map((c) => [Math.floor(c[0] / 1000), c[1], c[2], c[3], c[4]]),
  };
}

// Tradepedia trades (Tradepedia V2-V4): the signal's own XM candles
async function tpCandles({ sym, uid }) {
  if (!/^[A-Za-z0-9_.-]{1,40}$/.test(String(uid || ''))) return { error: 'bad signal id', status: 400 };
  let d;
  try { d = await require('./market').candles(String(sym || ''), { uid: String(uid) }); } catch (e) { return { error: `no prices: ${e.message}`.slice(0, 160), status: 502 }; }
  const k = (d.candles || []).slice(-MAX);
  return { tf: d.tf, feed: 'tp', candles: k.map((c) => [Math.floor(c.t / 1000), c.o, c.h, c.l, c.c]), note: null };
}

module.exports = { candles, tpCandles, plan, known, TF_MIN };
