// inverse accounts (17 Dec): the opposite trade of a rejected setup
const test = require('node:test');
const assert = require('node:assert');
const inverse = require('./inverse');

test('a rejected buy with its own stop becomes a sell with the stop mirrored above', () => {
  const r = inverse.of('BUY', 100, 98, 1);
  assert.deepEqual(r, { side: 'SELL', stop: 102, sd: 2 });
});
test('no stop: 1.5 average candles; no side or no range: nothing', () => {
  assert.deepEqual(inverse.of('SELL', 50, null, 2), { side: 'BUY', stop: 47, sd: 3 });
  assert.equal(inverse.of(null, 50, null, 2), null);
  assert.equal(inverse.of('BUY', 50, null, 0), null);
});
test('every bot but EWP, the $500 wallet and removed ones has an inverse account', () => {
  assert.deepEqual(Object.keys(inverse.PARENT).sort(), ['apv2', 'apv3', 'c5v2', 'c5v3', 'ta', 'ta41', 'usd', 'usd2', 'usd4']);
});
