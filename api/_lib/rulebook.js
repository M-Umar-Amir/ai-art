// The rulebook: plain trading rules ("Sell · Crypto", "Indicators disagree", "M30 timeframe" …),
// each with a weight in R that says how much a signal matching it tends to add to or take from
// the result. It learns from the model's findings one finished signal at a time:
//
//   expected R of a signal  =  baseline + sum of the weights of the rules it matches
//   after each finished signal:  error = actual R − expected R
//                                each matching weight (and the baseline) += 0.01 × error
//
// The learning rate 0.01 keeps every step small, so a rule only moves after many signals agree.
// Signals are replayed in the order things happened: the rulebook's guess for a signal is taken
// at its activation (before its result was known), and it learns when the result arrives. Those
// guesses give an honest track record: did the signals it liked do better than all signals?
const { K, db } = require('./store');
const learn = require('./learn');

const LR = 0.01;
const CLIP = [-1.5, 4];          // one freak result cannot swing the rulebook
const MIN_SHOWN = 5;             // a rule appears in the panel after it has matched this many results
const CLASS = { fx: 'Forex', crypto: 'Crypto', metal: 'Metals', energy: 'Energy', index: 'Indices', equity: 'Stocks', other: 'Other' };
const TREND = { agree: 'indicators agree', mixed: 'indicators mixed', disagree: 'indicators disagree' };
const round = (v, d = 3) => Number(Number(v).toFixed(d));

function trendOf(raw, side) {
  const sign = side === 'BUY' ? 1 : -1;
  let al = 0;
  for (const k of learn.IND) al += (Number(raw[k]) || 0) * sign;
  return al >= 4 ? 'agree' : al <= -2 ? 'disagree' : 'mixed';
}

// The rules a signal matches. row: { raw, d (BUY/SELL), cls, s (symbol) }; act = activation time (ms).
function rulesOf(row, act) {
  const raw = row.raw, side = row.d, cls = row.cls || 'other', sc = Number(raw.score) || 0;
  const trend = trendOf(raw, side), sess = learn.session(act || row.act || 0);
  const keys = [`side:${side}`, `class:${cls}`, `score:${sc >= 10 ? '10' : sc >= 8 ? '8-9' : 'le7'}`, `trend:${trend}`,
    `session:${sess}`, `sideclass:${side}|${cls}`, `sidetrend:${side}|${trend}`, `sidesession:${side}|${sess}`];
  if (raw.timeframe) keys.push(`tf:${raw.timeframe}`);
  if (row.s) keys.push(`symbol:${row.s}`);
  if (raw.fullStrategy) keys.push(`strategy:${raw.fullStrategy}`);
  return keys;
}

const sideName = (x) => (x === 'BUY' ? 'Buy' : 'Sell');
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
function label(k) {
  const i = k.indexOf(':'), f = k.slice(0, i), v = k.slice(i + 1);
  const [a, b] = v.split('|');
  switch (f) {
    case 'side': return `${sideName(v)} signals`;
    case 'class': return CLASS[v] || v;
    case 'tf': return `${v} timeframe`;
    case 'score': return v === '10' ? 'Score 10' : v === '8-9' ? 'Score 8–9' : 'Score 7 or less';
    case 'trend': return cap(TREND[v] || v);
    case 'session': return `${v} session`;
    case 'sideclass': return `${sideName(a)} · ${CLASS[b] || b}`;
    case 'sidetrend': return `${sideName(a)} · ${TREND[b] || b}`;
    case 'sidesession': return `${sideName(a)} · ${b} session`;
    case 'symbol': return v;
    case 'strategy': return `Strategy: ${v}`;
    default: return k;
  }
}

function summary(rs) {
  if (!rs.length) return { n: 0, avg: null, sum: 0, win: null };
  const sum = rs.reduce((x, v) => x + v, 0);
  return { n: rs.length, avg: round(sum / rs.length), sum: round(sum, 2), win: round(rs.filter((v) => v > 0).length / rs.length) };
}

