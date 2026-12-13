// The internal paper (dummy) account: persistent in Redis, starts at $1,000.
// Balance changes only when a position closes, using an atomic INCRBYFLOAT,
// and a position can only be closed once (HDEL decides who wins).
const { K, db } = require('./store');
const { INSTRUMENTS, pnl, marginPerLot, round } = require('./instruments');
const market = require('./market');
const registry = require('./registry');
const tradepedia = require('./tradepedia');

const START_BALANCE = 1000;

async function ensureAccount() {
  const created = await db().set(K.balance, START_BALANCE, { nx: true });
  if (created) await db().set(K.meta, { start_balance: START_BALANCE, currency: 'USD', created_at: new Date().toISOString() });
}

async function positions() {
  const h = await db().hgetall(K.positions);
  const list = h ? Object.values(h).map((p) => (typeof p === 'string' ? JSON.parse(p) : p)) : [];
  await registry.ready(list.map((p) => p.symbol));
  return list;
}

const closeSide = (p, q) => (p.direction === 'BUY' ? q.bid : q.ask);
const feedOf = (p) => (p.uid ? { uid: p.uid } : {});

// Money lost if the stop is hit, measured from the entry (0 once the stop is in profit).
// a trade with its stop removed by hand (13 Dec) counts what it risked at the start
const riskToStop = (p) => { if (p.sl == null) return p.risk0 || p.risk_amount || 0; try { return Math.max(0, -pnl(p.symbol, p.direction, p.volume, p.entry, p.sl)); } catch (e) { return p.risk_amount || 0; } };

async function closedTrades(n = 200) { return (await db().lrange(K.closed, 0, n - 1)) || []; }

async function todaysLoss(closed) {
  const today = new Date().toISOString().slice(0, 10);
  const list = closed || await closedTrades(200);
  const net = list.filter((c) => String(c.closed_at).startsWith(today)).reduce((s, c) => s + c.pnl, 0);
  return Math.max(0, -net);
}

// Balance, equity and per-position live P/L. Quotes that fail are reported, not fatal.
async function snapshot() {
  await ensureAccount();
  const [balanceRaw, meta, open] = await Promise.all([db().get(K.balance), db().get(K.meta), positions()]);
  const balance = Number(balanceRaw);
  let floating = 0, usedMargin = 0, openRisk = 0;
  const rows = await Promise.all(open.map(async (p) => {
    let q = null, live = null;
    try { q = await market.quote(p.symbol, feedOf(p)); } catch (e) { /* show without live P/L */ }
    const mark = q ? closeSide(p, q) : null;
    try { live = mark != null ? pnl(p.symbol, p.direction, p.volume, p.entry, mark) : null; } catch (e) { live = null; }
    floating += live || 0;
    try { usedMargin += marginPerLot(p.symbol, mark || p.entry) * p.volume; } catch (e) { /* unknown margin */ }
    openRisk += riskToStop(p);
    return { ...p, mark, pnl: live == null ? null : round(live, 2) };
  }));
  const equity = balance + floating;
  return { balance: round(balance, 2), equity: round(equity, 2), floating: round(floating, 2),
    used_margin: round(usedMargin, 2), free_margin: round(equity - usedMargin, 2), open_risk: round(openRisk, 2),
    start_balance: (meta && meta.start_balance) || START_BALANCE, currency: 'USD',
    created_at: meta && meta.created_at, positions: rows };
}

// `at`: when the trade opened. Tradepedia signals open at their activation date and entry price.
async function open({ item, volume, fill, riskAmount, at }) {
  const s = item.signal;
  const uid = item.source === 'tradepedia' ? s.provider_id : null;
  const p = { id: item.id, symbol: item.broker_symbol, direction: s.direction, volume,
    entry: round(fill, INSTRUMENTS[item.broker_symbol].digits), sl: s.sl, tp: s.tp ?? null,
    risk_amount: round(riskAmount, 2), opened_at: (at || new Date()).toISOString(),
    uid, feed: uid ? 'tp' : 'yahoo', target: s.target || 't1', source: item.source };
  await db().hset(K.positions, { [p.id]: p });
  return p;
}

// Close at `price` (already on the correct bid/ask side). Returns the closed record, or null if already closed.
async function close(p, price, reason, at = new Date()) {
  const removed = await db().hdel(K.positions, p.id);
  if (!removed) return null;
  const profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, price), 2);
  const balance = await db().incrbyfloat(K.balance, profit);
  const risk = p.risk_amount > 0 ? p.risk_amount : null;
  const rec = { ...p, exit: round(price, INSTRUMENTS[p.symbol].digits), pnl: profit, reason,
    r: risk ? round(profit / risk, 2) : null, closed_at: at.toISOString(), balance_after: round(Number(balance), 2) };
  await db().lpush(K.closed, rec);
  await db().ltrim(K.closed, 0, 499);
  return rec;
}

