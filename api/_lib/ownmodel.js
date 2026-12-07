// The MODEL bot's own trades (7 Dec 2026, night; user: "do all 3"). No Tradepedia input.
// Candidates: wave setups on the chart reader's five markets and two charts (1 h, 4 h; Yahoo prices): every
// closed candle where the chart has a trend and the swings give an Elliott stop and target (a wave-2 or
// wave-4 shape). The chart reader takes only the clean ones by a fixed rule; the model picks among all of
// them by what it learned.
// The model: ridge logistic regression (a port of ml-lab/scripts/mlcore.py LogReg) for the chance that a
// trade ends in profit after XM's spread. Expected result in R (1 R = the money at risk):
//   p x (target after the spread) - (1 - p); it takes a setup when that is at least MIN_EDGE (+0.15 R).
// Trained on about two years of Yahoo hourly prices (setups whose trade had ended), retrained every 30 days.
// Lab test (ml-lab/scripts/own_learners.py, retrained each month, 3 Jun - 6 Dec 2026 never seen):
// +$1.22 per $10 at risk after XM's spread over 306 trades; the chart reader's textbook rule +$0.43 over 486.
// Features, stops, targets, spreads and exits are those of ml-lab/scripts/own_cands.js (checked to match:
// ml-lab/scripts/own_model_check.js).
const chartread = require('./chartread');
const own = require('./ownsignals');

const MKS = ['GOLD', 'SILVER', 'NASDAQ', 'OIL', 'BTC'];          // feature order (own_cands.js)
const NAMES = ['mkt', 'tf', 'side', 'trend', 'candle', 'wave', 'wavekind', 'fib', 'hour', 'weekday', 'atr_pct',
  'ema20_atr', 'ema50_atr', 'ret24_atr', 'range_pos', 'pivots', 'wave_stop_atr', 'wave_rr', 'wave_cost', 'atr_cost'];
const COL = Object.fromEntries(NAMES.map((n, i) => [n, i]));
const WK = { wave2: 0, wave4: 1, late: 2, failed: 3, midwave: 4, unclear: 5, none: 6 };
const WIN = own.WIN, HOLD = own.HOLD, BUF = 0.1, HOUR = 3600000;
const MIN_EDGE = 0.15;
const RETRAIN_MS = 30 * 86400000;
const LAMBDAS = [1, 10, 100];
const KIND = 'own-logreg-v1';
// The lab test the page shows (ml-lab/out/own_learners.log; this code reproduces it: own_model_check.log)
const LAB = { from: '2026-06-03', to: '2026-12-06', per10: 1.22, se10: 0.81, trades: 306, textbook: 0.43, every: 0.35,
  markets: [{ key: 'GOLD', name: 'Gold', per10: -0.23, trades: 72 }, { key: 'SILVER', name: 'Silver', per10: 0.57, trades: 55 },
    { key: 'NASDAQ', name: 'Nasdaq 100', per10: 0.03, trades: 56 }, { key: 'OIL', name: 'Crude oil (WTI)', per10: 2.56, trades: 59 },
    { key: 'BTC', name: 'Bitcoin', per10: 3.22, trades: 64 }] };

const waveKind = (w) => (/wave 2/.test(w) ? 'wave2' : /wave 4/.test(w) ? 'wave4' : /looks complete|late wave/.test(w) ? 'late' : /failed|overlaps/.test(w) ? 'failed'
  : /mid-wave/.test(w) ? 'midwave' : /shallow|not a clear/.test(w) ? 'unclear' : 'none');
const fin = (v) => (v == null || !Number.isFinite(v) ? null : v);