// Replays every signal with a known activation in time order. Returns the rulebook as it stands now.
// The weights learn Tradepedia's own results; the track record (ready or not, the chart) judges them
// after XM's spread, as the account gets them: spreadOf(row) -> spread in price (learn.costs).
function build(rows, { target = 't1', lr = LR, minEV = 0.15, now = Date.now(), recent = 100, spreadOf = null } = {}) {
  const ev = [];
  for (const row of rows) {
    const o = learn.outcome(row.raw);
    if (!o || !o.act) continue;
    const keys = rulesOf(row, o.act);
    const risk = Math.abs(Number(row.raw.en) - Number(row.raw.s2)), sp = spreadOf ? spreadOf(row) || 0 : 0;
    ev.push({ t: o.act, kind: 0, u: row.u, keys });
    const r = o.r[target];
    if (r != null) ev.push({ t: Math.max(o.act, o.at[target] || o.act), kind: 1, u: row.u, keys, r, risk, sp });
  }
  ev.sort((x, y) => x.t - y.t || x.kind - y.kind);

  const w = new Map(), n = new Map();
  let b = 0, steps = 0;
  const guess = (keys) => keys.reduce((s, k) => s + (w.get(k) || 0), b);
  const atActivation = new Map();
  const track = [];
  const total = ev.filter((e) => e.kind === 1).length;
  const every = Math.max(1, Math.ceil(total / 48));
  const snaps = [];
  let day = null;
  for (const e of ev) {
    if (!day && e.t > now - 86400000) day = { w: new Map(w), b, steps };
    if (e.kind === 0) { atActivation.set(e.u, guess(e.keys)); continue; }
    const y = Math.max(CLIP[0], Math.min(CLIP[1], e.r));
    const err = y - guess(e.keys);
    b += lr * err;
    for (const k of e.keys) { w.set(k, (w.get(k) || 0) + lr * err); n.set(k, (n.get(k) || 0) + 1); }
    steps++;
    if (atActivation.has(e.u)) {
      const p = atActivation.get(e.u);
      track.push({ t: e.t, p, r: e.r, pn: learn.netR(p, e.risk, e.sp), rn: learn.netR(e.r, e.risk, e.sp) });
      atActivation.delete(e.u);
    }
    if (steps % every === 0 || steps === total) snaps.push({ t: e.t, w: new Map(w), b });
  }
  if (!day) day = { w: new Map(w), b, steps };

  // Honest record: the guess was made when the signal activated, the result came later.
  // After the spread: a guess counts as "liked" when it clears minEV after the spread, as autopilot judges it.
  const last = track.slice(-recent);
  const all = summary(last.map((x) => x.rn));
  const pickedRs = last.filter((x) => x.pn >= minEV).map((x) => x.rn);
  const picked = summary(pickedRs);
  const ready = picked.n >= 15 && picked.avg > all.avg && picked.avg > 0;
  const why = ready ? null : picked.n < 15 ? `needs 15 signals it rated ${minEV}R or better among its last ${last.length} guesses (has ${picked.n})`
    : `the signals it rated well made ${picked.avg}R each vs ${all.avg}R for all, after the spread`;

  const rules = [...w.entries()].map(([k, v]) => ({ k, label: label(k), w: round(v), n: n.get(k) || 0, d24: round(v - (day.w.get(k) || 0)) }));
  const shown = rules.filter((x) => x.n >= MIN_SHOWN);
  const withSeries = (x) => ({ ...x, series: snaps.map((s) => round(s.w.get(x.k) || 0)) });
  const boosts = shown.filter((x) => x.w > 0).sort((p, q) => q.w - p.w).slice(0, 8).map(withSeries);
  const penalties = shown.filter((x) => x.w < 0).sort((p, q) => p.w - q.w).slice(0, 8).map(withSeries);

  // Cumulative R of every signal vs only the ones the rulebook rated well (at activation), for the chart.
  const curve = [];
  let ca = 0, cp = 0;
  const stride = Math.max(1, Math.ceil(track.length / 80));
  track.forEach((x, i) => {
    ca += x.rn; if (x.pn >= minEV) cp += x.rn;
    if (i % stride === 0 || i === track.length - 1) curve.push({ t: x.t, all: round(ca, 2), picked: round(cp, 2) });
  });

  return {
    built_at: new Date(now).toISOString(), lr, target, minEV, steps, steps24: steps - day.steps,
    bias: round(b), bias24: round(b - day.b), rules_total: rules.length, shown_total: shown.length,
    boosts, penalties, snaps_t: snaps.map((s) => s.t),
    track: { recent: last.length, all, picked, ready, why, total: track.length, after_spread: !!spreadOf },
    curve,
    weights: Object.fromEntries(rules.filter((x) => Math.abs(x.w) >= 0.001).map((x) => [x.k, x.w])),
    all_rules: shown.sort((p, q) => q.w - p.w).map(({ k, label: l, w: v, n: c, d24 }) => ({ k, label: l, w: v, n: c, d24 })),
  };
}

// The rulebook's expected R for a new signal, with the rules that moved it most.
function score(book, row, act) {
  if (!book || !book.weights) return null;
  const parts = rulesOf(row, act).map((k) => ({ k, w: book.weights[k] || 0 })).filter((x) => Math.abs(x.w) >= 0.005);
  const ev = round(book.bias + parts.reduce((s, x) => s + x.w, 0), 2);
  return { ev, ready: !!(book.track && book.track.ready), steps: book.steps,
    reasons: parts.sort((p, q) => Math.abs(q.w) - Math.abs(p.w)).slice(0, 3).map((x) => ({ label: label(x.k), w: round(x.w, 2) })) };
}

let mem = null;
async function load() {
  if (mem && Date.now() - mem.at < 60000) return mem.value;
  const value = await db().get(K.rulebook);
  mem = { at: Date.now(), value };
  return value;
}
async function save(book) {
  await db().set(K.rulebook, book);
  await db().set(K.rulebookBrief, brief(book));   // small copy for the page's 15-second poll
  mem = { at: Date.now(), value: book };
  return book;
}
async function rebuild({ target = 't1', minEV = 0.15, rows } = {}) {
  const list = rows || (await learn.allRows());
  return save(build(list, { target, minEV, spreadOf: await learn.costs(list) }));
}
// What the page needs on every poll (the full rulebook comes with the insights).
const brief = (b) => (b ? { built_at: b.built_at, lr: b.lr, steps: b.steps, steps24: b.steps24, target: b.target,
  ready: b.track.ready, why: b.track.why, picked: b.track.picked, all: b.track.all } : null);

module.exports = { LR, build, score, rulesOf, label, load, save, rebuild, brief };
