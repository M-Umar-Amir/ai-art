// The zones rule for the practice bot, one-hour candles. Same rule as the 28 Dec 2026 test (deepcharts-clone/test/zones_backtest.mjs:
// all three signals, video bias, video exit). Pure numbers: finished candles and finished days only, so nothing shown changes later.
// Entry, at one of yesterday's five zones:
//   break    a candle breaks the zone with strong delta and the next one still closes beyond it -> go with it
//   trapped  strong delta gets nowhere at the zone, then within 3 candles price closes past that candle's other end -> go against it
//   tired    a push to a new extreme loses its delta at the zone and the candle closes back -> go against it
// Not against the 5-day value direction, no sells above / buys below yesterday's value area, no "most traded price" trades inside it.
import { closed, dayOf } from "./zones.js";
export const HOUR = 36e5, ZONE_HOLD = 48;
export const ZONE_TEXT = { with: "Zone break", absorb: "Trapped at zone", exhaust: "Tired at zone" };

/** bars: 1h candles, all closed ones used. days: { list: [{ day, hi, lo, vah, val, poc }], upto: last finished day loaded }. */
export function prepare(symbol, bars, days, now) {
  const b = bars.filter((x) => !closed(symbol, x.openTime)), n = b.length, done = b.findIndex((x) => x.closeTime > now), N = done < 0 ? n : done;
  const x = { b, at: new Map(b.map((c, i) => [c.openTime, i])), ar: [], ad: [], ab: [], ex: [], up: [], touch: [], q: [], trend: [], sig: new Map() }, L = days.list;
  const trendOf = (i) => { if (i < 4) return 0; const m = L.slice(i - 4, i + 1).map((d) => (d.vah + d.val) / 2); let u = 0; for (let j = 1; j < 5; j++) if (m[j] > m[j - 1]) u++; return u >= 3 && m[4] > m[0] ? 1 : u <= 1 && m[4] < m[0] ? -1 : 0; };
  let g = 0;
  for (let i = 0; i < n; i++) {
    const c = b[i], dd = dayOf(symbol, c.openTime); while (g < L.length && L[g].day < dd) g++;
    x.q[i] = g > 0 && dd <= days.upto + 1 ? L[g - 1] : null; x.trend[i] = x.q[i] ? trendOf(g - 1) : 0;
    x.ab[i] = x.ex[i] = x.up[i] = 0; x.touch[i] = false; if (i < 20) { x.ar[i] = x.ad[i] = 0; continue; }
    const p = b.slice(i - 20, i), avg = (f) => p.reduce((s, y) => s + f(y), 0) / 20, ar = (x.ar[i] = avg((y) => y.high - y.low)), ad = (x.ad[i] = avg((y) => Math.abs(y.delta)));
    if (i >= N) continue; // the open candle has no signal yet
    const sd = Math.sign(c.delta); if (Math.abs(c.delta) >= 1.5 * ad && c.volume >= 1.2 * avg((y) => y.volume) && sd * (c.close - c.open) <= 0.25 * ar) x.ab[i] = sd;
    const five = b.slice(i - 5, i), s = five.reduce((t, y) => t + y.delta, 0), mv = b[i - 1].close - b[i - 6].close;
    x.up[i] = mv > 0 && c.high >= Math.max(...five.map((y) => y.high)) ? 1 : mv < 0 && c.low <= Math.min(...five.map((y) => y.low)) ? -1 : 0;
    if (x.up[i] > 0 && s >= 2.5 * ad && c.delta <= 0.25 * ad) x.ex[i] = 1; else if (x.up[i] < 0 && s <= -2.5 * ad && c.delta >= -0.25 * ad) x.ex[i] = -1;
    if (x.q[i]) x.touch[i] = zonesOf(x.q[i]).some(([, z]) => near(c, z, ar));
  }
  for (let i = 26; i < N; i++) { const s = signal(x, i); if (s) x.sig.set(i, s); }
  return x;
}
const zonesOf = (q) => [["hi", q.hi], ["lo", q.lo], ["vah", q.vah], ["val", q.val], ["poc", q.poc]], near = (c, z, ar) => c.low <= z + 0.1 * ar && c.high >= z - 0.1 * ar;

