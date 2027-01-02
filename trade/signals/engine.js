// The signal engine: one file for the website AND for the history test (trading-automation/signal-lab), so a signal on screen is
// exactly the signal that was tested. Pure numbers, finished candles only: a signal never changes after its candle has closed.
// Settings below were fixed before the first test run and are the same for every market and candle length.
import { prepareBubbles } from "../flow/bubblerule.js";
import { prepare as prepareZones } from "../flow/zonerule.js";
import { closed } from "../flow/zones.js";

export const STYLES = {
  scalp: { name: "Scalping", tf: "5m", ms: 3e5 }, intraday: { name: "Intraday", tf: "15m", ms: 9e5 }, day: { name: "Day trade", tf: "1h", ms: 36e5 },
  swing: { name: "Swing", tf: "4h", ms: 144e5 }, position: { name: "Position", tf: "1d", ms: 864e5 },
};
// What the page and the phone alerts offer. Not 5m and 15m (2 Jan 2027): in 261,059 test signals the spread cost more there than the signals made.
export const OFFER = Object.fromEntries(Object.entries(STYLES).filter(([, s]) => s.ms >= 36e5));
// fam: group shown on screen. rr: target in multiples of the stop. max: longest candle length it makes sense on (ms).
export const STRATS = {
  zone: { name: "Zone reaction", fam: "Order flow", rr: 2, max: 36e5, zones: true }, bubble: { name: "Big order at a zone", fam: "Order flow", rr: 2, max: 36e5, zones: true },
  flowbreak: { name: "Breakout with real buying or selling", fam: "Order flow", rr: 2 }, absorb: { name: "Absorption", fam: "Order flow", rr: 2 },
  diverge: { name: "Delta divergence", fam: "Order flow", rr: 2 }, vwap: { name: "Average price reclaimed", fam: "Order flow", rr: 2, max: 36e5 },
  wave3: { name: "Wave 3", fam: "Elliott wave", rr: 2 }, wave5: { name: "Wave 5", fam: "Elliott wave", rr: 1.5 },
  dip: { name: "Dip in a trend", fam: "Quant", rr: 1 }, squeeze: { name: "Squeeze breakout", fam: "Quant", rr: 2 }, big: { name: "Big candle", fam: "Quant", rr: 2 },
  channel: { name: "55-candle breakout", fam: "Quant", rr: 3 }, revert: { name: "Back to average", fam: "Quant", rr: 1.5 },
  sweep: { name: "Liquidity sweep", fam: "Price action", rr: 2 }, fib: { name: "Fib pullback", fam: "Price action", rr: 2 }, gap: { name: "Fair value gap retest", fam: "Price action", rr: 2 }, trend: { name: "Trend pullback", fam: "Price action", rr: 2 },
};
export const HOLD = 48, GATE = 0.16, WARM = 220; // leave after 48 candles; no trade when the spread is more than 16% of the stop; candles needed before the first signal

const ema = (c, n) => { const k = 2 / (n + 1), o = new Float64Array(c.length); let e = c.length ? c[0].close : 0; for (let i = 0; i < c.length; i++) o[i] = e += k * (c[i].close - e); return o; };
const rsi = (c, n) => { const o = new Float64Array(c.length).fill(50); let u = 0, d = 0; for (let i = 1; i < c.length; i++) { const x = c[i].close - c[i - 1].close, a = Math.min(n, i); u = (u * (a - 1) + Math.max(x, 0)) / a; d = (d * (a - 1) + Math.max(-x, 0)) / a; o[i] = u + d ? (100 * u) / (u + d) : 50; } return o; };
/** Highest high / lowest low of the n candles BEFORE each candle. */
const past = (c, n, k, s) => { const o = new Float64Array(c.length), q = []; let h = 0; for (let i = 0; i < c.length; i++) { while (h < q.length && q[h] < i - n) h++; o[i] = h < q.length ? c[q[h]][k] : NaN; while (q.length > h && s * c[q.at(-1)][k] <= s * c[i][k]) q.pop(); q.push(i); } return o; };

