// Learning from Tradepedia's own track record.
//
// Data: every activated signal (from the poll, and harvested back through the
// notification history) is stored with Tradepedia's scores, trend indicators and
// the dates T1/T2/T3/stop were reached. That gives an honest outcome per signal
// without guessing from our own fills.
//
// Model: a regularised logistic regression that estimates the chance a signal
// reaches its target before its stop. It is validated on the most recent quarter
// of signals it never saw (walk-forward), and only then allowed to drive autopilot.
//
// Also here: the "best combinations" rule finder, the perfect-hindsight set, and
// the review of the user's own approve/deny decisions.
const { K, db } = require('./store');
const tradepedia = require('./tradepedia');

const IND = ['iMACDDir', 'iEMA55Dir', 'iEMA20Dir', 'iLNRRDir', 'iMACDSmaDir', 'iRSISmaDir', 'iIMISmaDir', 'iROCSmaDir'];
const TARGETS = ['t1', 't2', 't3'];
const round = (v, d = 2) => Number(Number(v).toFixed(d));

const dirOf = (raw) => tradepedia.dirOf(raw);   // stop above the entry = SELL, as Tradepedia's app
const classOf = (category) => {
  const c = String(category || '');
  return /^1\./.test(c) ? 'fx' : /^2\./.test(c) ? 'crypto' : /^3\./.test(c) ? 'index'
    : /^4\./.test(c) ? (/Metal/i.test(c) ? 'metal' : 'energy') : /^5\.|^Stocks/i.test(c) ? 'equity' : 'other';
};
function session(ms) {
  const h = new Date(ms).getUTCHours();
  return h < 7 ? 'Asia' : h < 12 ? 'London' : h < 16 ? 'London+NY' : h < 21 ? 'New York' : 'Late';
}

// ---- outcome of one signal -------------------------------------------------------------
// The trade opens at Tradepedia's activation date (not the inception date) and ends at the first of:
// target t reached, the stop reached, or Tradepedia closing the signal early (exit date, at the price then).
// r[t] = +reward:risk at the target, -1 at the stop, the R at the early-exit price, 0 if Tradepedia
// ended the signal with none of these recorded, null while it is still running.
function outcome(raw) {
  const T = (k) => tradepedia.serverToUtc(raw[k]);
  const en = Number(raw.en), s2 = Number(raw.s2);
  const risk = Math.abs(en - s2);
  if (!(risk > 0)) return null;
  const act = T('activationDate') || Date.parse(raw.signalInceptionDate) || null;
  const stop = T('reachedStopDate');
  const exit = T('reachedEarlyExitDate');
  const sign = dirOf(raw) === 'BUY' ? 1 : -1;
  const xr = exit && Number.isFinite(Number(raw.xp)) && raw.xp !== null ? round(sign * (Number(raw.xp) - en) / risk, 2) : 0;
  const status = String(raw.currentStatus || '');
  const terminal = /stop|clos|expir|exit|cancel|invalid|target 3/i.test(status);
  const res = { act, stop, exit, status, terminal, r: {}, at: {}, rr: {} };
  const first = (t) => t && (!stop || t <= stop) && (!exit || t <= exit);
  for (const k of TARGETS) {
    const lvl = raw[k];
    if (lvl == null) { res.r[k] = null; continue; }
    res.rr[k] = round(Math.abs(Number(lvl) - en) / risk, 2);
    const hit = T(`reached${k.toUpperCase()}Date`);
    if (first(hit)) { res.r[k] = res.rr[k]; res.at[k] = hit; }
    else if (stop && (!exit || stop <= exit)) { res.r[k] = -1; res.at[k] = stop; }
    else if (exit) { res.r[k] = xr; res.at[k] = exit; }
    else if (terminal) { res.r[k] = 0; res.at[k] = null; }
    else res.r[k] = null;
  }
  res.final = TARGETS.every((k) => res.r[k] !== null) || terminal;
  return res;
}

// ---- XM's cost ------------------------------------------------------------------------------
// The spread is paid once per trade, win or lose. Counted against the real risk (stop distance +
// spread), a result of r becomes (r x stop - spread) / (stop + spread): a stop stays -1, a target
// shrinks, and on M5 crypto (spread ~1.7% of the price, stop ~2.5%) target 1 can be worth nothing.
// The same formula turns an expected result into the one after the spread (engine.afterSpread).
const netR = (r, risk, spread) => (r == null || !(risk > 0) || !(spread > 0) ? r : (r * risk - spread) / (risk + spread));

const CLASS_SPREAD = { crypto: 0.015, fx: 0.00015, metal: 0.0004, energy: 0.0008, index: 0.0003, equity: 0.0006, other: 0.001 };
// XM's spread, in price, for a stored signal: the desk's own figure for the symbol (kept in step with
// XM's live bid/ask), else the middle share of the price among known symbols of its class.
// specOf(symbol) -> instrument spec or undefined.
function spreadFn(rows, specOf = () => null) {
  const pcts = {};
  for (const row of rows) {
    const s = specOf(row.s), en = Number(row.raw && row.raw.en);
    if (s && s.spread > 0 && en > 0) (pcts[row.cls] = pcts[row.cls] || []).push(s.spread / en);
  }
  const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const pct = Object.fromEntries(Object.entries(pcts).map(([k, a]) => [k, median(a)]));
  return (row) => {
    const s = specOf(row.s);
    if (s && s.spread > 0) return s.spread;
    const en = Number(row.raw && row.raw.en);
    return en > 0 ? en * (pct[row.cls] ?? CLASS_SPREAD[row.cls] ?? CLASS_SPREAD.other) : 0;
  };
}
async function costs(rows) {
  const I = require('./instruments');
  try { await require('./registry').hydrate(); } catch (e) { /* the hand-checked specs only */ }
  const seen = new Map();
  const specOf = (s) => {
    if (!seen.has(s)) seen.set(s, I.INSTRUMENTS[s] || I.INSTRUMENTS[(I.resolve(s) || {}).symbol] || null);
    return seen.get(s);
  };
  return spreadFn(rows, specOf);
}

