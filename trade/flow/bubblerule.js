// "Bubble at a zone" rule for the practice bot (29 Dec 2026, user's rule). No trend filter of any kind.
//   zone     yesterday's high, low, value area high / low, most traded price
//   bubble   one minute whose net market orders (bought minus sold) are at least K x the average minute volume of the five trading days before.
//            Single orders are only kept by the exchange for 2 days, one-minute numbers for ever, so the replay stays the same.
//   entry    a candle whose largest bubble at a zone points one way, and which closes on that side of the zone, that way -> go with it
//   stop     behind that candle; it then follows: when the other side pushes (bubble or strong delta) and is rejected, it moves behind that push
// Pure numbers, finished candles only: nothing shown changes later.
import { closed, dayOf } from "./zones.js";
export const BIG = 6, HOLD_MS = 48 * 36e5;
const names = { hi: "previous day high", lo: "previous day low", vah: "value area high", val: "value area low", poc: "most traded price" };

/** Big minutes of one day. rows: [t, o, h, l, c, volume, delta]; prev: { vol, min } of the five trading days before. */
export function bigMinutes(rows, prev, k = 3) {
  const avg = prev && prev.min ? prev.vol / prev.min : 0; if (!avg) return [];
  return rows.filter((r) => Math.abs(r[6]) >= k * avg).map((r) => [r[0], +(r[6] / avg).toFixed(2), r[3], r[2]]); // time, signed size, low, high
}
/** bars: candles of length tf (openTime, open, high, low, close, volume, delta). days: [{ day, hi, lo, vah, val, poc }]. big: sorted bigMinutes. */
export function prepareBubbles(symbol, bars, tf, days, big, upto, now, opt = {}) {
  const K = opt.k ?? BIG, mode = opt.mode ?? "confirm", b = bars.filter((x) => !closed(symbol, x.openTime)), x = { b, tf, at: new Map(b.map((c, i) => [c.openTime, i])), ar: [], push: [], sig: new Map() };
  let g = 0, p = 0, r = 0, a = 0; const n = b.length;
  for (let i = 0; i < n; i++) {
    const c = b[i], dd = dayOf(symbol, c.openTime); while (g < days.length && days[g].day < dd) g++;
    const q = g > 0 && dd <= upto + 1 ? days[g - 1] : null; x.push[i] = 0; x.ar[i] = i >= 20 ? r / 20 : 0; const ad = i >= 20 ? a / 20 : 0;
    r += c.high - c.low; a += Math.abs(c.delta); if (i >= 20) { r -= b[i - 20].high - b[i - 20].low; a -= Math.abs(b[i - 20].delta); }
    while (p < big.length && big[p][0] < c.openTime) p++;
    if (i < 20 || c.openTime + tf > now) continue;
    const mine = []; for (let j = p; j < big.length && big[j][0] < c.openTime + tf; j++) if (Math.abs(big[j][1]) >= K) mine.push(big[j]);
    const up = Math.max(0, ...mine.map((m) => m[1])), dn = Math.max(0, ...mine.map((m) => -m[1]));
    x.push[i] = up > dn ? 1 : dn > up ? -1 : Math.abs(c.delta) >= 1.5 * ad ? Math.sign(c.delta) : 0;
    if (!q || !mine.length) continue; const e = 0.1 * x.ar[i]; let best = null;
    for (const z of ["hi", "lo", "vah", "val", "poc"]) for (const m of mine) if (m[2] <= q[z] + e && m[3] >= q[z] - e && (!best || Math.abs(m[1]) > Math.abs(best.size))) best = { size: m[1], z, v: q[z], t: m[0] };
    if (!best) continue; let d = Math.sign(best.size);
    if (mode === "react") d = Math.sign(c.close - best.v);
    if (mode !== "follow" && !(d * (c.close - best.v) > 0 && d * (c.close - c.open) > 0)) continue;
    x.sig.set(i, { d, z: best.z, size: Math.abs(best.size), text: `${best.size > 0 ? "Buy" : "Sell"} bubble at ${names[best.z]}`, st: d > 0 ? Math.min(c.low, best.v) : Math.max(c.high, best.v) });
  }
  return x;
}
/** Entry at the open of candle n on the signal of the candle before it. */
export function bubbleEntry(x, n) { const s = x.sig.get(n - 1); return s ? { dir: s.d, dist: Math.max(s.d * (x.b[n].open - s.st) + 0.1 * x.ar[n - 1], x.ar[n - 1]), text: s.text } : null; }
/** Finished candle j of an open trade: new stop behind a rejected push of the other side, or null. m = the trade's memory. */
export function follow(x, j, t, m) {
  const c = x.b[j], d = t.dir, ext = d > 0 ? c.low : c.high; let out = null;
  if (m.on) { m.back = d > 0 ? Math.min(m.back, ext) : Math.max(m.back, ext); if (d * (c.close - m.front) > 0) { out = m.back; m.on = false; } }
  if (x.push[j] === -d) {
    const rg = c.high - c.low, end = d > 0 ? c.close - c.low : c.high - c.close;
    if (rg > 0 && d * (c.close - c.open) > 0 && end / rg >= 0.67) { out = ext; m.on = false; } // pushed and rejected inside one candle
    else { m.on = true; m.front = d > 0 ? c.high : c.low; m.back = ext; }
  }
  if (out === null) return null; const s = out - d * 0.1 * x.ar[j];
  return d * (s - t.stop) > 0 && d * (c.close - s) > 0 ? { stop: s } : null;
}
/** The rule's trades on these candles, for drawing: entry, how the stop moved, exit. One at a time, 48 hours at most (if that ends in a
 * weekend: the first price after it), no costs. */
export function simulate(x, now, spread = 0) {
  const out = [], n = x.b.length; let free = 0;
  for (const i of x.sig.keys()) {
    const c0 = x.b[i + 1]; if (!c0 || i + 1 < free) continue; const s = bubbleEntry(x, i + 1), until = c0.openTime + HOLD_MS; if (spread / s.dist > 0.16) continue; const t = { dir: s.dir, entry: c0.open, stop: c0.open - s.dir * s.dist, first: s.dist, opened: c0.openTime, text: s.text, closed: null, path: [] }, m = {}; let j = i + 1;
    t.path.push([c0.openTime, t.stop]);
    for (; j < n; j++) { const c = x.b[j], live = c.openTime + x.tf > now; let px = null;
      if (t.dir * (c.open - t.stop) <= 0 || c.openTime >= until) px = c.open; else if (t.dir > 0 ? c.low <= t.stop : c.high >= t.stop) px = t.stop; else if (!live && c.openTime + x.tf >= until) px = c.close;
      if (px !== null) { t.exit = px; t.closed = c.openTime >= until ? c.openTime : c.openTime + x.tf; t.r = (t.dir * (px - t.entry)) / t.first; break; }
      if (live) break; const a = follow(x, j, t, m); if (a) { t.stop = a.stop; t.path.push([c.openTime + x.tf, t.stop]); } }
    free = j + 1; out.push(t); if (!t.closed) break;
  }
  return out;
}
