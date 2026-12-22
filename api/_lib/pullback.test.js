const test = require('node:test'), assert = require('node:assert');
const pb = require('./pullback');
const H = 3600000, D = 86400000, T0 = Date.UTC(2026, 10, 1);
// 30 days of quiet hourly bars drifting up (daily trend up), range 1, then one candle at index n
function bars(last) {
  const k = []; let px = 100;
  for (let i = 0; i < 30 * 24; i++) { const t = T0 + i * H; px += 0.01; k.push([t, px, px + 0.5, px - 0.5, px + 0.01]); }
  if (last) k.push([T0 + 30 * 24 * H, ...last]);
  return k;
}
test('pullback: risk by candle size', () => {
  // 21 Dec audit: only 3x+ candles, 0.375% (22 Dec, 50:15:15:20; was 0.5%)
  assert.equal(pb.tierOf(3.2), 0.375); assert.equal(pb.tierOf(2.7), 0); assert.equal(pb.tierOf(1.7), 0); assert.equal(pb.MULT, 3);
});
test('pullback: a strong 3x candle with the trend becomes a limit order at its 50% retracement (61.8% until 21 Dec)', () => {
  const k = bars(null), c = k[k.length - 1][4];
  k.push([T0 + 30 * 24 * H, c, c + 3.1, c - 0.1, c + 3.0]);   // range 3.2 vs ATR 1 (plus the drift)
  const J = pb.judge(k, k.length - 1, {});
  assert.ok(J.setup, J.why);
  assert.equal(J.setup.side, 'BUY'); assert.equal(J.setup.risk, 0.375);
  const h = c + 3.1, l = c - 0.1;
  assert.ok(Math.abs(J.setup.limit - (h - 0.5 * (h - l))) < 1e-9);
  assert.ok(J.setup.stop < c);
});
test('pullback: weak body, trend against it, news and wide spread are rejected with a reason', () => {
  const k = bars(null), c = k[k.length - 1][4], t = T0 + 30 * 24 * H;
  const weak = [...k, [t, c, c + 3, c - 1.5, c + 0.3]];
  const small = [...k, [t, c, c + 2.1, c - 0.1, c + 2.0]];   // a strong 2.2x candle: no longer a setup (21 Dec), no message
  assert.equal(pb.judge(small, small.length - 1, {}).why, null);
  assert.match(pb.judge(weak, weak.length - 1, {}).why, /not a strong one/);
  const down = [...k, [t, c, c + 0.1, c - 3.1, c - 3.0]];
  assert.match(pb.judge(down, down.length - 1, {}).why, /daily trend points up/);
  const good = [...k, [t, c, c + 3.1, c - 0.1, c + 3.0]];
  assert.match(pb.judge(good, good.length - 1, { events: [{ t: t + 30 * 60000, cur: 'USD', title: 'CPI' }], curs: ['USD'] }).why, /big news/);
  assert.match(pb.judge(good, good.length - 1, { spread: 0.5 }).why, /spread/);
  assert.equal(pb.judge(k, k.length - 1, {}).why, null);   // a normal candle: no message
});
test('pullback: the order fills at the level (or a gap open), else expires after 12 hours', () => {
  const t = T0, o = { s: 1, t, limit: 100, stop: 98, until: t + 13 * H };
  const k = [[t, 99, 103, 99, 102.5], [t + H, 102, 102.5, 101, 101.5], [t + 2 * H, 101, 101.2, 99.8, 100.5]];
  assert.deepEqual(pb.fillOf(o, k, t + 3 * H), { fill: { t: t + 2 * H, price: 100, stopped: false } });
  const gap = [[t + H, 99.5, 100.2, 99, 99.8]];
  assert.equal(pb.fillOf(o, gap, t + 2 * H).fill.price, 99.5);
  const stopped = [[t + H, 100.5, 100.6, 97, 97.5]];
  assert.equal(pb.fillOf(o, stopped, t + 2 * H).fill.stopped, true);
  const none = Array.from({ length: 12 }, (_, j) => [t + (j + 1) * H, 102, 103, 101, 102]);
  assert.equal(pb.fillOf(o, none, t + 5 * H), null);
  assert.deepEqual(pb.fillOf(o, none, t + 13 * H), { expired: true });
});

test('pullback: XM fills (21 Dec audit) - a buy needs the ask (low + spread) at the limit, a stop touched in the fill bar counts', () => {
  const t = T0, o = { s: 1, t, limit: 100, stop: 98, until: t + 13 * H }, sp = 0.3;
  // the low touches 100 on the bid: the ask (100.3) never reached the limit -> no fill
  assert.equal(pb.fillOf(o, [[t + H, 101, 101.5, 100, 100.5]], t + 2 * H, sp), null);
  // low 99.6: ask 99.9 <= 100 -> fills at the limit (ask 100), bid-chart price 99.7
  const f = pb.fillOf(o, [[t + H, 101, 101.5, 99.6, 100.5]], t + 2 * H, sp).fill;
  assert.ok(Math.abs(f.price - 99.7) < 1e-9); assert.equal(f.stopped, false);
  // the fill bar dips to the stop but closes back above: stopped (it was kept open before 21 Dec)
  assert.equal(pb.fillOf(o, [[t + H, 101, 101.5, 97.9, 100.5]], t + 2 * H, sp).fill.stopped, true);
  // a sell fills on the bid; its stop triggers on the ask (high + spread)
  const s = { s: -1, t, limit: 100, stop: 102, until: t + 13 * H };
  const fs = pb.fillOf(s, [[t + H, 99, 101.8, 98.5, 99]], t + 2 * H, sp).fill;
  assert.equal(fs.price, 100); assert.equal(fs.stopped, true);
  assert.equal(pb.fillOf(s, [[t + H, 99, 101.6, 98.5, 99]], t + 2 * H, sp).fill.stopped, false);
});
