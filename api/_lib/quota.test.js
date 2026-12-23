const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const quota = require('./quota');
test('23 Dec: an extra trade is skipped when the spread is over 5% of its stop', () => {
  assert.equal(quota.spreadWhy(0.5, 10), null, 'exactly 5% is allowed');
  assert.equal(quota.spreadWhy(0.1, 10), null);
  assert.match(quota.spreadWhy(0.51, 10), /5\.1% of the stop distance \(extra trades: 5% at most\)/);
  assert.ok(quota.spreadWhy(2.4, 10), 'was allowed at 25%');
  assert.ok(quota.spreadWhy(0, 0), 'no stop distance: skipped');
});
test('both bot files use it for their extras', () => {
  for (const f of ['experiment.js', 'versions.js']) assert.match(fs.readFileSync(path.join(__dirname, f), 'utf8'), /quota\.spreadWhy\(spread, sd\)/, f);
});
