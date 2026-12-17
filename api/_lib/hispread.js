// High-spread markets (user 17 Dec: "out of high spread markets ... manage them carefully"; spread check vs XM's live bid/ask).
// 1. No new trade when XM's live spread is more than 25% of a normal candle (the ATR of the chart the setup is on).
// 2. A trade already open on such a market keeps its stop; once it is more than 2 spreads in profit, its stop goes to
//    break-even + the spread, then trails 1 average candle behind the price (it only ever tightens).
const MAX_OF_ATR = 0.25;
const share = (spread, atr) => (spread > 0 && atr > 0 ? spread / atr : 0);
function entryWhy(spread, atr) {
  const s = share(spread, atr);
  return s > MAX_OF_ATR + 1e-9 ? `XM's spread is ${Math.round(s * 100)}% of a normal candle on this chart (the limit is ${Math.round(MAX_OF_ATR * 100)}%)` : null;
}
const atrOf = (p) => { const x = p.x || {}, o = p.own || {}; return x.atr ?? (o.trail && o.trail.atr) ?? (o.vol && o.vol.atr) ?? o.atr ?? null; };
const r8 = (v) => Number(Number(v).toPrecision(8));
// the tighter stop for an open trade, or null (no change)
function guard(p, mark, spread, atrIn) {
  const atr = atrIn ?? atrOf(p);
  if (!(mark > 0) || !(spread > 0) || !(atr > 0) || share(spread, atr) <= MAX_OF_ATR + 1e-9 || p.sl == null) return null;
  const s = p.direction === 'BUY' ? 1 : -1;
  if (s * (mark - p.entry) <= 2 * spread) return null;               // not yet clearly in profit after the spread
  const be = p.entry + s * spread, trail = mark - s * atr;
  const want = s > 0 ? Math.max(be, trail) : Math.min(be, trail);
  if (s * (mark - want) <= 0) return null;                            // never put the stop past the price
  return s * (want - p.sl) > 1e-12 ? r8(want) : null;                 // only ever tightens
}
// the bots rebuild their stop from the trade's history at every check: from the time it was set (hs.at), the protected stop
// (hs.sl) is a floor that the rebuilt stop can only tighten
function floor(hs, t, stop, side) {
  if (!hs || hs.sl == null || stop == null || t < Date.parse(hs.at)) return stop;
  return side > 0 ? Math.max(stop, hs.sl) : Math.min(stop, hs.sl);
}
// a floor set by another rule (17 Dec: 10 pm break-even): keeps the tighter of the old floor and the new one
function addFloor(hs, sl, side, atIso, extra = {}) {
  const old = hs && hs.sl != null ? hs.sl : null;
  const v = old == null ? sl : side > 0 ? Math.max(old, sl) : Math.min(old, sl);
  return { ...(hs || {}), ...extra, at: atIso, sl: Number(Number(v).toPrecision(8)) };
}
module.exports = { MAX_OF_ATR, entryWhy, guard, atrOf, share, floor, addFloor };