/** Running numbers for every candle. bars: { openTime, open, high, low, close, volume, delta }. */
export function context(symbol, bars, tf, now) {
  const b = bars.filter((x) => tf >= 864e5 || !closed(symbol, x.openTime)), n = b.length, F = () => new Float64Array(n);
  const x = { symbol, b, tf, now, ar: F(), ad: F(), av: F(), ma: F(), sd: F(), cvd: F(), vw: F(), pH: F(), pL: F(), e20: ema(b, 20), e50: ema(b, 50), e200: ema(b, 200), r2: rsi(b, 2), hi: past(b, 20, "high", 1), lo: past(b, 20, "low", -1), H: past(b, 55, "high", 1), L: past(b, 55, "low", -1) };
  let r = 0, a = 0, v = 0, m = 0, q = 0, cv = 0, day = -1, pv = 0, vv = 0, dh = NaN, dl = NaN, ph = NaN, pl = NaN;
  const dayNo = (t) => Math.floor((t + (symbol === "BTCUSDT" || symbol === "ETHUSDT" ? 0 : 72e5)) / 864e5);
  for (let i = 0; i < n; i++) {
    const c = b[i], k = Math.min(20, i) || 1; x.ar[i] = r / k; x.ad[i] = a / k; x.av[i] = v / k;
    r += c.high - c.low; a += Math.abs(c.delta); v += c.volume; m += c.close; q += c.close * c.close;
    if (i >= 20) { const p = b[i - 20]; r -= p.high - p.low; a -= Math.abs(p.delta); v -= p.volume; m -= p.close; q -= p.close * p.close; }
    const w = Math.min(20, i + 1); x.ma[i] = m / w; x.sd[i] = Math.sqrt(Math.max(0, q / w - (m / w) ** 2)); x.cvd[i] = cv += c.delta;
    const d = dayNo(c.openTime); if (d !== day) { day = d; pv = vv = 0; ph = dh; pl = dl; dh = -Infinity; dl = Infinity; }
    dh = Math.max(dh, c.high); dl = Math.min(dl, c.low); pv += ((c.high + c.low + c.close) / 3) * c.volume; vv += c.volume; x.vw[i] = vv ? pv / vv : c.close; x.pH[i] = tf < 144e5 ? ph : x.hi[i]; x.pL[i] = tf < 144e5 ? pl : x.lo[i];
  }
  return x;
}

// ---- swings (same zigzag as the Elliott wave bot) ----
/** One pass over all candles; a swing is known only from the candle that confirms it. Size = 2 x the usual range at that moment. */
function swings(x) {
  const { b, ar } = x, piv = [], at = new Int32Array(b.length); let dir = 0, e = 0, lo = 0, hi = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i], s = 2 * ar[i];
    if (i < 21) { if (c.high > b[hi].high) hi = i; if (c.low < b[lo].low) lo = i; }
    else if (!dir) { if (c.high > b[hi].high) hi = i; if (c.low < b[lo].low) lo = i; if (b[hi].high - b[lo].low >= s) { dir = hi > lo ? 1 : -1; piv.push(dir > 0 ? { i: lo, p: b[lo].low, k: -1 } : { i: hi, p: b[hi].high, k: 1 }); e = dir > 0 ? hi : lo; } }
    else if (dir > 0) { if (c.high > b[e].high) e = i; else if (b[e].high - c.low >= s) { piv.push({ i: e, p: b[e].high, k: 1 }); dir = -1; e = i; } }
    else if (c.low < b[e].low) e = i; else if (c.high - b[e].low >= s) { piv.push({ i: e, p: b[e].low, k: -1 }); dir = 1; e = i; }
    at[i] = piv.length;
  }
  return { piv, at };
}