// ---- features ----------------------------------------------------------------------------
function features(row) {
  const raw = row.raw, dir = row.d || dirOf(raw), sign = dir === 'BUY' ? 1 : -1;
  const en = Number(raw.en), risk = Math.abs(en - Number(raw.s2));
  const f = {};
  const num = {
    score: (Number(raw.score) || 0) / 10,
    trendQuality: (Number(raw.trendQuality) || 0) / 10,
    rr1: Math.log(Math.max(0.05, Math.abs(Number(raw.t1) - en) / (risk || 1))),
    stopPct: Math.log(Math.max(1e-4, (risk / (en || 1)) * 100)),
    buy: dir === 'BUY' ? 1 : 0,
  };
  let aligned = 0;
  for (const k of IND) { const v = (Number(raw[k]) || 0) * sign; num[`al_${k}`] = v; aligned += v; }
  num.aligned = aligned / IND.length;
  num.weekend = [0, 6].includes(new Date(row.act || 0).getUTCDay()) ? 1 : 0;
  Object.assign(f, num);
  const cat = {
    tf: raw.timeframe, cls: row.cls, sess: session(row.act || 0), strat: raw.fullStrategy, type: raw.fullType,
    pat: raw.fullPattern, qt: raw.qualityTop, qb: raw.qualityBottom, area: raw.targetArea, stT: raw.stateT, stW: raw.stateW,
  };
  for (const [k, v] of Object.entries(cat)) if (v != null && v !== '') f[`${k}=${v}`] = 1;
  return f;
}
const NUMERIC = ['score', 'trendQuality', 'rr1', 'stopPct', 'buy', 'aligned', 'weekend', ...IND.map((k) => `al_${k}`)];

// ---- the model's inputs (6 Dec, from the model lab) ----------------------------------------
// Six plain numbers the desk always has. In walk-forward tests on 1,759 finished signals, judged by the
// desk's own Model-mode rule (take a signal when its expected result after XM's spread is above 0), they
// beat every Tradepedia field together: +$75 against -$212 on the same unseen signals (take-all: -$535).
// It learns the chance of a PROFIT AFTER XM'S SPREAD, not of Tradepedia's target: on M5 crypto the spread
// is often bigger than the stop, and such a signal loses even when Tradepedia marks a win.
// features() above stays for the rule finder and the learned points.
// 7 Dec: a seventh input, your_view: the user's kill switch on the market when the signal activated
// (api/_lib/views.js): +1 it agreed with the signal, -1 it was against it, 0 no view. Until the user has
// set some views it is 0 everywhere and changes nothing; as views pile up, the model learns how much
// the user's calls are worth. MODEL_KIND moved to v2, so the stored model is re-learned once.
const MODEL_KIND = 'compact-v2';
const MODEL_INPUTS = ['spread_vs_stop', 'target_after_spread', 'target_rr', 'tf_minutes', 'score', 'trendQuality', 'your_view'];
const TF_MIN = { M1: 1, M5: 5, M10: 10, M12: 12, M15: 15, M20: 20, M30: 30, H1: 60, H2: 120, H3: 180, H4: 240, D1: 1440, W1: 10080 };
function modelFeatures(row, t = 't1', sp = 0, view = 0) {
  const raw = row.raw, en = Number(raw.en), risk = Math.abs(en - Number(raw.s2)) || 1e-9;
  const rr = Math.abs(Number(raw[t]) - en) / risk, cost = Math.max(0, Number(sp) || 0);
  return {
    spread_vs_stop: Math.log(Math.max(1e-3, cost / risk)),
    target_after_spread: Number.isFinite(rr) ? (rr * risk - cost) / (risk + cost) : 0,
    target_rr: Math.log(Math.max(0.05, Number.isFinite(rr) ? rr : 0.05)),
    tf_minutes: Math.log(TF_MIN[raw.timeframe] || 15),
    score: (Number(raw.score) || 0) / 10,
    trendQuality: (Number(raw.trendQuality) || 0) / 10,
    your_view: view > 0 ? 1 : view < 0 ? -1 : 0,
  };
}
// The input list a set of samples was built with (the model's six, or the older Tradepedia fields).
const inputsOf = (samples) => (samples.length && samples[0].f && 'target_after_spread' in samples[0].f ? MODEL_INPUTS : NUMERIC);

// ---- logistic regression -----------------------------------------------------------------
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

