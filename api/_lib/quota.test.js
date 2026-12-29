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
test('24 Dec: A+ V2 extras are one per market and direction at the usual 0.25% risk', () => {
  const pos = [{ id: 'a', direction: 'BUY', x: { mk: 'NASDAQ' } }];
  assert.match(quota.heldWhy(pos, 'NASDAQ', 'BUY'), /already open/);
  assert.equal(quota.heldWhy(pos, 'NASDAQ', 'SELL'), null);
  assert.equal(quota.heldWhy(pos, 'ETH', 'BUY'), null);
  assert.equal(quota.EXTRA_RISK.riskPct, 0.25);
  const src = fs.readFileSync(path.join(__dirname, 'versions.js'), 'utf8');
  assert.match(src, /extraTrade\(c, b === 'sbn' \? RMIN : RX\)/);
  assert.match(src, /V\[b\]\.oneExtra && quota\.heldWhy\(accts\[b\]\.positions, c\.mk, c\.side\)/);
  assert.equal((src.match(/oneExtra: true/g) || []).length, 1, 'only A+ V2');
});
test('24 Dec: the near-miss account takes one trade per market (not H1 and H4 both)', () => {
  const pos = [{ id: 'sbn-ETH-H1-1-x', x: { mk: 'ETH' } }];
  assert.match(quota.heldWhy(pos, 'ETH'), /already open/);
  assert.equal(quota.heldWhy(pos, 'BTC'), null);
  assert.equal(quota.heldWhy([], 'ETH'), null);
  assert.match(fs.readFileSync(path.join(__dirname, 'versions.js'), 'utf8'), /V\[b\]\.extrasOnly && quota\.heldWhy\(accts\[b\]\.positions, c\.mk\)/);
});

test('29 Dec: Chart reader A+ V1 takes one extra trade per market and direction (its trades keep the market under own.mk)', () => {
  const pos = [{ id: 'ta41-NASDAQ-H1-1-x', direction: 'BUY', own: { mk: 'NASDAQ' } }, { id: 'old', direction: 'SELL' }].map((p) => ({ ...p, x: p.own }));
  assert.match(quota.heldWhy(pos, 'NASDAQ', 'BUY'), /already open/); assert.equal(quota.heldWhy(pos, 'NASDAQ', 'SELL'), null); assert.equal(quota.heldWhy(pos, 'GOLD', 'BUY'), null);
  assert.ok(fs.readFileSync(path.join(__dirname, 'experiment.js'), 'utf8').includes("if (b === 'ta41' && quota.heldWhy(accts[b].positions.map((p) => ({ ...p, x: p.own })), c.mk, c.side)) continue;"));
});
