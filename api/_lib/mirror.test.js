// node --test api/_lib/mirror.test.js — every paper close reaches the MT5 EA (in-memory store).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const mem = new Map();
const items = {
  'tp-placed': { id: 'tp-placed', mt5: { status: 'placed', ticket: 1 } },
  'tp-queued': { id: 'tp-queued', mt5: { status: 'queued' } },
  'tp-failed': { id: 'tp-failed', mt5: { status: 'failed' } },
  'tp-paper': { id: 'tp-paper' },
};
const real = require('./store');
const f = require.resolve('./store');
require.cache[f].exports = { ...real,
  db: () => ({ get: async (k) => mem.get(k) ?? null, set: async (k, v) => { mem.set(k, v); return 'OK'; } }),
  getItem: async (id) => items[id] || null };
const E = require('./engine');

test('every paper close reaches MT5: queued orders are withdrawn, MT5 trades get a CLOSE', async () => {
  const K = real.K;
  mem.set(K.inbox, { orders: [{ id: 'tp-queued', at: Date.now() }, { id: 'tp-other', at: Date.now() }], closes: [] });
  await E.mirrorCloses([{ id: 'tp-placed' }, { id: 'tp-queued' }, { id: 'tp-failed' }, { id: 'tp-paper' }]);
  const box = mem.get(K.inbox);
  assert.deepEqual(box.orders.map((o) => o.id), ['tp-other']);          // the closed one is withdrawn
  assert.deepEqual(box.closes.sort(), ['tp-placed', 'tp-queued']);       // only trades that went to MT5
  await E.mirrorCloses([{ id: 'tp-placed' }]);
  assert.deepEqual(mem.get(K.inbox).closes.sort(), ['tp-placed', 'tp-queued']);  // no duplicates
});