const top = (c) => (c.high > c.low ? (c.close - c.low) / (c.high - c.low) : 0.5);
const near = (x, i, v) => x.b[i].low <= v && x.b[i].high >= v;
// Each rule looks at finished candle i and returns { d: 1 | -1, st: price behind which the idea is wrong } or null.
const RULES = {
  flowbreak(x, i) { const c = x.b[i]; if (c.volume < 1.5 * x.av[i]) return; if (c.close > x.hi[i] && c.delta >= 1.5 * x.ad[i] && top(c) >= 0.67) return { d: 1, st: c.low }; if (c.close < x.lo[i] && c.delta <= -1.5 * x.ad[i] && top(c) <= 0.33) return { d: -1, st: c.high }; },
  absorb(x, i) { const c = x.b[i]; if (c.volume < 1.2 * x.av[i]) return; if (c.high >= x.hi[i] && c.delta >= 1.5 * x.ad[i] && c.close - c.open <= 0.25 * x.ar[i] && top(c) < 0.5) return { d: -1, st: c.high }; if (c.low <= x.lo[i] && c.delta <= -1.5 * x.ad[i] && c.open - c.close <= 0.25 * x.ar[i] && top(c) > 0.5) return { d: 1, st: c.low }; },
  diverge(x, i) { const c = x.b[i]; for (const d of [1, -1]) { const e = d > 0 ? x.lo[i] : x.hi[i], k = d > 0 ? "low" : "high"; if (d * (c[k] - e) > 0 || d * (c.close - c.open) <= 0) continue; let j = i - 3; while (j > i - 21 && x.b[j][k] !== e) j--; if (j > i - 21 && d * (x.cvd[i] - x.cvd[j]) >= 2 * x.ad[i]) return { d, st: c[k] }; } },
  vwap(x, i) { const c = x.b[i], d = Math.sign(c.close - x.vw[i]); if (!d || d * c.delta < 1.5 * x.ad[i] || d * (c.open - x.vw[i]) > 0) return; for (let j = i - 1; j >= i - 4; j--) if (d * (x.b[j].close - x.vw[j]) >= 0) return; return { d, st: d > 0 ? c.low : c.high }; },
  wave3(x, i) { const n = x.sw.at[i], P = x.sw.piv; if (n < 3) return; const [a, w, z] = P.slice(n - 3, n), d = w.k, c = x.b[i]; if (i - z.i > 24 || d * (z.p - a.p) <= 0) return; const m = (z.p - a.p) / (z.i - a.i), L = (j) => Math.max(d * (w.p + m * (j - w.i)), d * w.p) + 0.1 * x.ar[i]; if (d * c.close > L(i) && d * x.b[i - 1].close <= L(i - 1)) return { d, st: z.p }; },
  wave5(x, i) { const n = x.sw.at[i], P = x.sw.piv; if (n < 5) return; const [a, w1, w2, w3, w4] = P.slice(n - 5, n), d = w1.k, c = x.b[i]; if (i - w4.i > 24 || d * (w2.p - a.p) <= 0 || d * (w3.p - w1.p) <= 0 || d * (w4.p - w1.p) <= 0) return; const mid = w4.p + 0.5 * (w3.p - w4.p); if (d * (c.close - mid) > 0 && d * (x.b[i - 1].close - mid) <= 0 && d * (c.close - w3.p) < 0) return { d, st: w4.p }; },
  dip(x, i) { const c = x.b[i]; if (c.close > x.e200[i] && x.r2[i] < 10) return { d: 1, st: c.close - 2 * x.ar[i] }; if (c.close < x.e200[i] && x.r2[i] > 90) return { d: -1, st: c.close + 2 * x.ar[i] }; },
  squeeze(x, i) { const w = (j) => x.sd[j] / x.ma[j], c = x.b[i], z = w(i - 1); let k = 0; if (Math.abs(c.close - x.ma[i - 1]) < 2 * x.sd[i - 1]) return; for (let j = i - 121; j < i - 1; j++) if (w(j) < z) k++; if (k <= 24) return { d: Math.sign(c.close - x.ma[i - 1]), st: x.ma[i - 1] }; },
  big(x, i) { const c = x.b[i], t = top(c); if (c.high - c.low >= 2.5 * x.ar[i] && (t >= 0.8 || t <= 0.2)) { const d = t > 0.5 ? 1 : -1; return { d, st: c.close - d * 1.5 * x.ar[i] }; } },
  channel(x, i) { const c = x.b[i], p = x.b[i - 1]; if (c.close > x.H[i] && p.close <= x.H[i - 1]) return { d: 1, st: c.close - 2 * x.ar[i] }; if (c.close < x.L[i] && p.close >= x.L[i - 1]) return { d: -1, st: c.close + 2 * x.ar[i] }; },
  revert(x, i) { const c = x.b[i], p = x.b[i - 1], z = (p.close - x.ma[i - 1]) / (x.sd[i - 1] || Infinity), y = (c.close - x.ma[i]) / (x.sd[i] || Infinity); if (Math.abs(z) >= 2.3 && Math.abs(y) < 2 && z * (c.close - c.open) < 0) return { d: -Math.sign(z), st: z > 0 ? Math.max(c.high, p.high) : Math.min(c.low, p.low) }; },
  sweep(x, i) { const c = x.b[i], e = 0.1 * x.ar[i]; if (c.high > x.pH[i] + e && c.close < x.pH[i] && c.open < x.pH[i] && top(c) < 0.4) return { d: -1, st: c.high }; if (c.low < x.pL[i] - e && c.close > x.pL[i] && c.open > x.pL[i] && top(c) > 0.6) return { d: 1, st: c.low }; },
  fib(x, i) { const n = x.sw.at[i], P = x.sw.piv; if (n < 2) return; const [a, z] = P.slice(n - 2, n), d = z.k, c = x.b[i], g = z.p - a.p; if (i - z.i > 30 || d * (x.e50[i] - x.e200[i]) <= 0 || Math.abs(g) < 4 * x.ar[i]) return; const f = d > 0 ? c.low : c.high; if (d * (f - (z.p - 0.5 * g)) <= 0 && d * (c.close - (z.p - 0.618 * g)) > 0 && d * (c.close - c.open) > 0 && d * (x.b[i - 1].close - x.b[i - 1].open) < 0) return { d, st: z.p - 0.786 * g }; },
  gap(x, i) { const c = x.b[i]; for (let j = i - 2; j >= i - 20; j--) { const m = x.b[j], d = Math.sign(m.close - m.open); if (Math.abs(m.close - m.open) < 1.5 * x.ar[j]) continue; const A = d > 0 ? x.b[j - 1].high : x.b[j - 1].low, B = d > 0 ? x.b[j + 1].low : x.b[j + 1].high; if (d * (B - A) < 0.2 * x.ar[j]) continue; let used = false; for (let k = j + 2; k < i; k++) if (near(x, k, B) || d * (x.b[k].close - B) < 0) { used = true; break; } if (used) continue; if (near(x, i, B) && d * (c.close - B) > 0) return { d, st: A }; } },
  trend(x, i) { const c = x.b[i], d = Math.sign(x.e50[i] - x.e200[i]); if (d * (x.e20[i] - x.e50[i]) <= 0 || d * (x.b[i - 1].close - x.e20[i - 1]) > 0) return; if (d * (c.close - x.e20[i]) > 0 && d * (c.close - c.open) > 0 && (d > 0 ? top(c) : 1 - top(c)) >= 0.67) return { d, st: d > 0 ? Math.min(c.low, x.b[i - 1].low) : Math.max(c.high, x.b[i - 1].high) }; },
};

