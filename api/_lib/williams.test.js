const test = require('node:test'), assert = require('node:assert/strict');
const I = require('./instruments');
I.register('US100Cash', { cls: 'index', contract: 1, digits: 2, step: 0.1, min: 0.1, spread: 2.9, quote: 'USD', ccy: 'USD' });
const W = require('./williams');
const M5 = 300000, OPEN = (d) => Date.parse(`${d}T14:30:00Z`);   // 9:30 in New York, winter
const DAYS = ['01', '02', '03', '04', '07', '08', '09', '10', '11', '14', '15', '16', '17', '18', '21', '22', '23'].map((d) => `2026-12-${d}`);
// 78 flat candles at `p`, with [index, o, h, l, c] changed
const day = (d, p, ch = []) => Array.from({ length: 78 }, (_, z) => { const x = ch.find((c) => c[0] === z); return [OPEN(d) + z * M5, ...(x ? x.slice(1) : [p, p + 1, p - 1, p])]; });
// rising history: each day 100 points tall and closing near its high, so Williams %R is above -50; yesterday: 10000 to 10100
const hist = (last = 10100) => DAYS.slice(0, -1).flatMap((d, i, a) => { const b = last - 100 - (a.length - 1 - i) * 10; return day(d, b + 80, [[3, b + 50, b + 60, b, b + 50], [70, b + 80, b + 100, b + 70, b + 90]]); });
const D = DAYS[DAYS.length - 1], T0 = OPEN(D), run = (b, bars, now, a = { balance: 2000, positions: [] }, st = {}) => ({ a, r: W.step(b, a, { bars: bars.filter((q) => q[0] + M5 <= now), nowMs: now, since: T0, spread: 3, ...st }) });

test('breakout: buys half of yesterday’s range above the open, pays spread and slippage, target the same distance', () => {
  const bars = [...hist(), ...day(D, 10080, [[5, 10100, 10131, 10099, 10130], [9, 10130, 10181, 10129, 10180]]).map((q, z) => (z > 5 && z !== 9 ? [q[0], 10130, 10131, 10129, 10130] : q))];
  const { a, r } = run('wlb', bars, T0 + 7 * M5);
  assert.equal(r.opens.length, 1); assert.equal(r.closes.length, 0);
  const p = a.positions[0];
  assert.ok(p === r.opens[0]);   // versions.run saves an open trade only when it is the same object
  assert.deepEqual([p.direction, p.entry, p.sl, p.tp, p.volume], ['BUY', 10133.5, 10080, 10180, 0.4]);
  const n = run('wlb', bars, T0 + 12 * M5, JSON.parse(JSON.stringify(a)), { seen: r.seen });
  assert.equal(n.r.opens.length, 0); assert.equal(n.r.closes[0].rec.reason, 'target');
  assert.equal(n.r.closes[0].profit, 18.6);   // (10180 - 10133.5) x 0.4
  assert.equal(n.a.positions.length, 0);
});
test('breakout: a break against Williams %R ends the day without a trade, even if the other side breaks later', () => {
  const bars = [...hist(), ...day(D, 10080, [[2, 10080, 10081, 10025, 10030], [9, 10080, 10160, 10079, 10150]])];
  const { r } = run('wlb', bars, T0 + 20 * M5);
  assert.equal(r.opens.length, 0); assert.match(r.logs[0].why, /points the other way/); assert.equal(r.seen, D);
});
test('breakout: the levels are noted once a day while it waits', () => {
  const bars = [...hist(), ...day(D, 10080)], x = run('wlb', bars, T0 + 5 * M5);
  assert.equal(x.r.logs[0].act, 'waiting'); assert.match(x.r.logs[0].why, /above 10130 or .* below 10030/);
  assert.equal(run('wlb', bars, T0 + 8 * M5, undefined, { noted: x.r.noted }).r.logs.length, 0);
});
test('midpoint: enters after the second 15-minute test and closes at New York’s close', () => {
  const bars = [...hist(), ...day(D, 10060, [[1, 10060, 10061, 10049, 10060], [7, 10060, 10061, 10048, 10060]])];
  const { a, r } = run('wlm', bars, T0 + 11 * M5);
  assert.equal(a.positions.length, 1); assert.equal(r.opens[0].x.at0, T0 + 9 * M5); assert.equal(r.opens[0].tp, null);
});
test('a stalled price feed keeps the trade open until its candles arrive', () => {
  const bars = [...hist(), ...day(D, 10080, [[5, 10100, 10131, 10099, 10130]]).map((q, z) => (z > 5 ? [q[0], 10130, 10131, 10129, 10130] : q))];
  const { a, r } = run('wlb', bars.slice(0, -40), T0 + 7 * M5);
  const s = W.step('wlb', a, { bars: bars.slice(0, -40), nowMs: T0 + 8 * 3600000, seen: r.seen, since: T0 });
  assert.equal(s.closes.length, 0);
  const e = W.step('wlb', a, { bars, nowMs: T0 + 8 * 3600000, seen: r.seen, since: T0 });
  assert.match(e.closes[0].rec.reason, /New York/);
});
test('9:30 in New York is found in summer and winter time', () => {
  assert.equal(W.ny(Date.parse('2026-07-01T13:30:00Z')).min, 570); assert.equal(W.ny(Date.parse('2026-12-28T14:30:00Z')).min, 570);
});
