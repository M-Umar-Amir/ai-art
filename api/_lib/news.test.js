// ForexFactory news rules (17 Dec): which releases count for a market, no entry within an hour, close-soon window
const test = require('node:test');
const assert = require('node:assert');
const news = require('./news');
const own = require('./ownsignals');
const T = Date.parse('2026-12-18T13:30:00Z');
const EV = [{ t: T, cur: 'USD', title: 'CPI m/m' }, { t: T + 3 * 3600000, cur: 'GBP', title: 'BOE rate' }];

test("a market's currencies: both sides of a pair, USD for gold and US indices, EUR for DAX", () => {
  assert.deepEqual(news.cursOf('EURUSD', own.ALL), ['EUR', 'USD']);
  assert.deepEqual(news.cursOf('GOLD', own.ALL), ['USD']);
  assert.deepEqual(news.cursOf('DAX', own.ALL), ['EUR']);
});
test('no entry from 1 hour before to 1 hour after; other currencies do not count', () => {
  assert.match(news.blockWhy('GOLD', EV, T - 50 * 60000, own.ALL), /USD CPI m\/m at 13:30 UTC/);
  assert.ok(news.blockWhy('GOLD', EV, T + 59 * 60000, own.ALL));
  assert.equal(news.blockWhy('GOLD', EV, T - 61 * 60000, own.ALL), null);
  assert.equal(news.blockWhy('DAX', EV, T, own.ALL), null);
});
test('close-soon: only a release in the next 30 minutes, not one already out', () => {
  assert.equal(news.soon('GOLD', EV, T - 20 * 60000, own.ALL).title, 'CPI m/m');
  assert.equal(news.soon('GOLD', EV, T - 40 * 60000, own.ALL), null);
  assert.equal(news.soon('GOLD', EV, T + 60000, own.ALL), null);
});
