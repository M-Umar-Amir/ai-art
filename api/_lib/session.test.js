const test = require('node:test'), assert = require('node:assert');
const se = require('./session');
const at = (h) => Date.UTC(2026, 11, 18, h, 30);
test('sessions: gold only late New York (16-21 UTC)', () => {
  assert.equal(se.blockWhy('GOLD', at(17), 'sb'), null);
  assert.match(se.blockWhy('GOLD', at(3), 'sb'), /late New York/);
  assert.match(se.blockWhy('GOLD', at(13), 'ta'), /London \+ New York/);
});
test('sessions: oil, silver, bitcoin, S&P', () => {
  assert.equal(se.blockWhy('OIL', at(13), 'ta'), null);
  assert.ok(se.blockWhy('OIL', at(2), 'ta'));
  assert.equal(se.blockWhy('SILVER', at(2), 'ta'), null);
  assert.ok(se.blockWhy('SILVER', at(9), 'ta'));
  assert.ok(se.blockWhy('BTC', at(18), 'usd'));
  assert.equal(se.blockWhy('BTC', at(2), 'usd'), null);
  assert.ok(se.blockWhy('SPX', at(4), 'sb'));
  assert.equal(se.blockWhy('SPX', at(14), 'sb'), null);
});
test('sessions: Nikkei and GBPJPY never; other markets always; EWP exempt', () => {
  for (let h = 0; h < 24; h++) { assert.ok(se.blockWhy('NI225', at(h), 'sb')); assert.ok(se.blockWhy('GBPJPY', at(h), 'ta')); assert.equal(se.blockWhy('NASDAQ', at(h), 'sb'), null); }
  assert.equal(se.blockWhy('GOLD', at(3), 'ewp'), null);
});