/** Every signal on these candles. days = { list, upto, big } (zones.js) switches the two zone rules on. Newest candle may still be open: it is skipped.
 *  from: first candle time wanted. Returns [{ i, t, strat, d, entry, stop, dist, target, ... }], entry = the close (the test enters at the next open). */
export function signals(x, { days = null, from = 0, only = null } = {}) {
  const { b, tf } = x, out = [], n = b.length; x.sw ??= swings(x);
  const ok = (k) => (!only || only.includes(k)) && tf <= (STRATS[k].max ?? Infinity), add = (i, k, s) => {
    const c = b[i], ar = x.ar[i], raw = s.d * (c.close - s.st) + 0.1 * ar; if (!(ar > 0) || raw <= 0 || raw > 4 * ar) return; const dist = Math.max(raw, ar);
    out.push({ i, t: c.openTime + tf, strat: k, d: s.d, entry: c.close, dist, stop: c.close - s.d * dist, target: c.close + s.d * dist * STRATS[k].rr, text: s.text ?? "" });
  };
  const keys = Object.keys(RULES).filter(ok); let i = WARM; if (from) { let lo = WARM, hi = n; while (lo < hi) { const m = (lo + hi) >> 1; b[m].openTime < from ? (lo = m + 1) : (hi = m); } i = lo; }
  const first = i; for (; i < n && b[i].openTime + tf <= x.now; i++) for (const k of keys) { const s = RULES[k](x, i); if (s) add(i, k, s); }
  if (days?.list.length) {
    if (ok("bubble")) for (const [j, s] of prepareBubbles(x.symbol, b, tf, days.list, days.big, days.upto, x.now).sig) if (j >= first) add(j, "bubble", s);
    if (ok("zone")) for (const [j, s] of prepareZones(x.symbol, b.map((c) => ({ ...c, closeTime: c.openTime + tf })), days, x.now).sig) if (j >= first) add(j, "zone", s);
  }
  return out.sort((p, q) => p.i - q.i);
}

