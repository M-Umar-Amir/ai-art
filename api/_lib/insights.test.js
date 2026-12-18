// node --test api/_lib/insights.test.js — the Insights tab (15 Dec 2026): rows, spread paid, kinds, Update lock.
const test = require('node:test');
const assert = require('node:assert/strict');

const mem = new Map();
const redis = {
  get: async (k) => mem.get(k) ?? null,
  set: async (k, v, o = {}) => { if (o.nx && mem.has(k)) return null; mem.set(k, JSON.parse(JSON.stringify(v))); return 'OK'; },
  del: async (k) => (mem.delete(k) ? 1 : 0),
  lrange: async (k) => mem.get(k) || [],
  hgetall: async (k) => mem.get(k) || null,
};
const store = require('./store');
require.cache[require.resolve('./store')].exports = { ...store, db: () => redis };
const ins = require('./insights');
const signals = require('./signals');

const sell = { id: 'a1', symbol: 'Microsoft', market: 'Microsoft', direction: 'SELL', volume: 2, entry: 438, sl: 433, risk_amount: 10, opened_at: '2026-12-14T15:45:00Z',
  closed_at: '2026-12-15T15:30:00Z', tf: 'H1', spread: 3.5, extra: true, own: { trail: { sl0: 443 } }, pnl: 3.39, r: 0.29, reason: 'trailing-stop', balance_after: 4860.32 };

test('spread paid: the stop\'s dollar value per price unit x spread; share of the first stop', () => {
  assert.equal(ins.spreadPaid(sell), 7);            // 10 / (5 x 2) x 2 x 3.5
  assert.equal(ins.spreadShare(sell), 0.7);
  // a part close (versions): risk0 and vol0 are the whole trade's, volume is the part's
  assert.equal(ins.spreadPaid({ entry: 100, x: { sl0: 98 }, risk0: 20, vol0: 10, volume: 5, spread: 0.1 }), 0.5);
  assert.equal(ins.spreadPaid({ entry: 100, sl: 100, risk_amount: 5, volume: 1, spread: 1 }), null);
});

test('row: kind (own / extra / by you), exit without the note, sides', () => {
  const r = ins.row(sell);
  assert.deepEqual(r.slice(2, 10), ['Microsoft', -1, 3.39, 0.29, 7, 'trailing-stop', 'H1', 'x']);
  assert.equal(ins.row({ ...sell, extra: false, reason: 'closed by you (opened before 14 Dec, 2pm)' })[9], 'h');
  assert.equal(ins.row({ ...sell, extra: false, reason: 'closed by you (opened before 14 Dec, 2pm)' })[7], 'closed by you');
  assert.equal(ins.row({ ...sell, extra: false })[9], 'o');
});

test('shape: every bot of the Signals tab, oldest trade first, open profit from the marks', () => {
  const bots = signals.BOTS.map((x) => ({ ...x, closed: x.b === 'ta41' ? [JSON.stringify({ ...sell, closed_at: '2026-12-15T16:00:00Z' }), sell] : [], pos: x.b === 'ta41' ? { p1: { ...sell, id: 'p1' } } : null, bal: x.b === 'ta41' ? 4860.32 : null }));
  const s = ins.shape({ bots, nowMs: Date.parse('2026-12-15T16:30:00Z'), marks: { p1: 430 }, float: (p, m) => (p.entry - m) * p.volume });
  assert.equal(s.bots.length, signals.BOTS.length);
  assert.ok(!s.bots.some((b) => /^xv:tp/.test(b.b)));
  const a = s.bots.find((b) => b.b === 'ta41');
  assert.equal(a.t.length, 2); assert.ok(a.t[0][1] < a.t[1][1]);
  assert.equal(a.open[0].pnl, 16); assert.equal(a.balance, 4860.32); assert.equal(a.start, 2000);
  assert.equal(s.bots.find((b) => b.b === 'usd').balance, 2000);   // no balance yet: its start
});

test('update: stores one snapshot; a second tap while building gets the stored one back', async () => {
  mem.clear();
  const s = await ins.update({ nowMs: Date.parse('2026-12-15T16:30:00Z') });
  assert.equal(s.at, '2026-12-15T16:30:00.000Z');
  assert.equal((await ins.get()).at, s.at);
  await redis.set('ins:lock', '1');
  const busy = await ins.update();
  assert.equal(busy.busy, true); assert.equal(busy.at, s.at);
});