function fit(samples, { l2 = 0.02, epochs = 400, lr = 0.05, minCount = 12, numeric = inputsOf(samples) } = {}) {
  const counts = {};
  for (const s of samples) for (const k of Object.keys(s.f)) if (!numeric.includes(k)) counts[k] = (counts[k] || 0) + 1;
  const names = [...numeric, ...Object.keys(counts).filter((k) => counts[k] >= minCount && counts[k] <= samples.length - minCount).sort()];
  const n = samples.length, m = names.length;
  const X = samples.map((s) => Float64Array.from(names, (k) => s.f[k] || 0));
  const mean = new Float64Array(m), std = new Float64Array(m);
  for (let j = 0; j < m; j++) {
    let a = 0; for (let i = 0; i < n; i++) a += X[i][j]; mean[j] = a / n;
    let v = 0; for (let i = 0; i < n; i++) v += (X[i][j] - mean[j]) ** 2; std[j] = Math.sqrt(v / n) || 1;
    for (let i = 0; i < n; i++) X[i][j] = (X[i][j] - mean[j]) / std[j];
  }
  const y = samples.map((s) => s.y);
  const w = new Float64Array(m); let b = Math.log((y.reduce((a, v) => a + v, 0) + 1) / (n - y.reduce((a, v) => a + v, 0) + 1));
  const mw = new Float64Array(m), vw = new Float64Array(m); let mb = 0, vb = 0;
  const b1 = 0.9, b2 = 0.999, eps = 1e-8;
  for (let t = 1; t <= epochs; t++) {
    const g = new Float64Array(m); let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b; const xi = X[i]; for (let j = 0; j < m; j++) z += w[j] * xi[j];
      const e = sigmoid(z) - y[i]; gb += e; for (let j = 0; j < m; j++) g[j] += e * xi[j];
    }
    for (let j = 0; j < m; j++) {
      const gj = g[j] / n + l2 * w[j];
      mw[j] = b1 * mw[j] + (1 - b1) * gj; vw[j] = b2 * vw[j] + (1 - b2) * gj * gj;
      w[j] -= lr * (mw[j] / (1 - b1 ** t)) / (Math.sqrt(vw[j] / (1 - b2 ** t)) + eps);
    }
    gb /= n; mb = b1 * mb + (1 - b1) * gb; vb = b2 * vb + (1 - b2) * gb * gb;
    b -= lr * (mb / (1 - b1 ** t)) / (Math.sqrt(vb / (1 - b2 ** t)) + eps);
  }
  return { names, mean: Array.from(mean), std: Array.from(std), w: Array.from(w), b };
}

// The model's chance for a signal. A model with a calibration (cal) rescales its raw score so that
// its chances match how often such signals really won lately (Platt scaling).
function predict(model, f) {
  let z = model.b;
  for (let j = 0; j < model.names.length; j++) z += model.w[j] * (((f[model.names[j]] || 0) - model.mean[j]) / model.std[j]);
  if (model.cal) z = model.cal.a * z + model.cal.c;
  return sigmoid(z);
}

const logloss = (p, y) => -y.reduce((a, v, i) => a + (v ? Math.log(Math.max(1e-9, p[i])) : Math.log(Math.max(1e-9, 1 - p[i]))), 0) / y.length;

// Platt scaling: chance = sigmoid(a x score + c), a and c fitted on signals the model did not learn from.
// a < 1 tames an over-confident model; c follows the recent win rate.
function platt(z, y, { iters = 500, lr = 0.05, l2 = 0.01 } = {}) {
  let a = 1, c = 0;
  const n = z.length;
  for (let t = 0; t < iters; t++) {
    let ga = 0, gc = 0;
    for (let i = 0; i < n; i++) { const e = sigmoid(a * z[i] + c) - y[i]; ga += e * z[i]; gc += e; }
    a -= lr * (ga / n + l2 * (a - 1)); c -= lr * (gc / n);
  }
  return { a: round(Math.max(0, a), 4), c: round(c, 4) };
}

// The model actually used: the strength of the pull towards "no effect" (L2) is chosen on the newest
// quarter of the given signals, which also sets the calibration; then it learns from all of them.
// 5 Dec: one fixed, weak L2 and no calibration gave chances of 90%+ to signals that won 34% of the
// time, and the model failed its own test on exactly that.
function fitModel(samples, { l2Grid = [0.02, 0.1, 0.3, 1], calibrate = true } = {}) {
  if (samples.length < 80) return { ...fit(samples, { l2: 0.1 }), l2: 0.1, cal: null };
  const cut = Math.floor(samples.length * 0.75);
  const learnOn = samples.slice(0, cut), check = samples.slice(cut), y = check.map((s) => s.y);
  let best = null;
  for (const l2 of l2Grid) {
    const m = fit(learnOn, { l2 });
    const z = check.map((s) => { const p = predict(m, s.f); return Math.log(Math.max(1e-9, p) / Math.max(1e-9, 1 - p)); });
    const cal = calibrate ? platt(z, y) : null;
    const ll = logloss(z.map((v) => sigmoid(cal ? cal.a * v + cal.c : v)), y);
    if (!best || ll < best.ll) best = { l2, cal, ll };
  }
  return { ...fit(samples, { l2: best.l2 }), l2: best.l2, cal: best.cal };
}

function auc(scores, labels) {
  const pairs = scores.map((s, i) => [s, labels[i]]).sort((a, b) => a[0] - b[0]);
  let rank = 0, pos = 0, sumPos = 0;
  for (let i = 0; i < pairs.length;) {
    let j = i; while (j < pairs.length && pairs[j][0] === pairs[i][0]) j++;
    const avg = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (pairs[k][1]) { pos++; sumPos += avg; }
    rank = j; i = j;
  }
  const neg = pairs.length - pos;
  return pos && neg ? (sumPos - pos * (pos + 1) / 2) / (pos * neg) : null;
}

