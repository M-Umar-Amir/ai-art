const test = require('node:test'), assert = require('node:assert');
const hs = require('./hispread');
test('high spread: entries blocked over 25% of a candle', () => {
  assert.equal(hs.entryWhy(0.2, 1), null);
  assert.match(hs.entryWhy(0.3, 1), /30% of a normal candle/);
});
test('high spread: open trade protected only when clearly in profit, only tightens', () => {
  const p = { direction: 'BUY', entry: 100, sl: 95, x: { atr: 1 } };
  assert.equal(hs.guard(p, 100.4, 0.3), null);            // under 2 spreads in profit
  assert.equal(hs.guard(p, 101, 0.3), 100.3);             // break-even + spread (trail 100 is lower)
  assert.equal(hs.guard(p, 103, 0.3), 102);               // trail 1 candle behind
  assert.equal(hs.guard({ ...p, sl: 102.5 }, 103, 0.3), null);   // never loosens
  assert.equal(hs.guard(p, 103, 0.1), null);              // normal spread: untouched
  const s = { direction: 'SELL', entry: 100, sl: 105, own: { trail: { atr: 1 } } };
  assert.equal(hs.guard(s, 97, 0.3), 98);
});
test('high spread: the protected stop is a floor from the time it was set', () => {
  const hs = { at: '2026-12-17T10:00:00Z', sl: 100.3 };
  assert.equal(hs && require('./hispread').floor(hs, Date.parse('2026-12-17T09:00:00Z'), 95, 1), 95);
  assert.equal(require('./hispread').floor(hs, Date.parse('2026-12-17T10:05:00Z'), 95, 1), 100.3);
  assert.equal(require('./hispread').floor(hs, Date.parse('2026-12-17T10:05:00Z'), 101, 1), 101);
  assert.equal(require('./hispread').floor({ at: hs.at, sl: 98 }, Date.parse('2026-12-17T10:05:00Z'), 105, -1), 98);
});
test('10 pm break-even floor keeps the tighter level', () => {
  const hs = require('./hispread');
  assert.deepEqual(hs.addFloor(null, 100, 1, 'T', { eve: true }), { eve: true, at: 'T', sl: 100 });
  assert.equal(hs.addFloor({ sl: 101, at: 'A' }, 100, 1, 'T').sl, 101);
  assert.equal(hs.addFloor({ sl: 99, at: 'A' }, 100, -1, 'T').sl, 99);
  const ev = require('./evening');
  assert.equal(ev.softPlan(25, 20), 'close'); assert.equal(ev.softPlan(5, 20), 'be');
  assert.equal(ev.beLevel({ direction: 'SELL', entry: 100, spread: 0.5 }), 99.5);
});
