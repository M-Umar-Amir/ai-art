// Kill switch per market (epical.art/trade, Trades tab, added 7 Dec 2026). The user picks a market
// and presses "Consider buying" or "Consider selling". While that view is on:
//   - signals the OTHER way on that market are not traded, by autopilot or by hand (engine.assess,
//     engine.approve, engine.reopenPlan); signals the same way go through the rulebook as usual;
//   - when it is set, cards waiting for an OK the other way are withdrawn, and open trades the other
//     way are closed if the user ticks that box (engine.applyView);
//   - every signal on that market records the view (agrees / against), and the model learns from it
//     (input "your_view": +1 agrees, -1 against, 0 no view; api/_lib/learn.js).
// Each view keeps its own record: the price when it was set and when it ended, so the user's calls
// can be judged and later used as examples for the desk's own signals.
const { db } = require('./store');

const VK = { active: 'trade:views', log: 'trade:views:log' };
const DURATIONS = [4, 24, 168, 0];          // hours; 0 = until cleared
const KEEP_LOG = 500;
const H = 3600000;
const norm = (s) => String(s || '').trim().toUpperCase();
const validSymbol = (s) => /^[A-Za-z0-9._#-]{2,30}$/.test(String(s || ''));
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const sideWord = (side) => (side === 'BUY' ? 'consider buying' : 'consider selling');

// How far the price went the view's way, in % (a sell view gains when the price falls).
function moveOf(view, price) {
  if (!(view && view.price > 0 && price > 0)) return null;
  const m = (price / view.price - 1) * 100 * (view.side === 'BUY' ? 1 : -1);
  return Number(m.toFixed(3));
}

function endRecord(view, { price = null, reason = 'cleared', at = Date.now() } = {}) {
  const ended = new Date(Math.min(at, view.until ? Date.parse(view.until) : at)).toISOString();
  return { ...view, ended_at: ended, end_price: price, end_reason: reason, move: moveOf(view, price) };
}

// Active views, newest first. Views past their time are moved to the log here (no price: the move is
// filled in from the stored price when there is one, otherwise left empty).
async function list({ now = Date.now(), priceOf = null } = {}) {
  const h = (await db().hgetall(VK.active)) || {};
  const all = Object.values(h).map(parse).filter(Boolean);
  const live = [], gone = [];
  for (const v of all) (v.until && Date.parse(v.until) <= now ? gone : live).push(v);
  if (gone.length) {
    const recs = [];
    for (const v of gone) {
      let price = null;
      if (priceOf) { try { price = await priceOf(v.symbol); } catch (e) { price = null; } }
      recs.push(endRecord(v, { price, reason: 'time up', at: now }));
    }
    await db().hdel(VK.active, ...gone.map((v) => norm(v.symbol)));
    await db().lpush(VK.log, ...recs);
    await db().ltrim(VK.log, 0, KEEP_LOG - 1);
  }
  return live.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

async function history(n = 30) { return ((await db().lrange(VK.log, 0, n - 1)) || []).map(parse); }

// Set (or replace) the view on one market. A view replaced by the other side is logged as ended.
async function set({ symbol, side, hours = 24, price = null, now = Date.now() }) {
  if (!validSymbol(symbol)) throw new Error('pick a market first');
  if (!['BUY', 'SELL'].includes(side)) throw new Error('side must be BUY or SELL');
  const hrs = DURATIONS.includes(Number(hours)) ? Number(hours) : 24;
  const key = norm(symbol);
  const prev = parse(await db().hget(VK.active, key));
  if (prev) {
    await db().lpush(VK.log, endRecord(prev, { price, reason: prev.side === side ? 'renewed' : 'switched', at: now }));
    await db().ltrim(VK.log, 0, KEEP_LOG - 1);
  }
  const view = { id: `v${now.toString(36)}`, symbol: String(symbol), side, at: new Date(now).toISOString(),
    until: hrs ? new Date(now + hrs * H).toISOString() : null, hours: hrs, price: price > 0 ? price : null };
  await db().hset(VK.active, { [key]: view });
  return view;
}

async function clear(symbol, { price = null, now = Date.now() } = {}) {
  const key = norm(symbol);
  const prev = parse(await db().hget(VK.active, key));
  if (!prev) return null;
  const rec = endRecord(prev, { price, reason: 'cleared', at: now });
  await db().hdel(VK.active, key);
  await db().lpush(VK.log, rec);
  await db().ltrim(VK.log, 0, KEEP_LOG - 1);
  return rec;
}

// The view that covers a signal card (by the desk's symbol, the signal's or Tradepedia's name).
function match(views, item, symbol = null) {
  if (!views || !views.length || !item) return null;
  const names = new Set([symbol, item.broker_symbol, item.signal && item.signal.symbol, item.tp_raw && item.tp_raw.symbol].filter(Boolean).map(norm));
  return views.find((v) => names.has(norm(v.symbol))) || null;
}
const against = (view, direction) => !!(view && direction && view.side !== direction);

// Every view there has been, as periods per market, for the model: which view (if any) was on when a
// signal activated. sign: +1 the view agreed with the signal, -1 it was against it, 0 no view.
function timeline(active, log) {
  const t = {};
  for (const v of [...(log || []), ...(active || [])]) {
    const from = Date.parse(v.at), to = v.ended_at ? Date.parse(v.ended_at) : v.until ? Date.parse(v.until) : Infinity;
    if (!Number.isFinite(from)) continue;
    (t[norm(v.symbol)] = t[norm(v.symbol)] || []).push([from, to, v.side]);
  }
  return t;
}
function signAt(tl, names, at, direction) {
  if (!tl || !at || !direction) return 0;
  for (const n of [].concat(names).filter(Boolean)) {
    const hit = (tl[norm(n)] || []).find(([a, b]) => at >= a && at < b);
    if (hit) return hit[2] === direction ? 1 : -1;
  }
  return 0;
}

module.exports = { VK, DURATIONS, list, history, set, clear, match, against, timeline, signAt, moveOf, sideWord, norm, validSymbol };