// Rows -> labelled samples for target t (decided signals only: target or stop reached).
// Signals activated in the last 6 hours count only once Tradepedia has ended them: before that,
// the quick target hits are known and the slow losers are not, so the newest (test) slice would
// look like all winners.
const SETTLE_MS = 6 * 3600e3;
// Each sample also carries its stop distance and XM's spread (spreadOf(row), in price), so the test
// can judge results the way the account gets them: after the spread.
// viewOf(row) -> +1 / -1 / 0: the user's kill switch on that market when the signal activated.
function samplesFor(rows, t = 't1', { now = Date.now(), settleMs = SETTLE_MS, spreadOf = null, viewOf = null } = {}) {
  const out = [];
  for (const row of rows) {
    const o = outcome(row.raw);
    if (!o || o.r[t] == null || o.r[t] === 0) continue;
    if (!o.final && (o.act || row.act || 0) > now - settleMs) continue;
    const risk = Math.abs(Number(row.raw.en) - Number(row.raw.s2));
    const sp = spreadOf ? spreadOf(row) || 0 : 0;
    const rNet = netR(o.r[t], risk, sp);
    out.push({ f: modelFeatures(row, t, sp, viewOf ? viewOf(row) : 0), y: rNet > 0 ? 1 : 0, r: o.r[t], rr: o.rr[t], rNet, risk, sp,
      act: o.act || row.act || 0, row });
  }
  return out.sort((a, b) => a.act - b.act);
}

const LABELS = { score: 'Tradepedia score', trendQuality: "Tradepedia's trend quality", rr1: 'target size compared with stop size', target_rr: 'target size compared with stop size',
  spread_vs_stop: "XM's spread compared with the stop", your_view: 'your kill switch agrees with the signal', target_after_spread: "what the target pays after XM's spread", tf_minutes: 'longer timeframe',
  stopPct: 'how far away the stop-loss is', buy: 'buy signal (not sell)', aligned: 'indicators agree with the trade', weekend: 'weekend', al_iMACDDir: 'MACD agrees', al_iEMA55Dir: 'EMA55 trend agrees',
  al_iEMA20Dir: 'EMA20 trend agrees', al_iLNRRDir: 'regression line agrees', al_iMACDSmaDir: 'MACD slope agrees',
  al_iRSISmaDir: 'RSI slope agrees', al_iIMISmaDir: 'IMI slope agrees', al_iROCSmaDir: 'momentum agrees' };
const label = (k) => LABELS[k] || k.replace(/^tf=/, 'timeframe ').replace(/^cls=/, 'class ').replace(/^sess=/, 'session ')
  .replace(/^strat=/, 'strategy ').replace(/^type=/, '').replace(/^pat=/, 'pattern ').replace(/^qt=|^qb=/, 'quality ')
  .replace(/^area=/, 'target area ').replace(/^stT=|^stW=/, 'state ');

// Train with a walk-forward check, then refit on everything.
// opts.spreadOf(row) -> XM's spread in price; opts.minProb / opts.minEV: the autopilot's own bar, so
// the test picks exactly what autopilot would have taken, judged after the spread.
function trainModel(rows, t = 't1', opts = {}) {
  const { minProb = 0.55, minEV = 0.15 } = opts;
  const all = samplesFor(rows, t, opts);
  const res = { kind: MODEL_KIND, trained_at: new Date().toISOString(), target: t, n: all.length, ready: false, metrics: null, why: null };
  if (all.length < 120) { res.why = `needs at least 120 finished signals (has ${all.length})`; return { meta: res, model: null }; }
  const cut = Math.floor(all.length * 0.75);
  const train = all.slice(0, cut), test = all.slice(cut);
  const m1 = fitModel(train, opts);
  const p = test.map((s) => predict(m1, s.f));
  const y = test.map((s) => s.y);
  const base = train.reduce((a, s) => a + s.y, 0) / train.length;
  const ll = logloss(p, y);
  const llBase = logloss(y.map(() => base), y);
  // p is the chance of a profit after the spread: a win pays the target after the spread, a loss the stop
  const evNet = test.map((s, i) => p[i] * netR(s.rr, s.risk, s.sp) - (1 - p[i]));
  const avg = (list, k) => (list.length ? round(list.reduce((a, s) => a + s[k], 0) / list.length, 3) : null);
  const picked = test.filter((s, i) => p[i] >= minProb && evNet[i] >= minEV);
  const top = test.map((s, i) => [p[i], s]).sort((a, b) => b[0] - a[0]).slice(0, Math.max(1, Math.floor(test.length / 3))).map((x) => x[1]);
  const A = auc(p, y);
  res.metrics = {
    train: train.length, test: test.length, auc: A == null ? null : round(A, 3), base_rate: round(base, 3),
    logloss: round(ll, 3), logloss_base: round(llBase, 3), l2: m1.l2, calibrated: !!m1.cal,
    test_win_rate: round(y.reduce((a, v) => a + v, 0) / y.length, 3),
    avg_chance: round(p.reduce((a, v) => a + v, 0) / p.length, 3),
    // after XM's spread (what the account gets); *_gross: Tradepedia's own record
    all_avg_r: avg(test, 'rNet'), picked_n: picked.length, picked_avg_r: avg(picked, 'rNet'),
    all_avg_r_gross: avg(test, 'r'), picked_avg_r_gross: avg(picked, 'r'),
    top_third_win: round(top.reduce((a, s) => a + s.y, 0) / top.length, 3),
    test_from: new Date(test[0].act).toISOString(), test_to: new Date(test[test.length - 1].act).toISOString(),
  };
  const mm = res.metrics;
  res.ready = mm.test >= 40 && A != null && A >= 0.55 && ll < llBase && mm.picked_n >= 10
    && mm.picked_avg_r > mm.all_avg_r && mm.picked_avg_r > 0;
  if (!res.ready) {
    // Name every check it failed (5 Dec: the old text listed only numbers that looked like a pass).
    const fails = [];
    if (mm.test < 40) fails.push(`only ${mm.test} test signals`);
    if (A == null || A < 0.55) fails.push(`AUC ${mm.auc} under 0.55`);
    if (!(ll < llBase)) fails.push(`win chances worse than the base rate (log loss ${mm.logloss} vs ${mm.logloss_base})`);
    if (mm.picked_n < 10) fails.push(`picked only ${mm.picked_n}`);
    else if (!(mm.picked_avg_r > mm.all_avg_r)) fails.push(`picks ${mm.picked_avg_r}R not above ${mm.all_avg_r}R for all, after the spread`);
    else if (!(mm.picked_avg_r > 0)) fails.push(`picks lose ${mm.picked_avg_r}R after the spread`);
    res.why = `walk-forward check not passed yet: ${fails.join('; ')}`;
  }
  const model = fitModel(all, opts);
  res.factors = model.names.map((k, j) => ({ k, label: label(k), w: round(model.w[j], 3) }))
    .sort((a, b) => Math.abs(b.w) - Math.abs(a.w)).slice(0, 10);
  return { meta: res, model };
}

