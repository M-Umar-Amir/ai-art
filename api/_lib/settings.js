// Desk settings, changed from the Settings tab. Every value is clamped to the rule book.
const { K, db } = require('./store');

const DEFAULTS = {
  autopilot: false,      // take signals that pass the rules, without asking
  autoBy: 'rulebook',    // autopilot follows the 'rulebook' (the client's rules, api/_lib/rules.js) or the 'model'
  minRR: 2,              // rule: target 1 must pay at least this many times the stop-loss distance (1:2)
  riskPct: 1,            // rule: hitting the stop-loss loses this % of equity
  maxOpenRisk: 20,       // combined risk of all open trades, % of equity (user's limit 5 Dec 2026)
  trustEarly: false,     // Model only: let autopilot follow it before it has passed its test
  target: 't1',          // which Tradepedia target is the take-profit
  mt5: false,            // also send fills to the MT5 Expert Advisor
  goal: { amount: 2000, by: '2027-01-01' },
  rulesSince: null,      // when autopilot last switched to the rulebook (the rulebook's own track record starts here)
  // Kept for the model's own test while it learns (no longer on the Settings page, 6 Dec 2026: the
  // client found "Lowest chance to win" confusing and replaced "Lowest expected profit" with minRR).
  minProb: 0.55,
  minEV: 0.15,
};

const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : d);

function clean(input, base = DEFAULTS) {
  const s = { ...base, ...(input || {}) };
  return {
    autopilot: !!s.autopilot,
    autoBy: s.autoBy === 'model' ? 'model' : 'rulebook',
    minRR: clamp(s.minRR, 0.5, 5, DEFAULTS.minRR),
    riskPct: clamp(s.riskPct, 1, 2, DEFAULTS.riskPct),
    maxOpenRisk: clamp(s.maxOpenRisk, 2, 20, DEFAULTS.maxOpenRisk),
    trustEarly: !!s.trustEarly,
    target: ['t1', 't2', 't3'].includes(s.target) ? s.target : 't1',
    mt5: !!s.mt5,
    goal: {
      amount: clamp(s.goal && s.goal.amount, 100, 1e7, DEFAULTS.goal.amount),
      by: /^\d{4}-\d{2}-\d{2}$/.test(String(s.goal && s.goal.by)) ? s.goal.by : DEFAULTS.goal.by,
    },
    rulesSince: s.rulesSince && Date.parse(s.rulesSince) ? new Date(Date.parse(s.rulesSince)).toISOString() : null,
    minProb: clamp(s.minProb, 0.4, 0.9, DEFAULTS.minProb),
    minEV: clamp(s.minEV, -0.5, 2, DEFAULTS.minEV),
  };
}

async function get() { return clean(await db().get(K.settings)); }
async function update(patch) {
  const prev = await get();
  const next = clean(patch, prev);
  // The rulebook's track record starts when autopilot starts following it.
  if (next.autopilot && next.autoBy === 'rulebook' && !(prev.autopilot && prev.autoBy === 'rulebook' && prev.rulesSince)) {
    next.rulesSince = new Date().toISOString();
  }
  await db().set(K.settings, next);
  return next;
}

module.exports = { DEFAULTS, get, update, clean };
