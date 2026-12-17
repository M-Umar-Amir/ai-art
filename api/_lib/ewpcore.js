// Chart reader EWP: Sir Mudassir's EW Masterclass ONLY (user 17 Dec 2026: "for ewp only sir mudassir, no influence from other
// bots", "study full course", "do channeling", "remove KG influence"). No Chart reader 5 / A+ judge, no Dollar check, no KG levels.
// Notes: trading-automation/docs/ew-masterclass-full-notes.md. Pure functions: the live bot (ewp.js) and the lab use the same code.
//
// The count: the chart's swings (zigzag of ZZ x ATR14). The three hard rules decide if a count stands:
//   1. wave 2 never goes past the start of wave 1   2. wave 4 never enters wave 1's territory   3. wave 3 is never the shortest.
// Only impulse legs are traded (lectures 33-34):
//   wave 3: waves 1 and 2 in place; enter on the break of wave 1's end AND of the base channel (start of 1 -> end of 2, parallel
//           through the end of 1: a decisive break confirms wave 3). Stop beyond the end of wave 2.
//   wave 5: waves 1-4 in place (rules 1-3); enter on the break of wave 4's corrective (deceleration) channel (wave 3's end -> the
//           B of wave 4, from the smaller swings). Stop beyond the end of wave 4.
//           Target channel: the 2-4 line, parallel through wave 3's end (a steep wave 3) or wave 1's end (lectures 28-30).
// Confirmation (lectures 31-32, 37, 43): RSI(14) hidden divergence at the end of the pullback (price holds above the wave start,
// RSI goes lower) - opt.rsi. Top-down (lectures 38, 42, 44): the next higher chart's swings point the same way - opt.hi.
// Exits (lectures 33-35, 39): stop follows the waves: once wave 3 is over (a finished swing top after the entry) the stop goes to
// wave 1's end (wave 4 cannot overlap wave 1), then under each finished wave-4 low. A wave-5 trade closes when wave 5 throws
// over its channel and comes back inside, or when the 2-4 line breaks (the move is over).
const chartread = require('./chartread');

const DEF = { zz: 2, minor: 0.75, buf: 0.1, wait: 12, hold: 200, rsi: true, hi: true, w3exit: 'trail', steep: 1.618 };
const SIDE = (s) => (s === 'BUY' ? 1 : -1);

// a line through (t0, p0) with slope m per ms
const lineAt = (L, t) => L.p0 + L.m * (t - L.t0);
const line = (ta, pa, tb, pb) => ({ t0: ta, p0: pa, m: tb === ta ? 0 : (pb - pa) / (tb - ta) });
const par = (L, t, p) => ({ t0: t, p0: p, m: L.m });

// the trend of the higher chart from its last two swing highs and lows: 1 up, -1 down, 0 unclear
function hiTrend(hc, opt = DEF) {
  if (!hc || hc.length < 40) return 0;
  const atr = chartread.atr(hc, 14), zz = chartread.zigzag(hc, opt.zz * atr).pivots;
  const H = zz.filter((p) => p.type === 'H').slice(-2), L = zz.filter((p) => p.type === 'L').slice(-2);
  if (H.length < 2 || L.length < 2) return 0;
  const c = hc[hc.length - 1][4];
  if (H[1].p > H[0].p && L[1].p > L[0].p && c > L[1].p) return 1;
  if (H[1].p < H[0].p && L[1].p < L[0].p && c < H[1].p) return -1;
  return 0;
}