// ---- data store ---------------------------------------------------------------------------
async function catalogClass(symbol) {
  try { const c = await tradepedia.catalogEntry(symbol); return classOf(c && c.category); } catch (e) { return 'other'; }
}

function rowFromDetail(d, cls) {
  const raw = { ...d.raw }; delete raw.image;
  const o = outcome(raw);
  return { u: d.uid, s: d.symbol, cls, d: dirOf(raw), act: (o && o.act) || null, raw, fin: !!(o && o.final) };
}

// Signals still running after this long are no longer re-read.
const MAX_OPEN_MS = 21 * 86400000;

// Rows to Redis in a few commands whatever their number: one HSET for all of them, one ZREM for the
// finished ones, one ZADD for those still running. The ZADD score is the time each was last read, so
// the re-check (refreshOpen) goes round every running signal in turn. Before 6 Dec the score was the
// activation time: the 30 oldest unfinished signals came first on every run, forever, and a busy
// day's signals were never read again (5 Dec: 870 of 1,077 still looked "Activated").
async function saveRows(rows, now = Date.now()) {
  if (!rows.length) return;
  await db().hset(K.mlRows, Object.fromEntries(rows.map((r) => [r.u, r])));
  const done = new Set(rows.filter((r) => r.fin || (r.act && r.act < now - MAX_OPEN_MS)).map((r) => r.u));
  const open = rows.filter((r) => !done.has(r.u));
  if (done.size) await db().zrem(K.mlOpen, ...done);
  if (open.length) await db().zadd(K.mlOpen, ...open.map((r) => ({ score: now, member: r.u })));
}

async function recordDetail(d) {
  const row = rowFromDetail(d, await catalogClass(d.symbol));
  await saveRows([row]);
  return row;
}

// A notice says what happened and when, even when the full signal cannot be read again: written
// onto the stored record the way Tradepedia writes it. An early close carries no price this way, so
// it counts as "ended" (left out of learning) until the full record is read.
function applyEvent(raw, ev) {
  const r = { ...raw };
  const at = tradepedia.utcToServer(ev.at);
  if (!at) return r;
  if (/^t[123]$/.test(ev.kind)) {
    const k = `reached${ev.kind.toUpperCase()}Date`;
    if (!r[k]) r[k] = at;
    if (!/stop|clos|cancel/i.test(String(r.currentStatus || ''))) r.currentStatus = `Target ${ev.kind[1]}`;
  } else if (ev.kind === 'stop') { if (!r.reachedStopDate) r.reachedStopDate = at; r.currentStatus = 'Stop'; }
  else if (ev.kind === 'closed') { if (!r.reachedEarlyExitDate) r.reachedEarlyExitDate = at; r.currentStatus = 'Closed'; }
  else if (ev.kind === 'cancelled') r.currentStatus = 'Cancelled';
  return r;
}

// Read these signals again from Tradepedia (five at a time, within the time budget) and store what
// they did. events: uid -> the notices seen for it, used when a signal cannot be read in full.
// Reads skip the 1-hour detail cache: the learner needs only the record, and a cached copy of the
// candles would cost Redis traffic for nothing.
async function refreshUids(uids, { budgetMs = 25000, events = new Map(), fetch = tradepedia.fetchDetail } = {}) {
  const started = Date.now();
  const list = [...new Set(uids)];
  const rows = [], failed = [];
  let i = 0;
  for (; i < list.length && Date.now() - started < budgetMs; i += 5) {
    const got = await Promise.all(list.slice(i, i + 5).map(async (u) => {
      try { const d = await fetch(u); return rowFromDetail(d, await catalogClass(d.symbol)); }
      catch (e) { failed.push({ u, missing: /missing|404/.test(String(e.message)) }); return null; }
    }));
    rows.push(...got.filter(Boolean));
  }
  let patched = 0;
  const patchable = failed.filter((f) => events.has(f.u));
  if (patchable.length) {
    const stored = (await db().hmget(K.mlRows, ...patchable.map((f) => f.u))) || {};
    for (const f of patchable) {
      const s = stored[f.u];
      const row = typeof s === 'string' ? JSON.parse(s) : s;
      if (!row || !row.raw) continue;
      let raw = row.raw;
      for (const ev of [...events.get(f.u)].sort((a, b) => (a.at || 0) - (b.at || 0))) raw = applyEvent(raw, ev);
      const o = outcome(raw);
      rows.push({ ...row, raw, fin: !!(o && o.final) });
      patched++;
    }
  }
  await saveRows(rows);
  // Gone from Tradepedia and nothing else to go on: stop asking for it.
  const gone = failed.filter((f) => f.missing && !events.has(f.u)).map((f) => f.u);
  if (gone.length) await db().zrem(K.mlOpen, ...gone);
  return { read: rows.length - patched, patched, finished: rows.filter((r) => r.fin).length, failed: failed.length - patched,
    left: Math.max(0, list.length - i) };
}