// One chart window (the last 120 closed candles) -> the wave setup it offers, or { none }.
// mk: GOLD | SILVER | NASDAQ | OIL | BTC; tfMin: 60 | 240; closeMs: when the last candle closed; spread: XM's.
function setupOf(c, mk, tfMin, closeMs, spread) {
  const atr = chartread.atr(c);
  if (!(atr > 0)) return { none: 'the candles have no range' };
  const zz = chartread.zigzag(c, 1.5 * atr), tr = chartread.trendOf(c, zz.pivots), cd = chartread.candleOf(c);
  if (!tr.s) return { none: `no clear trend (${tr.why})`, info: { trend: tr.word, t: 0, candle: cd.word, k: 0, wave: '–', w: 0, score: 0 } };
  const side = Math.sign(tr.s), dir = side > 0 ? 'BUY' : 'SELL';
  const wv = chartread.waveOf(c, zz, side), wk = waveKind(wv.word), k = cd.s * side;
  const info = { trend: tr.word, t: Math.abs(tr.s), candle: cd.word, k, wave: wv.word, w: wv.s, fib: wv.fib, score: Math.abs(tr.s) + k + wv.s };
  // the structure in the trade's direction (prices flipped for a sell, as in waveOf)
  const P = zz.pivots.map((p) => ({ v: p.p * side, top: (p.type === 'H') === (side > 0) }));
  const n = P.length - 1, px = c[c.length - 1][4], pv = px * side, low = zz.open ? zz.open.p * side : pv;
  let waveStop = null, fibTgt = null, kind = null;
  if (n >= 1 && P[n].top) {
    if (wk === 'wave4' && n >= 3) { waveStop = P[n - 2].v; fibTgt = Math.min(low, pv) + (P[n - 2].v - P[n - 3].v); kind = 4; }
    else if (wk === 'wave2') { waveStop = P[n - 1].v; fibTgt = Math.min(low, pv) + 1.618 * (P[n].v - P[n - 1].v); kind = 2; }
  }
  if (fibTgt == null) return { none: `no wave 2 or wave 4 shape to set a stop and target (${wv.word})`, side: dir, info };
  const sd = pv - (waveStop - BUF * atr), td = fibTgt - pv;
  if (!(sd >= 0.3 * atr && sd <= 5 * atr && td >= 0.5 * sd && td <= 8 * sd)) return { none: 'the wave stop or target does not fit (too close or too far)', side: dir, info };
  const closes = c.map((b) => b[4]), e20 = chartread.ema(closes, 20), e50 = chartread.ema(closes, 50), N = closes.length - 1;
  let hi = -Infinity, lo = Infinity;
  for (const b of c) { if (b[2] > hi) hi = b[2]; if (b[3] < lo) lo = b[3]; }
  const rp = hi > lo ? (px - lo) / (hi - lo) : 0.5, d = new Date(closeMs);
  const x = [MKS.indexOf(mk), tfMin, side, Math.abs(tr.s), k, wv.s, WK[wk], wv.fib == null ? null : wv.fib, d.getUTCHours(), d.getUTCDay(),
    100 * atr / px, side * (px - e20[N]) / atr, side * (px - e50[N]) / atr, side * (px - closes[Math.max(0, N - 24)]) / atr,
    side > 0 ? rp : 1 - rp, zz.pivots.length, sd / atr, td / sd, spread / sd, spread / (1.5 * atr)].map(fin);
  return { side: dir, info, x, kind, atr, close: px, stop: (waveStop - BUF * atr) * side, target: fibTgt * side, stopDist: sd, tgtDist: td,
    why: `${tr.word}, ${cd.word}, ${wv.word}` };
}

// First of stop / target on the hourly bars after bar i, else the close after 48 chart candles; R after
// the spread (as own_cands.js). null when the trade had not ended in the data.
function outcome(k, i, side, stopDist, tgtDist, spread, hor) {
  const p = k[i][4], stop = p - side * stopDist, tgt = p + side * tgtDist;
  const n = Math.min(k.length - 1, i + hor);
  for (let j = i + 1; j <= n; j++) {
    if (side > 0 ? k[j][3] <= stop : k[j][2] >= stop) return { r: (-stopDist - spread) / (stopDist + spread), exit: k[j][0] + HOUR };
    if (side > 0 ? k[j][2] >= tgt : k[j][3] <= tgt) return { r: (tgtDist - spread) / (stopDist + spread), exit: k[j][0] + HOUR };
  }
  if (i + hor >= k.length) return null;
  return { r: (side * (k[n][4] - p) - spread) / (stopDist + spread), exit: k[n][0] + HOUR };
}