// w: closed chart candles [t,o,h,l,c] (newest last), tfms: candle length, hc: the higher chart's closed candles.
// Returns { take:false, why } or a setup { take, kind:'w3'|'w5', side, stop, trig:{line, floor}, tgt, l24, P, atr, why }.
function setup(w, tfms, hc, opt = DEF) {
  opt = { ...DEF, ...opt };
  const n = w.length - 1, atr = chartread.atr(w, 14);
  if (!(atr > 0)) return { take: false, why: 'no candles' };
  const z = chartread.zigzag(w, opt.zz * atr), piv = z.pivots, open = z.open;
  if (!open || !open.type || piv.length < 3) return { take: false, why: 'no wave count yet' };
  const side = open.type === 'H' ? 1 : -1, s = side > 0 ? 'BUY' : 'SELL', close = w[n][4];
  const T = (p) => w[p.i][0] + tfms;   // a swing's time = its candle's close
  const v = (p) => p.p * side;          // prices flipped for a sell: "up" is always the trade's way
  const R = opt.rsi ? chartread.rsi(w.map((b) => b[4])) : null;
  const rs = (i) => (R[i] == null ? null : side > 0 ? R[i] : 100 - R[i]);
  const hidden = (a, b) => { const ra = rs(a.i), rb = rs(b.i); return ra != null && rb != null && v(b) > v(a) && rb < ra; };
  let hiOk = true;
  if (opt.hi) hiOk = hiTrend(hc, opt) === side;

  const out = (o) => ({ take: true, side: s, atr, ...o });
  // ---- wave 5: L H L H L (for a buy) = 0 1 2 3 4 ----
  if (piv.length >= 5) {
    const [p0, p1, p2, p3, p4] = piv.slice(-5);
    const ok = p0.type === (side > 0 ? 'L' : 'H') && v(p2) > v(p0) && v(p3) > v(p1) && v(p4) > v(p1);
    const len1 = v(p1) - v(p0), len3 = v(p3) - v(p2);
    if (ok && v({ p: close }) < v(p3)) {
      const why0 = `waves 1-4 in place (wave 4 stays out of wave 1, wave 3 ${len3 >= len1 ? 'longer than' : 'shorter than'} wave 1)`;
      if (!hiOk) return { take: false, side: s, why: `${why0}, but the higher chart does not point the same way` };
      if (opt.rsi && !hidden(p2, p4)) return { take: false, side: s, why: `${why0}, but no RSI divergence at the end of wave 4` };
      // wave 4's own swings: its B (highest minor top between 3 and 4 for a buy) sets the deceleration channel
      const seg = w.slice(p3.i, p4.i + 1), mz = chartread.zigzag(seg, opt.minor * atr).pivots.filter((q) => q.type === (side > 0 ? 'H' : 'L') && q.i > 0);
      if (!mz.length) return { take: false, side: s, why: `${why0}, but wave 4 has no inner swing to draw its channel` };
      const B = mz.reduce((a, q) => (v(q) > v(a) ? q : a)), Bi = { i: p3.i + B.i, p: B.p };
      const dec = line(T(p3), p3.p, T(Bi), Bi.p);
      const l24 = line(T(p2), p2.p, T(p4), p4.p);
      const steep = len3 > opt.steep * len1;
      const tgt = par(l24, steep ? T(p3) : T(p1), steep ? p3.p : p1.p);
      const cap = len3 < len1 ? p4.p + side * len3 : null;   // rule 3: wave 5 cannot be longer than a short wave 3
      return out({ kind: 'w5', stop: p4.p - side * opt.buf * atr, trig: { line: dec, floor: Bi.p }, tgt, cap, l24, P: [p0, p1, p2, p3, p4].map((p) => [T(p), p.p]),
        why: `${why0}; enter on the break of wave 4's channel, target the 2-4 channel through wave ${steep ? 3 : 1}` });
    }
  }
  // ---- wave 3: L H L (for a buy) = 0 1 2 ----
  const [p0, p1, p2] = piv.slice(-3);
  if (p0.type !== (side > 0 ? 'L' : 'H')) return { take: false, why: 'no impulse to join' };
  if (!(v(p2) > v(p0))) return { take: false, side: s, why: 'wave 2 went past the start of wave 1 (rule 1): no count' };
  if (!(v({ p: close }) < v(p1))) return { take: false, side: s, why: 'wave 1 already broken: the course says do not chase' };
  const why0 = 'waves 1 and 2 in place';
  if (!hiOk) return { take: false, side: s, why: `${why0}, but the higher chart does not point the same way` };
  if (opt.rsi && !hidden(p0, p2)) return { take: false, side: s, why: `${why0}, but no RSI divergence at the end of wave 2` };
  const base = par(line(T(p0), p0.p, T(p2), p2.p), T(p1), p1.p);
  return out({ kind: 'w3', stop: p2.p - side * opt.buf * atr, trig: { line: base, floor: p1.p }, tgt: null, l24: null, w1: p1.p, P: [p0, p1, p2].map((p) => [T(p), p.p]),
    why: `${why0}; enter on the break of wave 1's end and the base channel (wave 3 confirmed)` });
}

// the entry price an order needs at time t: past the trigger line and its floor (wave 1's end / wave 4's B), by a small margin
function triggerAt(o, t, opt = DEF) {
  const side = SIDE(o.side), L = lineAt(o.trig.line, t);
  return (side > 0 ? Math.max(L, o.trig.floor) : Math.min(L, o.trig.floor)) + side * (opt.buf ?? DEF.buf) * o.atr;
}

// One chart candle closed while the trade is open. tr: { side, kind, entry, stop, at (open time ms), w1, tgt, cap, l24, atr, over }
// cs: the chart's closed candles up to now. Returns { stop, exit: null | { price, reason } } (tr.over is updated).
function onClose(tr, cs, tfms, opt = DEF) {
  opt = { ...DEF, ...opt };
  const side = SIDE(tr.side), c = cs[cs.length - 1], t = c[0] + tfms, close = c[4];
  let stop = tr.stop;
  if (tr.kind === 'w5') {
    const T = lineAt(tr.tgt, t);
    if (tr.cap != null && side * (close - tr.cap) >= 0) return { stop, exit: { price: close, reason: 'wave 5 as long as wave 3 (rule 3 cap)' } };
    if (side * (close - T) > 0) tr.over = true;
    else if (tr.over) return { stop, exit: { price: close, reason: 'wave 5 threw over its channel and came back inside' } };
    if (side * (close - lineAt(tr.l24, t)) < 0) return { stop, exit: { price: close, reason: 'the 2-4 line broke: the move is over' } };
  }
  // the waves since the entry: a finished top = wave 3 (or 5) done; a finished low after it = wave 4 done
  const w = cs.slice(-120), atr = tr.atr, zz = chartread.zigzag(w, opt.zz * atr).pivots.filter((p) => w[p.i][0] + tfms > tr.at);
  const tops = zz.filter((p) => p.type === (side > 0 ? 'H' : 'L')), lows = zz.filter((p) => p.type === (side > 0 ? 'L' : 'H'));
  if (tops.length) {
    if (tr.kind === 'w3' && opt.w3exit === 'end' && !lows.some((l) => l.i > tops[0].i)) return { stop, exit: { price: close, reason: 'wave 3 finished: took it' } };
    if (tr.kind === 'w3' && tr.w1 != null) { const lv = tr.w1 - side * opt.buf * atr; stop = side > 0 ? Math.max(stop, lv) : Math.min(stop, lv); }
    const after = lows.filter((l) => l.i > tops[0].i);
    if (after.length) { const lv = after[after.length - 1].p - side * opt.buf * atr; stop = side > 0 ? Math.max(stop, lv) : Math.min(stop, lv); }
  }
  return { stop, exit: null };
}

module.exports = { DEF, setup, triggerAt, onClose, hiTrend, lineAt };