// Tradepedia's result notices (target, stop, closed, cancelled) from the poll: each signal named is
// read again at once, while Tradepedia still has it. Only signals the learner follows (activated and
// still running): a signal cancelled before it ever activated is not a trade to learn from.
async function recordEvents(events, { budgetMs = 25000, fetch } = {}) {
  const byUid = new Map();
  for (const ev of events || []) if (ev && ev.uid) byUid.set(ev.uid, [...(byUid.get(ev.uid) || []), ev]);
  const uids = [...byUid.keys()];
  const scores = uids.length ? (await db().zmscore(K.mlOpen, uids)) || [] : [];
  const followed = uids.filter((u, i) => scores[i] != null);
  if (!followed.length) return { read: 0, patched: 0, finished: 0, failed: 0, left: 0, ignored: uids.length };
  const r = await refreshUids(followed, { budgetMs, events: byUid, ...(fetch ? { fetch } : {}) });
  return { ...r, ignored: uids.length - followed.length };
}

// Rows stored before 5 Dec read the side from the trend letters ("UD" = buy), which was wrong for sells
// such as Bull Traps: the side is worked out again from the levels on every load.
async function allRows() {
  const h = (await db().hgetall(K.mlRows)) || {};
  return Object.values(h).map((r) => (typeof r === 'string' ? JSON.parse(r) : r)).filter((r) => r && r.raw)
    .map((r) => ({ ...r, d: dirOf(r.raw) }));
}

// Re-read the running signals that were read longest ago: the safety net for a result notice the
// poll missed. Each one read moves to the back of the queue.
async function refreshOpen({ limit = 60, budgetMs = 30000, fetch } = {}) {
  const uids = await db().zrange(K.mlOpen, 0, limit - 1);
  const r = await refreshUids(uids, { budgetMs, ...(fetch ? { fetch } : {}) });
  return { refreshed: r.read + r.patched, finished: r.finished, failed: r.failed };
}

// Catch up: read every running signal once (those not read since this call began), within the
// budget. Run again until open_left is 0.
async function relabel({ budgetMs = 230000, fetch } = {}) {
  const started = Date.now();
  const out = { read: 0, finished: 0, failed: 0, rounds: 0 };
  const tried = new Set();
  while (Date.now() - started < budgetMs - 15000) {
    const head = await db().zrange(K.mlOpen, 0, 99, { withScores: true });
    const uids = [];
    for (let i = 0; i + 1 < head.length; i += 2) if (Number(head[i + 1]) < started && !tried.has(head[i])) uids.push(head[i]);
    if (!uids.length) break;
    uids.forEach((u) => tried.add(u));
    const r = await refreshUids(uids, { budgetMs: Math.min(60000, budgetMs - (Date.now() - started) - 10000), ...(fetch ? { fetch } : {}) });
    out.read += r.read + r.patched; out.finished += r.finished; out.failed += r.failed; out.rounds++;
    if (r.left) break;                                        // out of time inside the round
  }
  out.open = await db().zcard(K.mlOpen);
  out.open_left = await db().zcount(K.mlOpen, 0, started - 1);
  out.seconds = Math.round((Date.now() - started) / 1000);
  return out;
}

// Walk back through the notification history and record every activation not seen yet.
async function harvest({ budgetMs = 200000, maxDays = 120 } = {}) {
  const started = Date.now();
  const st = (await db().get(K.mlHarvest)) || { from: '', done: false, pages: 0, notes: 0, queue: [], oldest: null, added: 0 };
  const known = new Set((await db().hkeys(K.mlRows)) || []);
  const queue = new Set((st.queue || []).filter((u) => !known.has(u)));
  // 1) page back through notifications (a third of the budget at most)
  while (!st.done && Date.now() - started < budgetMs / 3 && queue.size < 600) {
    const notes = await tradepedia.pageNotes({ from: st.from, maxPages: 1 });
    st.pages++; st.notes += notes.length;
    for (const n of notes) if (tradepedia.isActivation(n) && !known.has(n.notelog_uid)) queue.add(n.notelog_uid);
    const last = notes[notes.length - 1];
    if (!last) { st.done = true; break; }
    st.from = last.notelog_id; st.oldest = last.notelog_on;
    if (notes.length < 15 || Date.parse(last.notelog_on + 'Z') < Date.now() - maxDays * 86400000) st.done = true;
  }
  // 2) fetch details, five at a time
  const list = [...queue];
  let i = 0;
  for (; i < list.length && Date.now() - started < budgetMs; i += 5) {
    await Promise.all(list.slice(i, i + 5).map(async (u) => {
      try { await recordDetail(await tradepedia.detail(u, { maxAgeMs: 6 * 3600000 })); st.added++; } catch (e) { /* skip */ }
    }));
  }
  st.queue = list.slice(i);
  st.updated_at = new Date().toISOString();
  await db().set(K.mlHarvest, st);
  return { done: st.done, pages: st.pages, notes: st.notes, queued: st.queue.length, added: st.added, oldest: st.oldest,
    rows: known.size + Math.min(i, list.length) };
}

