// Chart reader EWP (17 Dec: Sir Mudassir's course only): the wave-3 setup and its rules, the base-channel trigger, the exits
const test = require('node:test');
const assert = require('node:assert');
const ewp = require('./ewp');
const core = require('./ewpcore');

const M15 = 900000, HOUR = 3600000, T0 = Date.parse('2026-12-14T09:00:00Z');
// hourly candles walking through the given closes (each candle spans prev close -> close, +-0.05)
function candles(path, t0 = T0 - path.length * HOUR) {
  const out = []; let prev = path[0];
  path.forEach((c, i) => { out.push([t0 + i * HOUR, prev, Math.max(prev, c) + 0.05, Math.min(prev, c) - 0.05, c]); prev = c; });
  return out;
}
const ramp = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * (i + 1) / n);

test('setup: waves 1 and 2 in place -> a wave-3 buy, stop beyond wave 2, trigger past wave 1 and the base channel', () => {
  // drift, a sharp wave 1 (100 -> 110), a slower wave 2 (110 -> 104), then the start of wave 3 (104 -> 106.5)
  const path = [...ramp(101, 100, 80), ...ramp(100, 110, 10), ...ramp(110, 104, 16), ...ramp(104, 106.5, 6)];
  const w = candles(path).slice(-120);
  const s = core.setup(w, HOUR, null, { ...core.DEF, rsi: false, hi: false });
  assert.equal(s.take, true, s.why);
  assert.equal(s.kind, 'w3');
  assert.equal(s.side, 'BUY');
  assert.ok(s.stop < 104 && s.stop > 103, `stop ${s.stop}`);
  assert.ok(Math.abs(s.w1 - 110.05) < 0.01);
  assert.ok(core.triggerAt(s, w[w.length - 1][0], core.DEF) > 110, 'never below the end of wave 1');
});

test('setup: rule 1 (wave 2 past the start of wave 1) and "do not chase" (wave 1 already broken) give no trade', () => {
  const deep = [...ramp(101, 100, 80), ...ramp(100, 110, 10), ...ramp(110, 98, 16), ...ramp(98, 101, 6)];
  assert.equal(core.setup(candles(deep).slice(-120), HOUR, null, { ...core.DEF, rsi: false, hi: false }).take, false);
  const late = [...ramp(101, 100, 80), ...ramp(100, 110, 10), ...ramp(110, 104, 16), ...ramp(104, 111, 8)];
  assert.equal(core.setup(candles(late).slice(-120), HOUR, null, { ...core.DEF, rsi: false, hi: false }).take, false);
});

// a trade on the hourly chart, walked on 15-minute bars
function data(steps, base = 100) {
  const hourly = [], q15 = [];
  for (let i = 400; i > 0; i--) hourly.push([T0 - i * HOUR, base, base + 0.5, base - 0.5, base]);
  steps.forEach(([h, l, c], i) => q15.push([T0 + i * M15, c, h, l, c]));
  return { hourly, q15, off: 0, price: q15.length ? q15[q15.length - 1][4] : base };
}
const pos = (over = {}) => ({ id: 't', symbol: 'GOLD', market: 'Gold', direction: 'BUY', volume: 0.04, vol0: 0.04, entry: 100, sl: 98, spread: 0, risk0: 20,
  opened_at: new Date(T0).toISOString(), tf: 'H1', x: { mk: 'GOLD', tf: 60, kind: 'w3', sl0: 98, atr: 1, w1: 99.5, deadline: T0 + 200 * HOUR }, ...over });

test('walk: the stop first; a stop that never moved is a stop-loss', () => {
  const w = ewp.walk(pos(), data([[100.5, 99.5, 100.2], [100.3, 97.9, 98.2]]), T0 + 2 * M15);
  assert.equal(w.exit.reason, 'stop-loss');
  assert.equal(w.exit.price, 98);
});

test('walk: the time limit closes at the last close', () => {
  const p = pos({ x: { ...pos().x, deadline: T0 + 2 * M15 } });
  const w = ewp.walk(p, data([[100.5, 99.5, 100.2], [100.6, 99.6, 100.3], [100.7, 99.7, 100.4]]), T0 + 3 * M15);
  assert.equal(w.exit.reason, 'time-limit');
  assert.equal(w.exit.price, 100.3);
});

test('onClose: once wave 3 is over (a finished top after the entry) the stop goes to wave 1\'s end', () => {
  const path = [...ramp(100, 100, 60), ...ramp(100, 108, 8), ...ramp(108, 104, 4)];
  const cs = candles(path), at = cs[60][0];
  const tr = { side: 'BUY', kind: 'w3', entry: 100, stop: 97, at, w1: 99.5, atr: 1, over: false };
  const r = core.onClose(tr, cs, HOUR, core.DEF);
  assert.equal(r.exit, null);
  assert.ok(Math.abs(r.stop - 99.4) < 1e-9, `stop ${r.stop}`);
});