/** What the order flow and the trend say at the moment of a signal, each from about -1 (against) to +1 (with it). */
export function readings(x, s, spread, all = []) {
  const { i, d } = s, c = x.b[i], cl = (v) => Math.max(-1, Math.min(1, v)); let f5 = 0, f20 = 0; for (let j = i - 19; j <= i; j++) { f20 += x.b[j].delta; if (j > i - 5) f5 += x.b[j].delta; }
  let agree = 0; const seen = new Set([STRATS[s.strat].fam]); for (const o of all) if (o.i >= i - 3 && o.i <= i && !seen.has(STRATS[o.strat].fam)) { seen.add(STRATS[o.strat].fam); agree += o.d * d; }
  return { now: cl((d * c.delta) / (2 * x.ad[i] || 1)), hour: cl((d * f5) / (5 * x.ad[i] || 1)), day: cl((d * f20) / (10 * x.ad[i] || 1)), trend: Math.sign(d * (x.e50[i] - x.e200[i])), side: Math.sign(d * (c.close - x.e200[i])), value: cl((d * (x.vw[i] - c.close)) / (2 * x.ar[i])), volume: cl(c.volume / (x.av[i] || 1) - 1), agree: cl(agree / 2), cost: Math.min(1, spread / s.dist / GATE) };
}
/** Result of taking a signal at the next open, in multiples of the risk. cost in price, night = overnight fee as a share of the price. */
export function outcome(x, s, spread, night = 0) {
  const { b, tf } = x, n = s.i + 1; if (n >= b.length) return null; const e = b[n].open, stop = e - s.d * s.dist, tgt = e + s.d * s.dist * STRATS[s.strat].rr;
  for (let j = n; j < b.length; j++) { const c = b[j]; let px = null, why = "";
    if (s.d * (c.open - stop) <= 0) (px = c.open), (why = "stop"); else if (s.d > 0 ? c.low <= stop : c.high >= stop) (px = stop), (why = "stop"); else if (s.d > 0 ? c.high >= tgt : c.low <= tgt) (px = tgt), (why = "target"); else if (j - n >= HOLD - 1) (px = c.close), (why = "time");
    if (px !== null) { const nights = Math.floor((c.openTime - 7.92e7) / 864e5) - Math.floor((b[n].openTime - 7.92e7) / 864e5); return { r: (s.d * (px - e) - spread - nights * night * e) / s.dist, why, j, open: b[n].openTime, end: c.openTime + tf, exit: px, entry: e }; }
  }
  return null;
}
