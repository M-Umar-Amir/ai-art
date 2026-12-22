// Live vs lab monitor (user 17 Dec: "both" = #5 live-vs-lab check + #6 open-risk cap, after the Medallion talk). Read only.
// For each part it compares the live closed trades since FROM with the 2-year lab trades of the same rule (ml-lab
// scripts/superbot4.js LABR=out/sb_taken.json, the trades the lab wallet actually took, live rules: step lock, news, 10 pm):
// z = (live total - n x lab average) / (sqrt(n) x lab spread). Status: 'early' under 5 trades, 'ok' z >= -1, 'watch' z < -1
// (worse than about 5 in 6 lab runs of the same length), 'drift' z < -1.96 (worse than about 39 in 40).
// Units: R (result / risk at entry) for the Chart reader parts; % of the balance for the pullback (its risk tiers differ).
const FROM = Date.parse('2026-12-14T09:00:00Z');   // the replays of 14 Dec: every bot's record since then follows today's rules
const LAB = {
  C: { mu: 0.262, sd: 1.533, win: 0.462, pf: 1.64, n: 500, unit: 'R', name: 'Chart reader 5' },
  A: { mu: 0.104, sd: 1.386, win: 0.37, pf: 1.24, n: 594, unit: 'R', name: 'Chart reader A+' },
  // 21 Dec audit: 3x+ candles at 0.5% with XM fills (ml-lab out/audit/sb_taken_final.json); live P trades count from then
  // 22 Dec: risk 0.5% -> 0.375%, so the lab's % of balance is scaled by 0.75
  P: { mu: 0.082, sd: 0.731, win: 0.38, pf: 1.35, n: 505, unit: '%', name: 'Fibonacci pullback', from: Date.parse('2026-12-22T14:30:00Z') },   // 21 Dec eve: 50% level (ml-lab out/audit/pbfib/pb_f0.5.json); 61.8% was mu 0.105 sd 1.104 win 0.359 pf 1.31 n 396
};
const num = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
// one closed trade's result in the part's unit (null when it cannot be told)
function valueOf(c, unit) {
  if (unit === '%') { const before = Number(c.balance_after) - Number(c.pnl); return before > 0 ? (c.pnl / before) * 100 : null; }
  if (c.r != null && Number.isFinite(Number(c.r))) return Number(c.r);
  return c.risk_amount > 0 ? c.pnl / c.risk_amount : null;
}
function check(closed, key, { from = FROM } = {}) {
  const L = LAB[key]; from = Math.max(from, L.from || 0);
  const xs = (closed || []).map(num).filter((c) => c && !c.part && Date.parse(c.closed_at) >= from).map((c) => valueOf(c, L.unit)).filter((v) => v != null);
  const n = xs.length, sum = xs.reduce((a, x) => a + x, 0), won = xs.filter((x) => x > 0).length;
  const z = n ? (sum - n * L.mu) / (Math.sqrt(n) * L.sd) : 0;
  const status = n < 5 ? 'early' : z >= -1 ? 'ok' : z >= -1.96 ? 'watch' : 'drift';
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return { key, name: L.name, unit: L.unit, n, avg: n ? r3(sum / n) : null, lab: L.mu, labWin: L.win, win: n ? r3(won / n) : null, z: r3(z), status,
    // the range a lab run of n trades lands in 5 times in 6 (average per trade)
    low: n ? r3(L.mu - L.sd / Math.sqrt(n)) : null };
}
module.exports = { FROM, LAB, valueOf, check };