// Every past setup with its result. hourlyBy: { GOLD: [[t, o, h, l, c], ...], ... } (closed bars);
// only trades that had ended by endMs count.
function trainingRows(hourlyBy, endMs = Infinity) {
  const rows = [];
  for (const mk of MKS) {
    const k = hourlyBy[mk];
    if (!k || !k.length) continue;
    const sp = own.MARKETS[mk].spread;
    const idxOfClose = new Map(k.map((b, i) => [b[0] + HOUR, i]));
    for (const tf of Object.values(own.TFS)) {
      const cs = own.resample(k, tf), hor = Math.round(HOLD * tf * 60000 / HOUR);
      for (let j = WIN - 1; j < cs.length - 1; j++) {
        const close = cs[j][0] + tf * 60000;
        const i = idxOfClose.get(close);
        if (i == null) continue;
        const s = setupOf(cs.slice(j - WIN + 1, j + 1), mk, tf, close, sp);
        if (s.none) continue;
        const o = outcome(k, i, s.side === 'BUY' ? 1 : -1, s.stopDist, s.tgtDist, sp, hor);
        if (!o || o.exit > endMs) continue;
        rows.push({ t: close, x: s.x, r: o.r, exit: o.exit });
      }
    }
  }
  return rows.sort((a, b) => a.t - b.t);
}

// ---- the model: ridge logistic regression, Newton steps (mlcore.py LogReg) ----
// design: the raw readings without market and wave kind, then market and wave kind one-hot
function design(x) {
  const out = [];
  for (let j = 0; j < NAMES.length; j++) if (j !== COL.mkt && j !== COL.wavekind) out.push(x[j]);
  for (let m = 0; m < MKS.length; m++) out.push(x[COL.mkt] === m ? 1 : 0);
  for (let w = 0; w < 7; w++) out.push(x[COL.wavekind] === w ? 1 : 0);
  return out;
}
function solve(A, b) {                         // Gaussian elimination with partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = c + 1; r < n; r++) { const f = M[r][c] / d; if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = M[r][n]; for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k]; x[r] = s / (M[r][r] || 1e-12); }
  return x;
}
function standardizer(D) {
  const d = D[0].length, mu = new Array(d).fill(0), sd = new Array(d).fill(0), cnt = new Array(d).fill(0);
  for (const r of D) r.forEach((v, j) => { if (v != null) { mu[j] += v; cnt[j]++; } });
  for (let j = 0; j < d; j++) mu[j] = cnt[j] ? mu[j] / cnt[j] : 0;
  for (const r of D) r.forEach((v, j) => { if (v != null) sd[j] += (v - mu[j]) ** 2; });
  for (let j = 0; j < d; j++) { sd[j] = cnt[j] ? Math.sqrt(sd[j] / cnt[j]) : 0; if (!(sd[j] > 1e-9)) sd[j] = 1; }
  const miss = [];
  for (let j = 0; j < d; j++) if (cnt[j] < D.length) miss.push(j);
  return { mu, sd, miss };
}
function row(m, r) {
  const z = [1];
  r.forEach((v, j) => { z.push(v == null ? 0 : Math.max(-5, Math.min(5, (v - m.mu[j]) / m.sd[j]))); });
  for (const j of m.miss) z.push(r[j] == null ? 1 : 0);
  return z;
}
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
function fitLogReg(D, y, lam) {
  const m = standardizer(D), A = D.map((r) => row(m, r)), d = A[0].length;
  let w = new Array(d).fill(0);
  for (let it = 0; it < 30; it++) {
    const H = Array.from({ length: d }, () => new Array(d).fill(0)), g = new Array(d).fill(0);
    for (let i = 0; i < A.length; i++) {
      const a = A[i]; let z = 0;
      for (let j = 0; j < d; j++) z += a[j] * w[j];
      const p = sigmoid(z), W = p * (1 - p) + 1e-6, e = p - y[i];
      for (let j = 0; j < d; j++) { g[j] += a[j] * e; const aw = a[j] * W; if (aw) for (let k = j; k < d; k++) H[j][k] += aw * a[k]; }
    }
    for (let j = 0; j < d; j++) for (let k = 0; k < j; k++) H[j][k] = H[k][j];
    for (let j = 1; j < d; j++) { H[j][j] += lam; g[j] += lam * w[j]; }
    const step = solve(H, g);
    w = w.map((v, j) => v - step[j]);
  }
  return { ...m, w };
}
function probOf(m, r) { const a = row(m, r); let z = 0; for (let j = 0; j < a.length; j++) z += a[j] * m.w[j]; return sigmoid(z); }
const logLoss = (p, y) => -y.reduce((s, t, i) => { const q = Math.min(1 - 1e-6, Math.max(1e-6, p[i])); return s + t * Math.log(q) + (1 - t) * Math.log(1 - q); }, 0) / y.length;

