const test = require('node:test'), assert = require('node:assert');
const brake = require('./brake');
test('brake: 3 losses in a row turn it on, a win resets, break-even and extras do not count', async () => {
  const c = (pnl, t, x = {}) => ({ pnl, closed_at: `2026-12-17T0${t}:00:00Z`, ...x });
  assert.equal(brake.step(0, [c(-5, 1), c(-5, 2)]), 2);
  assert.equal(brake.on(brake.step(2, [c(0, 3), c(-1, 4)])), true);
  assert.equal(brake.step(3, [c(2, 5)]), 0);
  assert.equal(brake.step(2, [c(-1, 6, { extra: true }), c(-1, 7, { part: true })]), 2);
  const mem = { 'tr:brake': null, L: [JSON.stringify(c(-1, 9)), JSON.stringify(c(-1, 8)), JSON.stringify(c(3, 7)), JSON.stringify(c(-1, 6))] };
  const db = () => ({ hgetall: async () => null, lrange: async () => mem.L });
  assert.deepEqual(await brake.load(db, 'exp:brake', () => 'L', ['ta41']), { ta41: 2 });
});
