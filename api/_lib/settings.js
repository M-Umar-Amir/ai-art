// Desk settings, changed from the Settings tab. Every value is clamped to the rule book.
const { K, db } = require('./store');

const DEFAULTS = {
  autopilot: false,      // take signals the model rates well, without asking
  minProb: 0.55,         // model's chance of reaching the target
  minEV: 0.15,           // expected result in R (1R = the money at risk)
  riskPct: 1,            // per trade; the rule book allows 1–2 %
  maxOpenRisk: 20,       // combined risk of all open trades, % of equity (user's limit 5 Dec 2026)
  autoBy: 'model',       // autopilot follows the 'model' or the 'rulebook'
  trustEarly: false,     // let autopilot follow its helper before the helper has passed its test
  target: 't1',          // which Tradepedia target is the take-profit
  mt5: false,            // also send fills to the MT5 Expert Advisor
  goal: { amount: 2000, by: '2027-01-01' },
};

const clamp = (v, lo, hi, d) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);

function clean(input, base = DEFAULTS) {
  const s = { ...base, ...(input || {}) };
  return {
    autopilot: !!s.autopilot,
    minProb: clamp(s.minProb, 0.4, 0.9, DEFAULTS.minProb),
    minEV: clamp(s.minEV, -0.5, 2, DEFAULTS.minEV),
    riskPct: clamp(s.riskPct, 1, 2, DEFAULTS.riskPct),
    maxOpenRisk: clamp(s.maxOpenRisk, 2, 20, DEFAULTS.maxOpenRisk),
    autoBy: s.autoBy === 'rulebook' ? 'rulebook' : 'model',
    trustEarly: !!s.trustEarly,
    target: ['t1', 't2', 't3'].includes(s.target) ? s.target : 't1',
    mt5: !!s.mt5,
    goal: {
      amount: clamp(s.goal && s.goal.amount, 100, 1e7, DEFAULTS.goal.amount),
      by: /^\d{4}-\d{2}-\d{2}$/.test(String(s.goal && s.goal.by)) ? s.goal.by : DEFAULTS.goal.by,
    },
  };
}

async function get() { return clean(await db().get(K.settings)); }
async function update(patch) {
  const next = clean(patch, await get());
  await db().set(K.settings, next);
  return next;
}

module.exports = { DEFAULTS, get, update, clean };
