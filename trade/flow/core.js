// Pure logic: candle merging, order book, heatmap samples, labels. No DOM, no network.
import { rowKey, rowPrice, regroupRows } from "./lib/footprint.js";

/** Join two candles of the same bucket and row size; `a` is the earlier part. */
export function mergeCandles(a, b, row, openTime = a.openTime, closeTime = a.closeTime) {
  const rows = new Map();
  for (const c of [a, b]) for (const l of c.levels) {
    const k = rowKey(l.price, row), r = rows.get(k);
    if (r) { r.bid += l.bid; r.ask += l.ask; } else rows.set(k, { price: rowPrice(k, row), bid: l.bid, ask: l.ask });
  }
  const levels = [...rows.values()].sort((x, y) => x.price - y.price);
  let poc = a.poc, best = -1;
  for (const l of levels) if (l.bid + l.ask > best) { best = l.bid + l.ask; poc = l.price; }
  return {
    openTime, closeTime, open: a.open, close: b.close, high: Math.max(a.high, b.high), low: Math.min(a.low, b.low),
    levels, poc, volume: a.volume + b.volume, buyVolume: a.buyVolume + b.buyVolume, sellVolume: a.sellVolume + b.sellVolume,
    delta: a.delta + b.delta, minDelta: Math.min(a.minDelta, a.delta + b.minDelta), maxDelta: Math.max(a.maxDelta, a.delta + b.maxDelta),
    trades: a.trades + b.trades,
  };
}

/** Concatenate two candle lists where `newer` continues `older`, joining a shared bucket. */
export function joinCandles(older, newer, row) {
  if (!older.length) return newer;
  if (!newer.length) return older;
  const a = older[older.length - 1], b = newer[0];
  if (a.openTime !== b.openTime) return older.concat(newer);
  return older.slice(0, -1).concat([mergeCandles(a, b, row)], newer.slice(1));
}

/** One-minute base candles to a longer timeframe and coarser rows. */
export function toTimeframe(base, tf, baseRow, row) {
  const out = [];
  let cur = null;
  for (const c of base) {
    const start = Math.floor(c.openTime / tf) * tf;
    if (cur && cur.openTime === start) cur = out[out.length - 1] = mergeCandles(cur, c, baseRow);
    else out.push((cur = { ...c, openTime: start, closeTime: start + tf }));
  }
  return row === baseRow ? out : out.map((c) => regroupRows(c, baseRow, row));
}

/** Longer charts: finished exchange candles first, then candles built from minutes, starting at the first one the minutes cover fully. */
export function hourly(hours, minutes, baseRow, row, H = 36e5) {
  if (!minutes.length) return hours;
  const first = Math.ceil(minutes[0].openTime / H) * H, old = hours.filter((h) => h.openTime < first), from = old.at(-1)?.closeTime ?? 0;
  return old.concat(toTimeframe(minutes.filter((c) => c.openTime >= from), H, baseRow, row));
}

/** Local copy of the exchange order book (Binance USD-M futures sequence rules). */
export class Book {
  constructor() { this.reset(); }
  reset() { this.bids = new Map(); this.asks = new Map(); this.last = null; this.ready = false; this.buf = []; }
  static put(side, list) { for (const [p, q] of list) { const n = +q; if (n > 0) side.set(+p, n); else side.delete(+p); } }
  /** Returns false when an update is missing and a new snapshot is needed. */
  update(d) {
    if (!this.ready) { this.buf.push(d); if (this.buf.length > 3000) this.buf.shift(); return true; }
    if (this.fresh) {
      if (d.u < this.last) return true;
      if (d.U > this.last) return false;
      this.fresh = false;
    } else if (d.pu !== this.last) return false;
    Book.put(this.bids, d.b); Book.put(this.asks, d.a); this.last = d.u;
    return true;
  }
  snapshot(s) {
    const buf = this.buf; this.reset();
    Book.put(this.bids, s.bids); Book.put(this.asks, s.asks);
    this.last = s.lastUpdateId; this.ready = true; this.fresh = true;
    for (const d of buf) if (!this.update(d)) return false;
    return true;
  }
  best() {
    let b = -Infinity, a = Infinity;
    for (const p of this.bids.keys()) if (p > b) b = p;
    for (const p of this.asks.keys()) if (p < a) a = p;
    return this.ready && b < a && Number.isFinite(a - b) ? { bid: b, ask: a, mid: (a + b) / 2 } : null;
  }
  near(lo, hi) {
    const f = (m) => { const o = []; for (const e of m) if (e[0] >= lo && e[0] <= hi) o.push(e); return o; };
    return { bids: f(this.bids), asks: f(this.asks) };
  }
  /** Resting size per row within `half` rows of the mid, for one heatmap column. */
  sample(t, row, half) {
    const q = this.best(); if (!q) return null;
    const k0 = rowKey(q.mid, row) - half, v = new Float32Array(2 * half + 1);
    for (const m of [this.bids, this.asks]) for (const [p, n] of m) { const i = rowKey(p, row) - k0; if (i >= 0 && i < v.length) v[i] += n; }
    return { t, k0, v };
  }
}