// rows (oldest first) -> the stored model: the ridge strength picked on the last 20% of the rows, then
// fitted on all of them.
function train(rows, { now = Date.now() } = {}) {
  if (rows.length < 300) return { ready: false, why: `only ${rows.length} past setups (needs 300)` };
  const D = rows.map((r) => design(r.x)), y = rows.map((r) => (r.r > 0 ? 1 : 0));
  const cut = Math.floor(rows.length * 0.8);
  let best = null;
  for (const lam of LAMBDAS) {
    const m = fitLogReg(D.slice(0, cut), y.slice(0, cut), lam);
    const ll = logLoss(D.slice(cut).map((r) => probOf(m, r)), y.slice(cut));
    if (!best || ll < best.ll) best = { ll, lam };
  }
  const base = y.reduce((a, v) => a + v, 0) / y.length;
  const baseVal = y.slice(cut).reduce((a, v) => a + v, 0) / (y.length - cut);
  const m = fitLogReg(D, y, best.lam);
  return { ready: true, kind: KIND, trained_at: new Date(now).toISOString(), n: rows.length, from: new Date(rows[0].t).toISOString(),
    to: new Date(rows[rows.length - 1].t).toISOString(), lambda: best.lam, val_log_loss: +best.ll.toFixed(4),
    val_base_log_loss: +logLoss(y.slice(cut).map(() => baseVal), y.slice(cut)).toFixed(4), win_rate: +base.toFixed(4),
    mu: m.mu, sd: m.sd, miss: m.miss, w: m.w.map((v) => +v.toFixed(8)) };
}

// The model's expected result in R for a setup (x from setupOf), after XM's spread.
function expectR(model, x) {
  const p = probOf(model, design(x));
  const rr = x[COL.wave_rr], cost = x[COL.wave_cost];
  const win = (rr - cost) / (1 + cost);
  return { p: +p.toFixed(4), edge: +(p * win - (1 - p)).toFixed(3) };
}

// Two years of Yahoo hourly bars for the five markets (what training reads).
async function loadHistory({ fetchChart, nowMs = Date.now() } = {}) {
  const fc = fetchChart || require('./market').fetchChart;
  const out = {};
  await Promise.all(MKS.map(async (mk) => {
    try {
      const h = await fc(own.MARKETS[mk].yahoo, '60m', '730d');
      out[mk] = h.candles.filter((b) => b.t + HOUR <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]);
    } catch (e) { out[mk] = null; }
  }));
  return out;
}

module.exports = { MKS, NAMES, MIN_EDGE, RETRAIN_MS, KIND, LAB, setupOf, outcome, trainingRows, design, fitLogReg, probOf, train, expectR, loadHistory };
