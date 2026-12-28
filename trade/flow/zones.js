// Yesterday's zones and the 5-day direction. Same formula as the 28 Dec 2026 test (deepcharts-clone/test/zones_backtest.mjs).
import { get } from "./feed.js";
const DAY = 864e5, HOUR = 36e5, BIN = Math.log(1.0005);
const isGold = (symbol) => symbol === "XAUUSDT";
/** Trading day number. Bitcoin's day starts 00:00 UTC, gold's 22:00 UTC. */
export const dayOf = (symbol, t) => Math.floor((t + (isGold(symbol) ? 2 * HOUR : 0)) / DAY);
/** Gold weekend, Friday 22:00 to Sunday 23:00 UTC: thin trading that would distort the zones. */
export const closed = (symbol, t) => { if (!isGold(symbol)) return false; const h = (t / HOUR + 72) % 168; return h >= 118 && h < 167; };

/** One finished day from one-minute rows [time, open, high, low, close, volume]. */
export function profile(rows) {
  const P = new Map(); let hi = -Infinity, lo = Infinity, tot = 0;
  for (const [, , h, l, , v] of rows) {
    hi = Math.max(hi, h); lo = Math.min(lo, l); tot += v;
    const a = Math.floor(Math.log(l) / BIN), z = Math.floor(Math.log(h) / BIN);
    for (let q = a; q <= z; q++) P.set(q, (P.get(q) || 0) + v / (z - a + 1));
  }
  let poc = 0, m = -1; for (const [q, v] of P) if (v > m) (m = v), (poc = q);
  const top = Math.max(...P.keys()), bot = Math.min(...P.keys()); let a = poc, z = poc, s = m;
  while (s < 0.7 * tot && (a > bot || z < top)) { const u = z < top ? P.get(z + 1) || 0 : -1, w = a > bot ? P.get(a - 1) || 0 : -1; if (u >= w) { z++; s += u; } else { a--; s += w; } }
  return { hi, lo, vah: Math.exp((z + 1) * BIN), val: Math.exp(a * BIN), poc: Math.exp((poc + 0.5) * BIN) };
}
/** Zones for trading day `day`, from finished days only. dir: +1 value stepping up, -1 down, 0 mixed, null not enough days. */
export function zonesFor(symbol, rows, day) {
  const by = new Map();
  for (const r of rows) { const d = dayOf(symbol, r[0]); if (d >= day || closed(symbol, r[0])) continue; if (!by.has(d)) by.set(d, []); by.get(d).push(r); }
  const days = [...by.keys()].sort((a, b) => a - b).slice(-5).map((d) => profile(by.get(d)));
  if (!days.length) return null;
  let dir = null;
  if (days.length === 5) { const m = days.map((d) => (d.vah + d.val) / 2); let up = 0; for (let i = 1; i < 5; i++) if (m[i] > m[i - 1]) up++; dir = up >= 3 && m[4] > m[0] ? 1 : up <= 1 && m[4] < m[0] ? -1 : 0; }
  return { day, from: [...by.keys()].sort((a, b) => a - b).at(-1), dir, ...days[4] ?? days.at(-1) };
}
export const listOf = (z) => [["Previous day high", z.hi], ["Value area high", z.vah], ["Most traded price", z.poc], ["Value area low", z.val], ["Previous day low", z.lo]].map(([name, price]) => ({ name, price }));

const have = {}, busy = {}, wait = {};
/** Today's zones, or null while loading. Loads once per market and trading day, then keeps them in this browser. */
export function zones(symbol, now = Date.now()) {
  const day = dayOf(symbol, now), key = "flow-zones-" + symbol;
  if (have[symbol]?.day === day) return have[symbol];
  try { const s = JSON.parse(localStorage[key]); if (s.day === day && s.from && s.hi > 0) return (have[symbol] = s); } catch {}
  if (!busy[symbol] && now > (wait[symbol] || 0)) {
    busy[symbol] = true;
    load(symbol, day).then((z) => { if (!z) throw 0; have[symbol] = z; try { localStorage[key] = JSON.stringify(z); } catch {} })
      .catch(() => (wait[symbol] = Date.now() + 30000)).finally(() => (busy[symbol] = false));
  }
  return null; // never yesterday's zones on a new day
}
async function load(symbol, day) {
  const end = day * DAY - (isGold(symbol) ? 2 * HOUR : 0), from = end - (isGold(symbol) ? 8 : 5) * DAY, at = [];
  for (let t = from; t < end; t += 6e7) at.push(t);
  const parts = await Promise.all(at.map((t) => get("klines", { symbol, interval: "1m", startTime: t, endTime: Math.min(end, t + 6e7) - 1, limit: 1000 }, 5)));
  const rows = parts.flat().map((k) => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]);
  if (rows.length < ((end - from) / 6e4) * 0.98) throw new Error("candles missing");
  return zonesFor(symbol, rows, day);
}

// ---- finished days for the practice bot's zones rule: a day never changes, so each one is loaded once and kept in this browser ----
export async function dayProfiles(symbol, fromDay, now = Date.now(), fetchRows = minutes) {
  const key = "flow-days-" + symbol, upto = dayOf(symbol, now) - 1, list = []; let kept = {}; try { kept = JSON.parse(localStorage[key]) || {}; } catch {}
  const miss = []; for (let d = fromDay; d <= upto; d++) if (!(d in kept)) miss.push(d);
  try {
    for (let i = 0; i < miss.length; i += 6) await Promise.all(miss.slice(i, i + 6).map(async (d) => {
      const start = d * DAY - (isGold(symbol) ? 2 * HOUR : 0); let open = 0; for (let t = start; t < start + DAY; t += HOUR) if (!closed(symbol, t)) open += 60;
      if (!open) return void (kept[d] = null);
      const rows = (await fetchRows(symbol, start, start + DAY)).filter((r) => !closed(symbol, r[0])); if (rows.length < open * 0.98) throw new Error("Binance candles are missing");
      const { hi, lo, vah, val, poc } = profile(rows); kept[d] = { day: d, hi, lo, vah, val, poc };
    }));
  } finally { try { localStorage[key] = JSON.stringify(kept); } catch {} }
  for (let d = fromDay; d <= upto; d++) if (kept[d]) list.push(kept[d]);
  return { list, upto };
}
async function minutes(symbol, from, to) {
  const at = []; for (let t = from; t < to; t += 6e7) at.push(t);
  return (await Promise.all(at.map((t) => get("klines", { symbol, interval: "1m", startTime: t, endTime: Math.min(to, t + 6e7) - 1, limit: 1000 }, 5)))).flat().map((k) => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]);
}