/**
 * Big market orders for the bubbles. The exchange reports one order as several fills, so fills on the same side
 * within 50 ms are joined. Orders below `min` are dropped; the newest one stays open until the next order starts.
 */
export class Orders {
  constructor(min) { this.min = min; this.list = []; this.cur = null; }
  add(trades) {
    for (const t of trades) {
      const c = this.cur, dir = t.isBuyerMaker ? -1 : 1;
      if (c && c.dir === dir && t.time - c.time <= 50) { c.price = (c.price * c.qty + t.price * t.qty) / (c.qty + t.qty); c.qty += t.qty; continue; }
      if (c && c.qty >= this.min) this.list.push(c);
      this.cur = { time: t.time, dir, price: t.price, qty: t.qty };
    }
    return this;
  }
  all() { return this.cur && this.cur.qty >= this.min ? this.list.concat(this.cur) : this.list; }
  prepend(older) { this.list = older.all().concat(this.list); }
  trim(from) { if (this.list.length && this.list[0].time < from) this.list = this.list.filter((o) => o.time >= from); }
}

export const LABEL_VERSION = "v1";
const WARM = 21; // 20 earlier candles plus the first, which may be partial
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/**
 * Our own guesses at the video's labels; DeepCharts publishes no rules. Not tested as trade signals.
 * Uses CLOSED candles only and a fixed look-back, so a printed label never changes.
 *   Control    strong delta, and price closes near the extreme in the same direction
 *   Defense    strong selling into a 10-candle low that closes in the upper half (mirror for sells)
 *   Exhaustion new 10-candle high while buying has faded (mirror for lows)
 *   Shift      strong delta the other way within 3 candles of a defense or exhaustion
 * dir: +1 leans up, -1 leans down.
 */
function setup(c, i) {
  const x = c[i], prev = c.slice(i - 20, i), ten = c.slice(i - 10, i);
  const ad = mean(prev.map((p) => Math.abs(p.delta))), av = mean(prev.map((p) => p.volume)), ar = mean(prev.map((p) => p.high - p.low));
  const range = x.high - x.low;
  if (!(ad > 0) || !(range > 0)) return { ad, kind: null };
  const pos = (x.close - x.low) / range, body = x.close - x.open;
  const hi = Math.max(...ten.map((p) => p.high)), lo = Math.min(...ten.map((p) => p.low));
  let r = null;
  if (x.delta <= -ad && x.volume >= 1.2 * av && x.low <= lo && pos >= 0.5) r = ["Buy defense", 1, "defense"];
  else if (x.delta >= ad && x.volume >= 1.2 * av && x.high >= hi && pos <= 0.5) r = ["Sell defense", -1, "defense"];
  else if (x.delta >= 1.5 * ad && body >= 0.5 * ar && pos >= 0.67) r = ["Buy control", 1, "control"];
  else if (x.delta <= -1.5 * ad && -body >= 0.5 * ar && pos <= 0.33) r = ["Sell control", -1, "control"];
  else if (x.high > hi && x.delta <= 0.25 * ad) r = ["Buy exhaustion", -1, "exhaustion"];
  else if (x.low < lo && x.delta >= -0.25 * ad) r = ["Sell exhaustion", 1, "exhaustion"];
  return r ? { ad, text: r[0], dir: r[1], kind: r[2] } : { ad, kind: null };
}

export function labelsFor(candles) {
  const out = [], s = [];
  for (let i = WARM; i < candles.length; i++) {
    const x = candles[i];
    s[i] = setup(candles, i);
    if (i < WARM + 3) continue;
    let l = s[i].kind ? { text: s[i].text, dir: s[i].dir, kind: s[i].kind } : null;
    for (let j = i - 1; j >= i - 3; j--) {
      const p = s[j];
      if (p.kind !== "defense" && p.kind !== "exhaustion") continue;
      const m = (candles[j].high + candles[j].low) / 2;
      if (x.delta * p.dir >= 0.75 * s[i].ad && (x.close - x.open) * p.dir > 0 && (x.close - m) * p.dir > 0 && l?.kind !== "defense")
        l = { text: p.dir > 0 ? "Shift up" : "Shift down", dir: p.dir, kind: "shift" };
      break;
    }
    if (l) out.push({ ...l, time: x.openTime, close: x.close });
  }
  return out;
}

/** What the forming candle looks like right now (status text only, never logged). */
export function liveState(candles) {
  if (candles.length < 22) return null;
  const x = candles[candles.length - 1], ad = mean(candles.slice(-21, -1).map((p) => Math.abs(p.delta)));
  const r = ad > 0 ? x.delta / ad : 0;
  return { ratio: r, text: Math.abs(r) < 0.25 ? "Neutral" : Math.abs(r) < 1 ? (r > 0 ? "Buyers ahead" : "Sellers ahead") : r > 0 ? "Strong buying" : "Strong selling" };
}