function signal(x, i) {
  const { b } = x, q = x.q[i]; if (!q) return null;
  const c = b[i], p = b[i - 1], Z = zonesOf(q), found = {}, add = (k, d, z, st) => (found[k] ??= { k, d, z, st });
  for (const [z, v] of Z) {
    const rg = p.high - p.low, body = p.close - p.open, d = Math.sign(body);
    if (x.q[i - 1] === q && rg > 0 && d && d * (p.open - v) <= 0 && d * (p.close - v) > 0 && d * (c.close - v) > 0 && d * body >= 0.5 * x.ar[i - 1] && (d > 0 ? p.close - p.low : p.high - p.close) / rg >= 0.67 && d * p.delta >= 1.5 * x.ad[i - 1])
      add("with", d, z, d > 0 ? Math.min(p.low, c.low) : Math.max(p.high, c.high));
    for (let j = i - 1; j >= i - 3; j--) if (x.ab[j] && x.q[j] === q && near(b[j], v, x.ar[j])) {
      const s = -x.ab[j], past = (m) => (s < 0 ? b[m].close < b[j].low : b[m].close > b[j].high); let first = past(i), st = s < 0 ? b[j].high : b[j].low;
      for (let m = j + 1; m <= i; m++) { if (m < i && past(m)) first = false; st = s < 0 ? Math.max(st, b[m].high) : Math.min(st, b[m].low); }
      if (first) { add("absorb", s, z, st); break; }
    }
    const u = x.up[i]; if (u && x.ex[i] === u && near(c, v, x.ar[i]) && u * (c.close - c.open) < 0) add("exhaust", -u, z, u > 0 ? c.high : c.low);
  }
  const s = found.with ?? found.absorb ?? found.exhaust; if (!s || s.d === -x.trend[i]) return null;
  return (c.close > q.vah ? s.d > 0 : c.close < q.val ? s.d < 0 : s.z !== "poc") ? s : null;
}
/** Entry at the open of candle n on the signal of the candle before it: { dir, dist, text } or null. */
export function entryAt(x, n) {
  const s = x.sig.get(n - 1); if (!s) return null;
  return { dir: s.d, dist: Math.max(s.d * (x.b[n].open - s.st) + 0.1 * x.ar[n - 1], x.ar[n - 1]), text: `${ZONE_TEXT[s.k]} ${s.d > 0 ? "up" : "down"}` };
}
/** What finished candle j does to an open trade: { exit: "time" | "signal" } or { stop } (new stop) or null. `m` = the trade's memory. */
export function manage(x, j, t, m, tf = HOUR) {
  const c = x.b[j], d = t.dir; if (c.openTime + tf >= t.until) return { exit: "time" };
  if ((x.ab[j] === d || x.ex[j] === d) && x.touch[j]) return { exit: "signal" };
  let stop = null;
  if (m.on && d * (c.close - m.front) > 0) { const s = m.back - d * 0.1 * x.ar[j]; if (d * (s - t.stop) > 0 && d * (c.close - s) > 0) stop = s; m.on = false; } // trapped traders gave up: stop goes behind them
  if (x.ab[j] === -d) { m.on = true; m.front = d > 0 ? c.high : c.low; m.back = d > 0 ? c.low : c.high; }
  return stop === null ? null : { stop };
}

/** The rule's trades on these candles of length tf: entry, how the stop moved, exit. One at a time, 48 candles at most, no costs. The website,
 *  the chart and the history test (trading-automation/signal-lab) all use this one. */
export function simulateZones(x, now, spread = 0, tf = HOUR) {
  const out = []; let free = 0;
  for (const i of x.sig.keys()) {
    const n = i + 1, c0 = x.b[n]; if (!c0 || n < free) continue; const e = entryAt(x, n); if (spread / e.dist > 0.16) continue;
    const t = { dir: e.dir, entry: c0.open, stop: c0.open - e.dir * e.dist, first: e.dist, opened: c0.openTime, until: c0.openTime + ZONE_HOLD * tf, text: e.text, closed: null, path: [] }, m = {}; t.path.push([c0.openTime, t.stop]); let j = n;
    for (; j < x.b.length; j++) {
      const c = x.b[j], end = c.openTime + tf, live = end > now; let px = null, at = end;
      if (t.dir * (c.open - t.stop) <= 0) { px = c.open; at = c.openTime; t.why = "stop"; } else if (t.dir > 0 ? c.low <= t.stop : c.high >= t.stop) { px = t.stop; t.why = "stop"; }
      else if (live) break; else { const a = manage(x, j, t, m, tf); if (a?.exit) { px = c.close; t.why = a.exit === "time" ? "time limit" : "push ran out at a zone"; } else if (a) { t.stop = a.stop; t.path.push([end, t.stop]); } }
      if (px !== null) { t.exit = px; t.closed = at; t.r = (t.dir * (px - t.entry)) / t.first; break; }
    }
    free = j + 1; out.push(t); if (!t.closed) break;
  }
  return out;
}
