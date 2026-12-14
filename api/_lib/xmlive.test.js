// node --test api/_lib/xmlive.test.js — XM's live prices finish the hourly bar that just closed (14 Dec)
const test = require('node:test');
const assert = require('node:assert/strict');
const xm = require('./xmlive');
const H = 3600000, M = 60000;

// Yahoo hourly bars (gold futures) from 10:00 to 15:00 UTC; the 14:00 bar is incomplete (Yahoo 10 minutes late)
const T0 = Date.UTC(2026, 11, 14, 10);
function yahoo() { return [0, 1, 2, 3, 4].map((i) => [T0 + i * H, 3700 + i, 3705 + i, 3695 + i, 3701 + i]); }
// XM samples every 2 minutes, $26 below Yahoo; the last hour falls to 3650 on XM (= 3676 on Yahoo's scale)
function samples(upTo) {
  const s = [];
  for (let t = T0; t <= upTo; t += 2 * M) {
    const i = Math.floor((t - T0) / H), y = 3701 + Math.min(i - 1, 3);
    s.push([t, t >= T0 + 4 * H ? 3650 + (t - T0 - 4 * H) / (60 * M) : y - 26]);
  }
  return s;
}

test('xmlive: gap from finished bars; the bar that just closed is finished with XM prices and may be judged at once', () => {
  const now = T0 + 5 * H + 2 * M;                               // 15:02, two minutes after the 14:00 bar closed
  const px = { GOLD: { hourly: yahoo(), price: 3705, off: 0 } };
  const done = xm.apply(px, { GOLD: samples(now) }, now);
  assert.ok(done.GOLD, JSON.stringify(done));
  assert.ok(Math.abs(done.GOLD.gap - -26) < 1.01, 'XM sits about $26 below Yahoo');
  const b = px.GOLD.hourly[px.GOLD.hourly.length - 1];
  assert.equal(b[0], T0 + 4 * H);
  assert.ok(Math.abs(b[4] - (3651 + 26)) < 1.01, 'the close is XM\'s at the close, on Yahoo\'s scale: ' + b[4]);
  assert.ok(b[3] <= 3676 + 0.01, 'the low reaches XM\'s low');
  assert.equal(px.GOLD.xmReady, T0 + 5 * H);
  assert.ok(xm.ready({ t: T0 + 5 * H }, px.GOLD, now, 15 * M), 'judged 2 minutes after the close');
  assert.ok(Math.abs(px.GOLD.price - (samples(now).pop()[1] + 26)) < 1.01, 'the live price is XM\'s now');
});

test('xmlive: without enough XM prices nothing changes and the 15-minute wait stays', () => {
  const now = T0 + 5 * H + 2 * M;
  const px = { GOLD: { hourly: yahoo(), price: 3705, off: 0 } }, before = JSON.stringify(px);
  assert.deepEqual(xm.apply(px, { GOLD: samples(now).slice(-2) }, now), {});
  assert.equal(JSON.stringify(px), before);
  assert.ok(!xm.ready({ t: T0 + 5 * H }, px.GOLD, now, 15 * M));
  assert.ok(xm.ready({ t: T0 + 5 * H }, px.GOLD, T0 + 5 * H + 15 * M, 15 * M));
});

test('xmlive: no XM price at the close yet (the alert was quiet): wait as before', () => {
  const now = T0 + 5 * H + 6 * M;
  const s = samples(T0 + 5 * H - 6 * M);                        // last sample 6 minutes before the close
  const px = { GOLD: { hourly: yahoo(), price: 3705, off: 0 } };
  xm.apply(px, { GOLD: s }, now);
  assert.equal(px.GOLD.xmReady, undefined);
});
