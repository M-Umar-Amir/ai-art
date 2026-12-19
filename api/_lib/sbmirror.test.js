// node --test api/_lib/sbmirror.test.js — the Superbot mirror reply for SuperbotMirror.mq5
const test = require('node:test');
const assert = require('node:assert/strict');
const { lines } = require('./sbmirror');

test('positions and live pullback orders become plain lines', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const pos = { a: JSON.stringify({ id: 'sb-ta-GOLD-H1-1', direction: 'BUY', entry: 4300.5, sl: 4280, volume: 0.05, vol0: 0.1, risk0: 30, opened_at: '2026-12-19T10:00:00Z', sbPart: 'C', x: { mk: 'GOLD' } }),
    bad: '{not json', nomk: JSON.stringify({ id: 'x', x: {} }) };
  const pend = { 'sb-pb-OIL-1': { mk: 'OIL', side: 'SELL', limit: 60.1, stop: 61, risk: 0.25, t: now - 3600e3, c: 59.8, until: now + 3600e3 },
    'sb-pb-OLD-1': { mk: 'DAX', side: 'BUY', limit: 1, stop: 0.5, risk: 1, t: 0, c: 1, until: now - 1 } };
  const L = lines('2000', pos, pend, now);
  assert.equal(L[0], `OK|${now / 1000}|2000`);
  assert.equal(L[1], `POS|sb-ta-GOLD-H1-1|GOLD|BUY|4300.5|4280|0.5|1.5|${Date.parse('2026-12-19T10:00:00Z') / 1000}|C`);
  assert.equal(L[2], `PEND|sb-pb-OIL-1|OIL|SELL|60.1|61|0.25|${now / 1000 - 3600}|59.8|${now / 1000 + 3600}`);
  assert.equal(L.length, 3);
});
