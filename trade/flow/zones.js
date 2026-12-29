// Yesterday's zones. Same formula as the 28 Dec 2026 test (deepcharts-clone/test/zones_backtest.mjs).
import { get } from "./feed.js";
import { bigMinutes, BIG } from "./bubblerule.js";
const DAY = 864e5, HOUR = 36e5, BIN = Math.log(1.0005);
const isMetal = (symbol) => symbol === "XAUUSDT" || symbol === "XAGUSDT";
/** Trading day number. Bitcoin's day starts 00:00 UTC, gold's and silver's 22:00 UTC. */
export const dayOf = (symbol, t) => Math.floor((t + (isMetal(symbol) ? 2 * HOUR : 0)) / DAY);
/** Metals weekend, Friday 22:00 to Sunday 23:00 UTC: thin trading that would distort the zones. */
export const closed = (symbol, t) => { if (!isMetal(symbol)) return false; const h = (t / HOUR + 72) % 168; return h >= 118 && h < 167; };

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
export const listOf = (z) => [["Previous day high", z.hi], ["Value area high", z.vah], ["Most traded price", z.poc], ["Value area low", z.val], ["Previous day low", z.lo]].map(([name, price]) => ({ name, price }));

/** Days to load before the first one that needs signals: five trading days for the usual size, over weekends and holidays. */
export const BACK = 17;
const have = {}, busy = {}, wait = {};
/** Today's zones, or null while loading. Built from the finished days below, so every market and day loads once. */
export function zones(symbol, now = Date.now()) {
  const day = dayOf(symbol, now);
  if (have[symbol]?.day === day) return have[symbol];
  if (!busy[symbol] && now > (wait[symbol] || 0)) {
    busy[symbol] = true;
    dayProfiles(symbol, day - BACK, now).then(({ list, big }) => { if (!list.length) throw 0; have[symbol] = { day, from: list.at(-1).day, ...list.at(-1), day, days: list, big }; })
      .catch(() => (wait[symbol] = Date.now() + 30000)).finally(() => (busy[symbol] = false));
  }
  return null; // never yesterday's zones on a new day
}

// ---- finished days: a day never changes, so each one is loaded once and kept in this browser ----
/** The usual size: volume and minutes of the last five finished trading days. One day was not enough: after a quiet holiday everything looked big. */
export const usual = (days) => { const l = days.slice(-5); return l.length < 5 ? null : { vol: l.reduce((s, d) => s + d.vol, 0), min: l.reduce((s, d) => s + d.min, 0) }; };
/** list: zones per trading day. big: minutes with a big one-sided push (bubblerule.js), compared with the five trading days before. */
export async function dayProfiles(symbol, fromDay, now = Date.now(), fetchRows = minutes) {
  const key = "flow-days2-" + symbol, upto = dayOf(symbol, now) - 1, list = [], big = []; let kept = {}; try { kept = JSON.parse(localStorage[key]) || {}; } catch {}
  const before = (d) => { const l = []; for (let q = d - 1; l.length < 5; q--) { if (!(q in kept)) return null; if (kept[q]) l.push(kept[q]); } return usual(l); }; // null: not all five are loaded
  for (;;) { // a second round when a day that failed earlier has come in and the days after it can now be judged
  const miss = [], fresh = {}; for (let d = fromDay; d <= upto; d++) if (!(d in kept) || (kept[d] && !kept[d].big && before(d))) miss.push(d);
  if (!miss.length) break;
  try {
    for (let i = 0; i < miss.length; i += 6) { const got = await Promise.allSettled(miss.slice(i, i + 6).map(async (d) => {
      const start = d * DAY - (isMetal(symbol) ? 2 * HOUR : 0); let open = 0; for (let t = start; t < start + DAY; t += HOUR) if (!closed(symbol, t)) open += 60;
      if (!open) return void (kept[d] = null);
      const rows = (await fetchRows(symbol, start, start + DAY)).filter((r) => !closed(symbol, r[0])); if (rows.length < open * 0.98) throw new Error("Binance candles are missing");
      const { hi, lo, vah, val, poc } = profile(rows); fresh[d] = rows; kept[d] = { day: d, hi, lo, vah, val, poc, vol: rows.reduce((s, r) => s + r[5], 0), min: rows.length };
    })), bad = got.find((x) => x.status === "rejected"); if (bad) throw bad.reason; }
  } finally {
    for (const d of Object.keys(fresh).map(Number).sort((a, b) => a - b)) { const p = before(d); if (p) kept[d].big = bigMinutes(fresh[d], p, BIG); }
    try { localStorage[key] = JSON.stringify(kept); } catch {}
  }
  }
  for (let d = fromDay; d <= upto; d++) if (kept[d]) { const { big: b, ...x } = kept[d]; list.push(x); if (b) big.push(...b); }
  return { list, upto, big };
}
const today = {};
/** Today's big minutes so far, finished minutes only. Asks the exchange for new minutes at most once every 20 seconds. */
export async function todayBig(symbol, days, now = Date.now()) {
  const day = dayOf(symbol, now); let s = today[symbol]; if (s?.day !== day) s = today[symbol] = { day, rows: [], at: 0 };
  if (now - s.at > 20000) { s.at = now; const from = s.rows.length ? s.rows.at(-1)[0] + 6e4 : day * DAY - (isMetal(symbol) ? 2 * HOUR : 0); try { if (from + 6e4 <= now) for (const r of await minutes(symbol, from, now)) if (r[0] + 6e4 <= now && r[0] > (s.rows.at(-1)?.[0] ?? 0)) s.rows.push(r); } catch (e) { s.at = 0; throw e; } }
  return bigMinutes(s.rows.filter((r) => !closed(symbol, r[0])), usual(days), BIG);
}
async function minutes(symbol, from, to) {
  const at = []; for (let t = from; t < to; t += 6e7) at.push(t);
  return (await Promise.all(at.map((t) => get("klines", { symbol, interval: "1m", startTime: t, endTime: Math.min(to, t + 6e7) - 1, limit: 1000 }, 5)))).flat().map((k) => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5], 2 * k[9] - k[5]]);
}