// Keeps the newest `keep` signals (by activation) so the learning data stays small enough to load in one go.
async function pruneRows(rows, keep = 2500) {
  if (rows.length <= keep) return 0;
  const old = [...rows].sort((a, b) => (a.act || 0) - (b.act || 0)).slice(0, rows.length - keep).map((r) => r.u);
  for (let i = 0; i < old.length; i += 200) await db().hdel(K.mlRows, ...old.slice(i, i + 200));
  return old.length;
}

let modelMem = null;
async function loadModel() {
  if (modelMem && Date.now() - modelMem.loaded < 60000) return modelMem.value;
  let value = await db().get(K.mlModel);
  // A model stored before the six inputs counts as not trained, so the next run re-learns it.
  if (value && value.kind !== MODEL_KIND) value = null;
  modelMem = { loaded: Date.now(), value };
  return value;
}

// opts: { minProb, minEV } from Settings, so the test judges the picks autopilot would make.
async function retrain(target = 't1', opts = {}) {
  const rows = opts.rows || (await allRows());
  const spreadOf = await costs(rows);
  let viewOf = null;
  try {
    const views = require('./views');
    const tl = views.timeline(await views.list(), await views.history(500));
    if (Object.keys(tl).length) viewOf = (row) => views.signAt(tl, [row.s, row.raw && row.raw.symbol], row.act, row.d || dirOf(row.raw));
  } catch (e) { viewOf = null; }
  const { meta, model } = trainModel(rows, target, { ...opts, spreadOf, viewOf });
  const value = { ...meta, rows: rows.length, model };
  await db().set(K.mlModel, value);
  modelMem = { loaded: Date.now(), value };
  await db().del(K.insights);
  return meta;
}

// Score a new Tradepedia item: chance of reaching the chosen target, and expected R.
async function score(item, { cls } = {}) {
  if (!item.tp_raw) return null;
  const m = await loadModel();
  const raw = item.tp_raw;
  const o = outcome(raw);
  const row = { raw, d: item.signal.direction, cls: cls || (await catalogClass(raw.symbol)), act: (o && o.act) || Date.parse(item.created_at) };
  const t = (item.signal && item.signal.target) || 't1';
  const rr = o && o.rr[t] != null ? o.rr[t] : null;
  if (!m || !m.model) return { ready: false, why: (m && m.why) || 'model not trained yet', rr };
  let sp = 0;
  try { const r2 = { ...row, s: raw.symbol }; sp = (await costs([r2]))(r2) || 0; } catch (e) { sp = 0; }
  const view = item.view ? (item.view.agrees ? 1 : -1) : 0;
  const f = modelFeatures(row, t, sp, view);
  const p = predict(m.model, f);
  // The engine turns ev into "after XM's spread" itself, so ev is the before-spread figure that becomes
  // p x (target after the spread) - (1 - p) once the spread is taken off.
  const risk = Math.abs(Number(raw.en) - Number(raw.s2));
  const evNet = rr == null ? null : p * netR(rr, risk, sp) - (1 - p);
  const ev = evNet == null ? null : sp > 0 && risk > 0 ? (evNet * (risk + sp) + sp) / risk : evNet;
  const contrib = m.model.names.map((k, j) => ({ k, v: m.model.w[j] * (((f[k] || 0) - m.model.mean[j]) / m.model.std[j]) }))
    .filter((x) => Math.abs(x.v) > 0.05).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 4)
    .map((x) => ({ label: label(x.k), up: x.v > 0 }));
  return { ready: !!m.ready && m.target === t, p: round(p, 3), ev: ev == null ? null : round(ev, 2), rr,
    model_target: m.target, why: m.ready ? null : m.why, contrib };
}

// ---- insights -----------------------------------------------------------------------------
function stats(rs) {
  const n = rs.length; if (!n) return null;
  const sum = rs.reduce((a, v) => a + v, 0), avg = sum / n;
  const sd = Math.sqrt(rs.reduce((a, v) => a + (v - avg) ** 2, 0) / Math.max(1, n - 1));
  const wins = rs.filter((v) => v > 0).length;
  const gw = rs.filter((v) => v > 0).reduce((a, v) => a + v, 0), gl = -rs.filter((v) => v < 0).reduce((a, v) => a + v, 0);
  return { n, sum: round(sum), avg: round(avg, 3), win: round(wins / n, 3), pf: gl ? round(gw / gl, 2) : null,
    lcb: round(avg - sd / Math.sqrt(n), 3) };
}

function dims(row, o) {
  const raw = row.raw, sc = Number(raw.score) || 0;
  let aligned = 0; const sign = row.d === 'BUY' ? 1 : -1; for (const k of IND) aligned += (Number(raw[k]) || 0) * sign;
  return {
    symbol: row.s, class: row.cls, side: row.d, timeframe: raw.timeframe,
    score: sc >= 10 ? 'score 10' : sc >= 8 ? 'score 8–9' : 'score ≤7',
    trend: aligned >= 4 ? 'indicators agree' : aligned <= -2 ? 'indicators disagree' : 'indicators mixed',
    session: session(o.act || row.act || 0), strategy: raw.fullStrategy || '–',
  };
}

