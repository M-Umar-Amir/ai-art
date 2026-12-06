// The desk's rulebook (the client's rules, 6 Dec 2026). The model and the learned points keep
// learning for later; trades follow these rules:
//   1. Only signals Tradepedia has Activated are traded (a Waiting signal never is).
//   2. Target 1 must pay at least minRR times the stop-loss distance (default 1:2), measured on
//      Tradepedia's own entry, stop-loss and target 1, whichever target the desk takes profit at.
//   3. Hitting the stop-loss loses riskPct of equity (default 1%). Lots come in steps, so the size is
//      the step nearest to it, and a trade is not taken unless that lands within 20% of it.
//   4. A signal Tradepedia cancels is cancelled on the desk: a card waiting for an OK is withdrawn
//      and an open trade is closed (engine.cancelSignals).
// research() reports what Tradepedia's signals did under rule 2, from Tradepedia's own record.
const learn = require('./learn');

const round2 = (v) => Math.round(v * 100) / 100;
const SIZE_BAND = 0.2;   // rule 3: the size may land 20% either side of the risk per trade

// How many times the stop-loss distance the target is from the entry (2 = "1:2").
function rrOf(entry, sl, tp) {
  const [e, s, t] = [entry, sl, tp].map(Number);
  if (![e, s, t].every(Number.isFinite) || tp == null) return null;
  const risk = Math.abs(e - s);
  return risk > 0 ? round2(Math.abs(t - e) / risk) : null;
}

// Rule 2's figure for a desk card: Tradepedia's target 1 against its stop-loss. A signal typed in on
// the page uses its own take-profit, from its entry or, with none, from the live price.
function rr1(item, quote) {
  const raw = item && item.source === 'tradepedia' ? item.tp_raw : null;
  if (raw && raw.t1 != null) return rrOf(raw.en, raw.s2, raw.t1);
  const s = (item && item.signal) || {};
  const entry = s.entry != null ? s.entry : quote ? (s.direction === 'BUY' ? quote.ask : quote.bid) : null;
  if (entry == null || s.sl == null || s.tp == null) return null;
  return rrOf(entry, s.sl, s.tp);
}
const passes = (rr, minRR) => rr != null && rr + 1e-9 >= minRR;
const rrText = (v) => `1:${Number(v.toFixed(2))}`;

// The risk limits a trade is sized and checked against (risk.evaluate), from Settings.
function riskRules(base, st) {
  return { ...base, targetPct: st.riskPct, minPct: round2(st.riskPct * (1 - SIZE_BAND)), maxPct: round2(st.riskPct * (1 + SIZE_BAND)),
    nearest: true, maxOpenRiskPct: st.maxOpenRisk };
}

// How a signal ended at this target, by Tradepedia's record.
function endOf(o, k) {
  const r = o.r[k];
  if (r == null) return 'running';
  if (r === -1 && o.stop) return 'stop';
  if (o.rr[k] != null && r === o.rr[k] && r > 0) return 'target';
  return o.exit ? 'closed' : 'ended';
}

function summarize(list, k, spreadOf) {
  const done = list.filter((x) => x.end !== 'running');
  const count = (e) => done.filter((x) => x.end === e).length;
  const gross = done.map((x) => x.o.r[k]);
  const net = spreadOf ? done.map((x) => learn.netR(x.o.r[k], Math.abs(Number(x.row.raw.en) - Number(x.row.raw.s2)), spreadOf(x.row))) : null;
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const avg = (a) => (a && a.length ? Math.round((sum(a) / a.length) * 1000) / 1000 : null);
  const rrs = list.map((x) => x.o.rr.t1).sort((a, b) => a - b);
  return {
    n: list.length, finished: done.length, running: list.length - done.length,
    target: count('target'), stop: count('stop'), closed: count('closed') + count('ended'),
    closed_up: done.filter((x) => x.end !== 'target' && x.end !== 'stop' && x.o.r[k] > 0).length,
    win: done.length ? Math.round((done.filter((x) => x.o.r[k] > 0).length / done.length) * 1000) / 1000 : null,
    avg_r: avg(gross), sum_r: Math.round(sum(gross) * 100) / 100,
    avg_r_net: avg(net), sum_r_net: net ? Math.round(sum(net) * 100) / 100 : null,
    median_rr: rrs.length ? rrs[Math.floor(rrs.length / 2)] : null,
  };
}

// What Tradepedia's activated signals did, split by rule 2: the ones that pass (target 1 at least
// minRR times the stop-loss) and the ones that do not. Results are in R (1R = what a trade risks),
// at the desk's take-profit target, as Tradepedia recorded them and after XM's spread.
// rows: learn.allRows(); spreadOf(row) -> XM's spread in price (learn.costs), or null.
function research(rows, { minRR = 2, target = 't1', spreadOf = null, since = 0 } = {}) {
  const all = [];
  for (const row of rows || []) {
    const o = learn.outcome(row.raw);
    if (!o || o.rr.t1 == null || !o.act || o.act < since) continue;
    all.push({ row, o, end: endOf(o, target), pass: passes(o.rr.t1, minRR) });
  }
  const pass = all.filter((x) => x.pass), fail = all.filter((x) => !x.pass);
  const by = (list, key) => {
    const g = {};
    for (const x of list) (g[key(x)] = g[key(x)] || []).push(x);
    return Object.entries(g).map(([name, l]) => ({ name, ...summarize(l, target, spreadOf) }))
      .filter((x) => x.finished >= 5).sort((a, b) => b.finished - a.finished);
  };
  const acts = all.map((x) => x.o.act);
  return {
    min_rr: minRR, target, first: acts.length ? new Date(Math.min(...acts)).toISOString() : null,
    last: acts.length ? new Date(Math.max(...acts)).toISOString() : null,
    pass: summarize(pass, target, spreadOf), fail: summarize(fail, target, spreadOf), all: summarize(all, target, spreadOf),
    by_timeframe: by(pass, (x) => String(x.row.raw.timeframe || '?')).slice(0, 8),
    by_class: by(pass, (x) => x.row.cls || 'other').slice(0, 6),
    by_side: by(pass, (x) => x.row.d || '?'),
  };
}

module.exports = { SIZE_BAND, rrOf, rr1, passes, rrText, riskRules, endOf, research };
