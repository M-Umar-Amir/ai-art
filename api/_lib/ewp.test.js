// Chart reader EWP Udemy (16 Dec): the course's exit on a made-up trade, and the waiting order (conservative entry)
const test = require('node:test');
const assert = require('node:assert');
const ewp = require('./ewp');

const M15 = 900000, HOUR = 3600000, T0 = Date.parse('2026-12-14T09:00:00Z');
// flat hourly history, then 15-minute bars from T0 with the given [h, l, c]
function data(steps, base = 100) {
  const hourly = [], q15 = [];
  for (let i = 400; i > 0; i--) hourly.push([T0 - i * HOUR, base, base + 0.5, base - 0.5, base]);
  steps.forEach(([h, l, c], i) => q15.push([T0 + i * M15, c, h, l, c]));
  return { hourly, q15, off: 0, price: q15.length ? q15[q15.length - 1][4] : base };
}
const pos = (over = {}) => ({ id: 't', symbol: 'GOLD', market: 'Gold', direction: 'BUY', volume: 0.04, vol0: 0.04, entry: 100, sl: 98, spread: 0, risk0: 20,
  opened_at: new Date(T0).toISOString(), tf: 'H1', x: { mk: 'GOLD', tf: 60, sl0: 98, atr: 1, tgt: 104, tookAt: null, deadline: T0 + 48 * HOUR }, ...over });

test('walk: stop first, the half at the Elliott target once, break-even only after it', () => {
  const d = data([[101, 99.5, 100.5], [104.2, 100.4, 104], [104.1, 99.9, 100]]);
  const p = pos(), w = ewp.walk(p, d, T0 + 3 * M15);
  assert.equal(w.events.length, 1);
  assert.equal(w.events[0].price, 104);
  assert.equal(w.exit.reason, 'break-even');   // after the take (and +1R) the stop is at the entry; bar 3 reaches it
  // booked half: the replay of the same trade later does not book it again, nor move the stop before it was taken
  const p2 = pos({ x: { ...pos().x, tookAt: T0 + 2 * M15 } }), d2 = data([[101, 98.9, 100.5]]);
  assert.equal(ewp.walk(p2, d2, T0 + M15).exit, null);   // before the take the stop is still 98 (the 16 Dec bug moved it to 100 at once)
});

test('walk: the time limit closes at the last close', () => {
  const p = pos({ x: { ...pos().x, deadline: T0 + 2 * M15 } });
  const w = ewp.walk(p, data([[100.5, 99.5, 100.2], [100.6, 99.6, 100.3], [100.7, 99.7, 100.4]]), T0 + 3 * M15);
  assert.equal(w.exit.reason, 'time-limit');
  assert.equal(w.exit.price, 100.3);
});
