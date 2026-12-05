// node --test api/_lib/trade.test.js
// Same cases as trading/tests in D:/ai-art/trading-automation, so the cloud
// port and the Python engine stay in step.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sizePosition, evaluate, floorToStep, ceilToStep, RULES } = require('./risk');
const I = require('./instruments');
const { setup } = require('./strategy');

const EURUSD = { name: 'EURUSD', digits: 5, tick_size: 0.00001, tick_value_loss: 1, contract_size: 100000,
  volume_min: 0.01, volume_max: 50, volume_step: 0.01, commission_per_lot: 0, slippage_ticks: 0 };
const GOLD = { ...EURUSD, name: 'GOLD', digits: 2, tick_size: 0.01, contract_size: 100 };
const size = (entry, stopLoss, spec = EURUSD, equity = 1000) => sizePosition({ equity, entry, stopLoss, spec });
const NOW = new Date('2026-12-03T10:00:00Z');
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('step rounding survives float error', () => {
  assert.equal(floorToStep(0.7, 0.1), 0.7);
  assert.equal(floorToStep(0.029999, 0.01), 0.02);
  assert.equal(ceilToStep(0.3, 0.1), 0.3);
  assert.equal(ceilToStep(0.0101, 0.01), 0.02);
});

test('sizing matches the Python engine', () => {
  let s = size(1.1, 1.095);
  assert.equal(s.volume, 0.02); close(s.riskPct, 1.0);
  assert.equal(size(1.1, 1.105).volume, 0.02);
  s = size(2650, 2635, GOLD);
  assert.equal(s.volume, 0.01); close(s.riskPct, 1.5);
  s = size(2650, 2625, GOLD);
  assert.equal(s.ok, false); assert.match(s.reason, /above 2%/);
  s = size(1.1, 1.0999, { ...EURUSD, volume_max: 0.05 });
  assert.equal(s.ok, false); assert.match(s.reason, /below 1%/);
  s = size(1.1, 1.095, { ...EURUSD, commission_per_lot: 7 });
  assert.equal(s.volume, 0.02); close(s.riskAmount, 10.14);
  for (let ticks = 5; ticks < 4000; ticks += 7) {
    const r = size(1.1, Number((1.1 - ticks * 0.00001).toFixed(5)));
    if (r.ok) assert.ok(r.riskPct >= 1 - 1e-9 && r.riskPct <= 2 + 1e-9, String(ticks));
  }
});

function ctx({ signal = {}, ...over } = {}) {
  return {
    spec: EURUSD, mappingConfident: true, quote: { bid: 1.09998, ask: 1.1, time: new Date(NOW - 2000) },
    equity: 1000, freeMargin: 1000, marginPerLot: 1100, openRisk: 0, dailyLoss: 0,
    isDuplicate: false, connected: true, now: NOW, killSwitch: false, ...over,
    signal: { symbol: 'EUR/USD', direction: 'BUY', entry: 1.1, sl: 1.095, tp: 1.11,
      issuedAt: new Date(NOW - 120000), expiresAt: null, parseConfident: true, ...signal },
  };
}

test('decision table', () => {
  assert.equal(evaluate(ctx()).action, 'NEEDS_APPROVAL');
  assert.equal(evaluate(ctx(), { approved: true }).action, 'EXECUTE');
  const rejects = {
    noSl: ctx({ signal: { sl: null } }), duplicate: ctx({ isDuplicate: true }),
    old: ctx({ signal: { issuedAt: new Date(NOW - 3 * 3600e3) } }), unknown: ctx({ spec: null }),
    wrongSide: ctx({ signal: { sl: 1.105 } }), throughSl: ctx({ quote: { bid: 1.094, ask: 1.09402, time: NOW } }),
    tooWide: ctx({ signal: { sl: 1.07, tp: 1.15 } }), margin: ctx({ freeMargin: 5 }), openRisk: ctx({ openRisk: 195 }),   // 19.5% open + 1% > the 20% limit
  };
  for (const [name, c] of Object.entries(rejects)) assert.equal(evaluate(c, { approved: true }).action, 'REJECT', name);
  assert.equal(evaluate(ctx({ killSwitch: true }), { approved: true }).action, 'SUSPEND');
  assert.equal(evaluate(ctx({ connected: false }), { approved: true }).action, 'SUSPEND');
  // no daily loss limit (paper testing); the check still works when a limit is set
  assert.equal(evaluate(ctx({ dailyLoss: 40 }), { approved: true }).action, 'EXECUTE');
  assert.equal(evaluate(ctx({ dailyLoss: 40 }), { approved: true, rules: { ...RULES, maxDailyLossPct: 4 } }).action, 'SUSPEND');
  assert.equal(evaluate(ctx({ quote: { bid: 1.09998, ask: 1.1, time: new Date(NOW - 3600e3) } })).action, 'SUSPEND');
  // margin 1100/lot x 0.02 x 1.2 = 26.4 < 1000 free: fine; risk sized on the farther entry
  const d = evaluate(ctx({ quote: { bid: 1.10098, ask: 1.101, time: NOW } }), { approved: true });
  assert.equal(d.entryUsed, 1.101); assert.equal(d.sizing.slTicks, 600);
});

test('paper instruments: pnl and tick value convert to USD', () => {
  close(I.pnl('EURUSD', 'BUY', 0.02, 1.1, 1.095), -10);
  close(I.pnl('GOLD', 'SELL', 0.01, 2650, 2635), 15);
  close(I.pnl('USDJPY', 'BUY', 1, 150, 151), 100000 / 151);       // JPY profit converted at the exit price
  close(I.tickValue('EURUSD', 1.1), 1);
  close(I.tickValue('USDJPY', 150), 100 / 150);
  close(I.marginPerLot('EURUSD', 1.1), 1100);
  close(I.marginPerLot('USDJPY', 150), 1000);
  assert.deepEqual(I.resolve('xau/usd'), { symbol: 'GOLD', confident: true });
  assert.deepEqual(I.resolve('EUR/USD'), { symbol: 'EURUSD', confident: true });
  assert.equal(I.resolve('PEPE').symbol, null);
  const s = I.spec('GOLD', 2650);
  assert.equal(sizePosition({ equity: 1000, entry: 2650, stopLoss: 2640, spec: s }).volume, 0.01);
});

test('strategy: trend setups with a 2:1 target', () => {
  const now = Date.parse('2026-12-03T10:00:00Z');
  const up = Array.from({ length: 80 }, (_, i) => {
    const c = 1.08 + i * 0.0004 + (i % 3) * 0.0001;
    return { t: now - (80 - i) * 3600e3, o: c - 0.0002, h: c + 0.0006, l: c - 0.0006, c };
  });
  const s = setup('EURUSD', up, 5, now);
  assert.equal(s.direction, 'BUY');
  assert.ok(s.sl < s.entry && s.tp > s.entry);
  close(Number(((s.tp - s.entry) / (s.entry - s.sl)).toFixed(1)), 2);
  const down = up.map((c) => ({ ...c, o: 2.2 - c.o, h: 2.2 - c.l, l: 2.2 - c.h, c: 2.2 - c.c }));
  assert.equal(setup('EURUSD', down, 5, now).direction, 'SELL');
  assert.equal(setup('EURUSD', up, 5, now + 5 * 3600e3), null);   // stale data = market closed
  assert.equal(setup('EURUSD', up.slice(0, 30), 5, now), null);    // not enough history
  assert.equal(RULES.autoTrading, false);
});