// Tradepedia records when T1/T2/T3, the stop and an early exit happened, on XM's prices.
// Our stop is s2 and our target is the chosen T, so the first of those dates after the trade
// opened closes it, at that date: the stop or target level, or the price at the early exit.
function reachedExit(p, raw, { candles, tfSec } = {}) {
  if (!raw) return null;
  const opened = Date.parse(p.opened_at);
  const at = (k) => { const t = tradepedia.serverToUtc(raw[k]); return t && t >= opened - 60000 ? t : null; };
  const stopAt = Number(raw.s2) === Number(p.sl) ? at('reachedStopDate') : null;
  const tKey = { t1: 'reachedT1Date', t2: 'reachedT2Date', t3: 'reachedT3Date' }[p.target || 't1'];
  const tpAt = p.tp != null && Number(raw[p.target || 't1']) === Number(p.tp) ? at(tKey) : null;
  const exitAt = at('reachedEarlyExitDate');
  const found = [];
  if (stopAt) found.push({ price: p.sl, reason: 'stop-loss', at: stopAt, rank: 0 });
  if (tpAt) found.push({ price: p.tp, reason: 'take-profit', at: tpAt, rank: 1 });
  if (exitAt) {
    const px = raw.xp != null && Number.isFinite(Number(raw.xp)) ? Number(raw.xp) : tradepedia.priceAt(candles, exitAt, tfSec);
    if (px != null) found.push({ price: px, reason: 'closed by Tradepedia', at: exitAt, rank: 2 });
  }
  found.sort((a, b) => a.at - b.at || a.rank - b.rank);
  return found.length ? { price: found[0].price, reason: found[0].reason, at: found[0].at } : null;
}
const ENDED = /stop|clos|expir|exit|cancel|invalid|target 3/i;

// Tradepedia signals follow Tradepedia's record (above). Typed-in signals walk 5-minute candles since
// they opened and close on the first stop or target touch; a candle touching both counts as the stop.
async function checkStops(list) {
  const closedNow = [];
  for (const p of list || await positions()) {
    let data;
    try { data = await market.candles(p.symbol, feedOf(p)); } catch (e) { continue; }
    if (data.feed === 'tp') {
      const rows = data.candles.map((c) => [c.t, c.o, c.h, c.l, c.c]);
      let hit = reachedExit(p, data.raw, { candles: rows, tfSec: data.tfSec });
      // Tradepedia ended the signal without a date for our levels: close at the latest price.
      if (!hit && ENDED.test(String((data.raw && data.raw.currentStatus) || '')) && rows.length) {
        const cancelled = /cancel/i.test(String(data.raw.currentStatus));
        hit = { price: rows[rows.length - 1][4], reason: cancelled ? 'cancelled by Tradepedia' : 'closed by Tradepedia', at: Date.now() };
      }
      if (hit) {
        // Tradepedia's levels are on XM's bid chart: a sell is closed at the ask, one spread higher
        // (what MT5 pays). A buy closes on the bid, at the level itself.
        const spread = p.direction === 'SELL' ? (INSTRUMENTS[p.symbol] || {}).spread || 0 : 0;
        const px = spread ? Number((hit.price + spread).toFixed((INSTRUMENTS[p.symbol] || {}).digits ?? 5)) : hit.price;
        const rec = await close(p, px, hit.reason, new Date(Math.min(hit.at, Date.now())));
        if (rec) closedNow.push(rec);
      }
      continue;
    }
    const half = INSTRUMENTS[p.symbol].spread / 2;
    const opened = Date.parse(p.opened_at);
    const buy = p.direction === 'BUY';
    for (const c of data.candles) {
      if (c.t < opened) continue;
      const side = (v) => (buy ? v - half : v + half);   // the side of the book that closes us
      const [o, lo, hi] = [side(c.o), side(c.l), side(c.h)];
      const hitSl = buy ? lo <= p.sl : hi >= p.sl;
      const hitTp = p.tp != null && (buy ? hi >= p.tp : lo <= p.tp);
      if (hitSl || hitTp) {
        // A gap through the stop fills at the candle open, which is worse, as a real broker would.
        const gapped = buy ? o <= p.sl : o >= p.sl;
        const price = hitSl ? (gapped ? o : p.sl) : p.tp;
        const rec = await close(p, price, hitSl ? 'stop-loss' : 'take-profit', new Date(c.t));
        if (rec) closedNow.push(rec);
        break;
      }
    }
  }
  return closedNow;
}

module.exports = { START_BALANCE, ensureAccount, positions, snapshot, open, close, checkStops, todaysLoss, riskToStop,
  closedTrades, reachedExit };
