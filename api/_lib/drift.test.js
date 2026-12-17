const test = require('node:test'), assert = require('node:assert');
const d = require('./drift');
const at = '2026-12-15T10:00:00Z';
test('drift: under 5 trades is too early; in line, watch and drifting by how far below the lab average', () => {
  assert.equal(d.check([{ r: -1, closed_at: at }], 'C').status, 'early');
  const many = (r, n) => Array.from({ length: n }, () => ({ r, closed_at: at }));
  assert.equal(d.check(many(0.3, 20), 'C').status, 'ok');
  assert.equal(d.check(many(-0.15, 20), 'C').status, 'watch');      // z = (-3 - 5.24) / (4.47 x 1.533) = -1.2
  assert.equal(d.check(many(-0.5, 20), 'C').status, 'drift');       // z = -2.2
});
test('drift: older trades, partial closes and the pullback in % of the balance', () => {
  assert.equal(d.check([{ r: -1, closed_at: '2026-12-10T00:00:00Z' }], 'C').n, 0);
  assert.equal(d.check([{ r: -1, closed_at: at, part: true }], 'C').n, 0);
  assert.equal(d.valueOf({ pnl: 20, balance_after: 2020 }, '%'), 1);
  assert.equal(d.valueOf({ pnl: -10, risk_amount: 20 }, 'R'), -0.5);   // main bots: no r, use the dollar risk
});
