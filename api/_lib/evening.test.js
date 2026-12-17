// Evening close (17 Dec): due once a day from 17:00 UTC (10 pm PKT); only the trades in profit
const test = require('node:test');
const assert = require('node:assert');
const evening = require('./evening');

test('due from 17:00 UTC (10 pm PKT), as that UTC day', () => {
  assert.equal(evening.dayDue(Date.parse('2026-12-17T16:59:00Z')), null);
  assert.equal(evening.dayDue(Date.parse('2026-12-17T17:00:00Z')), Math.floor(Date.parse('2026-12-17T00:00:00Z') / 86400000));
  assert.equal(evening.dayDue(Date.parse('2026-12-17T23:59:00Z')), evening.dayDue(Date.parse('2026-12-17T17:05:00Z')));
});
test('only trades in profit, never one without a price', () => {
  const ps = [{ id: 'a', f: 5 }, { id: 'b', f: -3 }, { id: 'c', f: 0 }, { id: 'd', f: null }];
  assert.deepEqual(evening.greens(ps, (p) => p.f).map((p) => p.id), ['a']);
});
