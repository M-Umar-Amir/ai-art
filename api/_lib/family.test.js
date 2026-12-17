// linked markets (17 Dec): Dollar V1-V3 hold one open trade per family and direction
const test = require('node:test');
const assert = require('node:assert');
const family = require('./family');
const pos = (mk, direction, market) => ({ direction, market, x: { mk } });

test('gold open blocks a silver buy but not a silver sell or an oil buy', () => {
  const P = [pos('GOLD', 'BUY', 'Gold')];
  assert.match(family.blockWhy('usd2', P, 'SILVER', 'BUY'), /buy on Gold is already open in the same family \(metals\)/);
  assert.equal(family.blockWhy('usd2', P, 'SILVER', 'SELL'), null);
  assert.equal(family.blockWhy('usd2', P, 'OIL', 'BUY'), null);
});
test('currency pairs count by their bet on the dollar: EURUSD buy and USDJPY sell are the same bet', () => {
  assert.ok(family.blockWhy('usd4', [pos('EURUSD', 'BUY', 'EUR/USD')], 'USDJPY', 'SELL'));
  assert.equal(family.blockWhy('usd4', [pos('EURUSD', 'BUY', 'EUR/USD')], 'USDJPY', 'BUY'), null);
});
test('Dollar V1 positions keep the market in own.mk; other bots are not limited', () => {
  assert.ok(family.blockWhy('usd', [{ direction: 'SELL', market: 'Nasdaq 100', own: { mk: 'NASDAQ' } }], 'SPX', 'SELL'));
  assert.equal(family.blockWhy('ta41', [pos('GOLD', 'BUY', 'Gold')], 'SILVER', 'BUY'), null);
  assert.equal(family.blockWhy('w500', [pos('GOLD', 'BUY', 'Gold')], 'SILVER', 'BUY'), null);
});