// Rule finder: which filter (one or two conditions) + which target would have done best.
function bestRules(rows, { minN = 15, top = 8 } = {}) {
  const groups = new Map();
  for (const row of rows) {
    const o = outcome(row.raw); if (!o) continue;
    const dm = dims(row, o), keys = Object.keys(dm);
    for (const t of TARGETS) {
      const r = o.r[t]; if (r == null) continue;
      const add = (label, conds) => { const k = `${t}|${label}`; let g = groups.get(k); if (!g) groups.set(k, g = { t, conds, rs: [] }); g.rs.push(r); };
      add('all', []);
      for (let a = 0; a < keys.length; a++) {
        add(`${keys[a]}=${dm[keys[a]]}`, [[keys[a], dm[keys[a]]]]);
        for (let b = a + 1; b < keys.length; b++) add(`${keys[a]}=${dm[keys[a]]}&${keys[b]}=${dm[keys[b]]}`, [[keys[a], dm[keys[a]]], [keys[b], dm[keys[b]]]]);
      }
    }
  }
  const scored = [...groups.values()].filter((g) => g.rs.length >= minN).map((g) => ({ target: g.t, conds: g.conds, ...stats(g.rs) }));
  const baseline = TARGETS.map((t) => scored.find((g) => g.target === t && !g.conds.length)).filter(Boolean);
  const best = scored.filter((g) => g.conds.length && g.sum > 0).sort((a, b) => b.lcb - a.lcb || b.sum - a.sum).slice(0, top);
  const worst = scored.filter((g) => g.conds.length && g.target === 't1').sort((a, b) => a.sum - b.sum).slice(0, 4);
  return { baseline, best, worst };
}

// Perfect hindsight: the set of past signals (with the best target for each) that would
// have made the most, while never holding more than `maxOpen` trades at once.
function hindsight(rows, { days = 30, maxOpen = 4, riskPct = 1, start = 1000, now = Date.now() } = {}) {
  const from = now - days * 86400000;
  const cands = [];
  for (const row of rows) {
    const o = outcome(row.raw); if (!o || !o.act || o.act < from) continue;
    let best = null;
    for (const t of TARGETS) if (o.r[t] > 0 && o.at[t] && (!best || o.r[t] > best.r)) best = { t, r: o.r[t], end: o.at[t] };
    if (best) cands.push({ row, o, ...best, startT: o.act });
  }
  const chosen = [];
  for (const c of cands.sort((a, b) => b.r - a.r)) {
    // the most trades that overlap at any moment of c's lifetime, counting c
    const events = chosen.filter((x) => x.startT < c.end && x.end > c.startT)
      .flatMap((x) => [[Math.max(x.startT, c.startT), 1], [Math.min(x.end, c.end), -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let open = 0, peak = 0; for (const [, d] of events) { open += d; peak = Math.max(peak, open); }
    if (peak + 1 <= maxOpen) chosen.push(c);
  }
  let bal = start;
  for (const c of [...chosen].sort((a, b) => a.end - b.end)) bal *= 1 + (riskPct / 100) * c.r;
  const share = (list, f) => { const m = {}; for (const x of list) { const k = f(x); m[k] = (m[k] || 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => ({ k, pct: round(v / list.length, 2) })); };
  const allDecided = rows.map((row) => ({ row, o: outcome(row.raw) })).filter((x) => x.o && x.o.act >= from && x.o.r.t1 != null);
  const avgScore = (list) => (list.length ? round(list.reduce((a, x) => a + (Number(x.row.raw.score) || 0), 0) / list.length, 1) : null);
  return {
    days, maxOpen, riskPct, signals: allDecided.length, n: chosen.length, sumR: round(chosen.reduce((a, c) => a + c.r, 0)),
    balance: round(bal), start,
    traits: { side: share(chosen, (c) => c.row.d), timeframe: share(chosen, (c) => c.row.raw.timeframe), symbol: share(chosen, (c) => c.row.s),
      target: share(chosen, (c) => c.t.toUpperCase()), avg_score: avgScore(chosen), avg_score_all: avgScore(allDecided) },
    trades: [...chosen].sort((a, b) => b.r - a.r).slice(0, 12).map((c) => ({ uid: c.row.u, symbol: c.row.s, side: c.row.d,
      tf: c.row.raw.timeframe, target: c.t.toUpperCase(), r: c.r, at: new Date(c.startT).toISOString(), hours: round((c.end - c.startT) / 3600000, 1) })),
  };
}

// The user's own decisions on cards vs what the signal then did (target 1).
function decisions(items) {
  const g = {};
  for (const it of items) {
    if (it.source !== 'tradepedia' || !it.tp_raw || it.reopen_of) continue;   // a re-open is the same signal again
    const o = it.shadow || outcome(it.tp_raw); if (!o || !o.r || o.r.t1 == null) continue;
    const k = it.status === 'skipped' && it.skip_by === 'rr' ? 'Below the risk-to-reward rule'
      : it.status === 'skipped' && it.skip_by === 'view' ? 'Stopped by your kill switch'
      : { executed: 'Taken', denied: 'Denied by you', expired: 'Missed (expired)', skipped: 'Skipped by autopilot',
        rejected: 'Blocked by the risk limits', blocked: 'Blocked by the risk limits', suspended: 'Blocked by the risk limits' }[it.status];
    if (!k) continue;
    (g[k] = g[k] || []).push(o.r.t1);
  }
  return Object.entries(g).map(([k, rs]) => ({ group: k, ...stats(rs) }));
}

module.exports = { modelFeatures, MODEL_INPUTS, MODEL_KIND, outcome, features, fit, fitModel, platt, logloss, predict, auc, trainModel, samplesFor, recordDetail, saveRows,
  applyEvent, refreshUids, recordEvents, allRows, refreshOpen, relabel, harvest, retrain, loadModel, score, bestRules, hindsight,
  decisions, stats, classOf, catalogClass, session, dirOf, rowFromDetail, pruneRows, netR, spreadFn, costs, IND };
