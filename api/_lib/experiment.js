// The experiment (epical.art/trade/experiment): five test bots, each on its own paper account.
//   - "lp"    follows the learned points (api/_lib/rulebook.js weights, the guess stored on the card) on the
//             desk's Tradepedia signals. Since 7 Dec (night) it also skips a signal when XM's spread is over
//             a quarter of the stop (mostly small coins) and holds at most 2 crypto trades the same way
//             (Tradepedia sends batches of coins the same way: one bet placed many times).
//   - "model" since 7 Dec (night) finds its OWN trades, like the chart reader: its own model
//             (api/_lib/ownmodel.js, trained on two years of Yahoo prices, retrained every 30 days) picks
//             among the wave setups on the chart reader's markets. Its last Tradepedia trades still close
//             on Tradepedia's record. (Before: the desk's model, api/_lib/learn.js, on Tradepedia signals.)
//   - "usd"   follows the US dollar (api/_lib/dollar.js, added 7 Dec): only gold, silver, Bitcoin and
//             Nasdaq 100 and WTI crude oil signals, and only when the dollar's move points the same way
//   - "ta"    the chart reader ($5,000, added 7 Dec): since the evening of 7 Dec it no longer looks at
//             Tradepedia at all. It finds its own trades (api/_lib/ownsignals.js): the textbook Elliott
//             rule on 1-hour and 4-hour charts of gold, silver, Nasdaq 100, WTI crude and Bitcoin, with
//             its own stop and target. Its last Tradepedia-based trades still close on Tradepedia's record.
//   - "ta41"  version 2 of the chart reader ($5,000, added 8 Dec; user: "2 versions, first version is to keep current 5,
//             second version includes all"): the same rule on all 41 markets of api/_lib/universe41.js; since the night
//             of 8 Dec (user: "make chart reader 41 reduced to a+ class") only the 20 graded A+ (own.V2), currencies read only.
// lp and model take a trade when they expect a profit after XM's spread of at least MIN_EDGE of the risk.
//
// Kept apart from the desk: it only READS the desk's cards (trade:item:*, trade:index) and Tradepedia's
// signal detail (the shared tp:det cache, refreshed the same way the desk refreshes it), and it writes
// only exp:* keys. It never touches the desk's paper account, settings, approvals, MT5 inbox or learning.
//
// Fair to the bots: each card's scores were made when the desk first saw the signal, before its result,
// with the model and learned points as they stood then. A signal the desk saw only after it had ended is
// never traded. Trades open at Tradepedia's entry as of activation and close on Tradepedia's record
// (target, stop or early close), at the moment Tradepedia records, like the desk's own paper account.
const { K, db } = require('./store');
const { INSTRUMENTS, spec, marginPerLot, pnl, round, register } = require('./instruments');
const { RULES, evaluate } = require('./risk');
const deskRules = require('./rules');
const paper = require('./paper');
const registry = require('./registry');
const tradepedia = require('./tradepedia');
const learn = require('./learn');
const dollar = require('./dollar');
const own = require('./ownsignals');
const ownmodel = require('./ownmodel');
const { explainTrade } = require('./explaintrade');

const BOTS = ['lp', 'model', 'usd', 'ta', 'ta41'];
const START_BALANCE = 1000;
const START = { lp: 1000, model: 1000, usd: 1000, ta: 5000, ta41: 5000 };   // the chart readers have $5,000 (user, 7 Dec)
const startOf = (b) => START[b] || START_BALANCE;
const LATE_BOTS = ['usd', 'ta', 'ta41'];                          // added after the start: own start time
const CHART_READERS = ['ta', 'ta41'];                             // version 1 (5 markets) and version 2 (all 41)
// Platinum (version 2): XM files XPTUSD under "Derivatives", which the desk's spec builder does not model. The experiment
// adds the spec in its own memory only (never written to inst:dyn), so the desk is unchanged.
if (!INSTRUMENTS.XPTUSD) register('XPTUSD', { cls: 'metal', digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 50, quote: 'USD', yahoo: 'PL=F', spread: 0.6 });
// The model bot's own trades (7 Dec night) start a new account with $5,000, like the chart reader: on $1,000
// a 1% stop is $10, and the smallest lot on a gold, silver, Nasdaq or Bitcoin wave stop already risks 2-4%.
// Same money and risk per trade as the chart reader makes the two compare one to one.
const OWN_START = { model: 5000 };
const MIN_EDGE = 0.15;             // expected profit after the spread, as a share of the risk (0.15 = $1.50 on $10)
const RISK_PCT = 1;                // the stop-loss loses 1% of the balance (lot steps: 0.8-1.2%)
const MAX_OPEN_RISK = 20;          // at most 20% of the balance at risk at once
const LOOKBACK_MS = 6 * 3600000;   // cards older than this are not picked up (missed runs catch up within it)
const DETAIL_AGE_MS = 4 * 60000;   // Tradepedia's record for open trades: at most 4 minutes old
const KEEP_CLOSED = 1000, KEEP_LOG = 400;
const ENDED = /stop|clos|expir|exit|cancel|invalid|target 3/i;
// the learned-points bot's two structural limits (user, 7 Dec night)
const LP = { maxCostOfStop: 0.25, maxSameWayCrypto: 2 };
const TRAIN_RETRY_MS = 6 * 3600000;    // a failed training (Yahoo down) is tried again after 6 hours
// Both own-trade bots judge a candle 15-45 minutes after its close, once Yahoo's late futures prices
// (about 10 minutes behind) have filled it in (ownsignals.SETTLE_MS / FRESH_MS). The chart reader judged at
// 0-30 minutes until meta.ta_settle.from (7 Dec evening).

const X = {
  meta: 'exp:meta',                // { started_at, rules, bots_started: { usd } }
  lock: 'exp:lock',
  done: 'exp:done',                // zset: card ids already judged (score = when)
  snap: 'exp:snap',                // last run: summary, latest price of every open trade
  stats: 'exp:stats',              // per bot: signals seen, taken, passed on, blocked by the risk limits
                                   // (usd: seen = signals on its five markets; other = the rest)
  bal: (b) => `exp:${b}:balance`,
  pos: (b) => `exp:${b}:pos`,      // hash id -> open trade
  closed: (b) => `exp:${b}:closed`,// list, newest first
  log: (b) => `exp:${b}:log`,      // list of decisions, newest first
  ownSeen: 'exp:ta:own_seen',      // hash "GOLD:H1" -> closing time (ms) of the last candle the chart reader judged
  ownSeen41: 'exp:ta41:own_seen',  // the same for version 2 (41 markets)
  modelSeen: 'exp:model:own_seen', // the same for the model bot (it judges the same candles, 15 minutes later)
  ownModel: 'exp:model:own',       // the model bot's own model (ownmodel.train), retrained every 30 days
  ownModelTry: 'exp:model:own_try',// when training was last tried (ms)
};

const RULES_X = { ...deskRules.riskRules(RULES, { riskPct: RISK_PCT, maxOpenRisk: MAX_OPEN_RISK }),
  maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const isoOf = (ms) => new Date(ms).toISOString();

// ---- the two bots ----------------------------------------------------------------------------
// What a bot expects from a signal after XM's spread, as a share of the risk (+1 = the stop's loss won,
// -1 = the stop's loss lost). sp = XM's spread in price.
//   learned points: its guess (before the spread) with the spread taken off, as its own track record does
//   model: chance of a profit x (target after the spread) - chance of a loss, as its own test does
function edgeOf(bot, item, sp) {
  const raw = item.tp_raw, risk = Math.abs(Number(raw.en) - Number(raw.s2));
  if (!(risk > 0)) return { edge: null, why: 'the signal has no stop distance' };
  if (bot === 'lp') {
    const ev = item.rb && item.rb.ev;
    if (ev == null) return { edge: null, why: 'the learned points had no guess for it' };
    return { edge: round(learn.netR(ev, risk, sp), 3) };
  }
  const ml = item.ml || {};
  if (ml.p == null || ml.rr == null) return { edge: null, why: ml.why ? 'the model was not trained yet' : 'the model had no score for it' };
  return { edge: round(ml.p * learn.netR(ml.rr, risk, sp) - (1 - ml.p), 3), p: ml.p };
}

// The dollar bot: a signal on gold, silver, Bitcoin, the Nasdaq 100 or WTI crude is taken when the dollar's
// 24-hour move, as of the signal's activation, points the same way (dollar.leanAt). Other markets
// are not its business. snap = the latest dollar reading (null when Yahoo could not be read).
function dollarJudge(item, snap) {
  const mk = dollar.marketOf(item.broker_symbol || (item.tp_raw && item.tp_raw.symbol));
  if (!mk) return { mk: null };
  const L = snap ? dollar.leanAt(snap, mk, item._act) : null;
  if (!L) return { mk, none: 'the dollar prices could not be read' };
  const info = { mk, side: L.side, points: L.points, usd24: L.usd24, r30: L.r30 };
  if (!L.side) return { mk, info, pass: L.why };
  if (L.side !== item.signal.direction) return { mk, info, pass: `the dollar points the other way (${dollar.MARKETS[mk].name} ${L.points > 0 ? '+' : ''}${L.points}%)` };
  return { mk, info, take: true };
}

// The learned-points bot's two limits (user, 7 Dec night): XM's spread over a quarter of the stop (it eats
// the trade before it starts: mostly small coins), and a third crypto trade the same way (Tradepedia sends
// many coins the same way at once, which is one bet placed many times). null = no limit in the way.
function lpLimit(acct, it, sp) {
  const raw = it.tp_raw, stop = Math.abs(Number(raw.en) - Number(raw.s2));
  if (stop > 0 && sp / stop > LP.maxCostOfStop) return `XM's spread is ${Math.round(sp / stop * 100)}% of the stop (the limit is ${Math.round(LP.maxCostOfStop * 100)}%)`;
  if ((INSTRUMENTS[it.broker_symbol] || {}).cls === 'crypto') {
    const dir = it.signal.direction;
    const same = acct.positions.filter((p) => p.direction === dir && (INSTRUMENTS[p.symbol] || {}).cls === 'crypto').length;
    if (same >= LP.maxSameWayCrypto) return `already ${same} crypto ${dir === 'BUY' ? 'buys' : 'sells'} open (the limit is ${LP.maxSameWayCrypto})`;
  }
  return null;
}

// The chart reader and (since 7 Dec night) the model bot find their own trades: api/_lib/ownsignals.js and
// api/_lib/ownmodel.js (judged in run(), step 4).

// ---- accounts --------------------------------------------------------------------------------
async function loadAccounts() {
  await Promise.all(BOTS.map((b) => db().set(X.bal(b), startOf(b), { nx: true })));
  const vals = await Promise.all(BOTS.flatMap((b) => [db().get(X.bal(b)), db().hgetall(X.pos(b))]));
  const out = {};
  BOTS.forEach((b, i) => {
    const h = vals[2 * i + 1];
    out[b] = { balance: Number(vals[2 * i]), positions: h ? Object.values(h).map(parse) : [] };
  });
  await registry.ready(BOTS.flatMap((b) => out[b].positions.map((p) => p.symbol)));
  return out;
}

const marginOf = (p) => { try { return marginPerLot(p.symbol, p.entry) * p.volume; } catch (e) { return 0; } };
const spreadOfPos = (p) => (p.spread != null ? p.spread : (INSTRUMENTS[p.symbol] || {}).spread || 0);
const floatOf = (p, mark) => {
  if (mark == null) return 0;
  const spread = spreadOfPos(p);
  try { return pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mark : mark + spread); } catch (e) { return 0; }
};
// For the page: the open profit, or null when it can't be worked out (no currency rate), never a false $0.
const floatOrNull = (p, mark) => {
  const spread = spreadOfPos(p);
  try { return round(pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mark : mark + spread), 2); } catch (e) { return null; }
};
function accountNow(acct, marks) {
  let used = 0, risk = 0, floating = 0;
  for (const p of acct.positions) { used += marginOf(p); risk += paper.riskToStop(p); floating += floatOf(p, marks[p.id]); }
  const equity = acct.balance + floating;
  return { equity, freeMargin: equity - used, openRisk: risk, floating, used };
}

// Sizing and limits for a bot's own account, as of the signal's activation: the fill is Tradepedia's
// entry (a buy one spread higher), the price is the entry, so a signal that has moved on since is
// judged as it stood when it activated (as the desk's paper account fills it).
function sizeFor(acct, marks, item, now) {
  const raw = item.tp_raw, s = item.signal || {};
  return sizeCore(acct, marks, { sym: item.broker_symbol, label: s.symbol, direction: s.direction, en: Number(raw.en), sl: Number(raw.s2),
    tp: s.tp != null ? Number(s.tp) : null }, now);
}
// sym: the paper account's symbol; en: the price it opens at (a buy fills one spread higher); spread: when
// not the instrument's own (the chart reader's own trades pay the spread they were tested with).
// sellSpreadInRisk: a sell's risk counts the spread it pays at the stop (risk.js); false for the chart
// reader, which the user asked to keep as it is.
function sizeCore(acct, marks, { sym, label, direction, en, sl, tp, spread: spreadIn, sellSpreadInRisk = true }, now) {
  const inst = sym && INSTRUMENTS[sym];
  if (!inst) return { ok: false, why: 'the desk has no price details for this market' };
  const spread = spreadIn != null ? spreadIn : inst.spread || 0, buy = direction === 'BUY';
  const fill = buy && spread > 0 ? Number((en + spread).toFixed(inst.digits ?? 5)) : en;
  let sp, margin;
  try { sp = spec(sym, en); margin = marginPerLot(sym, buy ? en + spread : en); } catch (e) { return { ok: false, why: 'the desk has no price details for this market' }; }
  const a = accountNow(acct, marks);
  const ctx = {
    signal: { symbol: label || sym, direction, entry: en, sl, tp,
      issuedAt: now, expiresAt: null, parseConfident: true },
    spec: sp, mappingConfident: true, quote: { bid: en, ask: en + spread, mid: en + spread / 2, time: now },
    equity: a.equity, freeMargin: a.freeMargin, marginPerLot: margin, openRisk: a.openRisk, dailyLoss: 0,
    isDuplicate: false, connected: true, now, killSwitch: false, fillAt: fill, driftAt: en, sellStopPaysSpread: sellSpreadInRisk,
  };
  const d = evaluate(ctx, { approved: true, rules: RULES_X });
  if (d.action !== 'EXECUTE') return { ok: false, why: [...d.suspends, ...d.rejects][0] || 'not allowed by the risk limits' };
  return { ok: true, volume: d.sizing.volume, riskAmount: d.sizing.riskAmount, fill, equity: a.equity };
}

// ---- Tradepedia's record for an open trade ---------------------------------------------------
// Same as the desk's paper account (paper.checkStops): the first of stop, target and early close after
// the trade opened, at that moment; a sell closes one spread above the level. A signal Tradepedia ended
// without a date for our levels closes at the latest price.
function exitOf(p, det, nowMs) {
  if (!det || !det.raw) return null;
  const rows = det.candles || [];
  let hit = paper.reachedExit(p, det.raw, { candles: rows, tfSec: det.tfSec });
  if (!hit && ENDED.test(String(det.raw.currentStatus || '')) && rows.length) {
    const cancelled = /cancel/i.test(String(det.raw.currentStatus));
    hit = { price: rows[rows.length - 1][4], reason: cancelled ? 'cancelled by Tradepedia' : 'closed by Tradepedia', at: Math.min(nowMs, det.at || nowMs) };
  }
  if (!hit) return null;
  const inst = INSTRUMENTS[p.symbol] || {};
  const spread = p.direction === 'SELL' ? inst.spread || 0 : 0;
  const price = spread ? Number((hit.price + spread).toFixed(inst.digits ?? 5)) : hit.price;
  return { price, reason: hit.reason, at: Math.min(hit.at, nowMs) };
}

async function details(uids, { budgetMs = 60000, fetchDetail = tradepedia.detail } = {}) {
  const started = Date.now(), out = new Map();
  const list = [...new Set(uids.filter(Boolean))];
  for (let i = 0; i < list.length && Date.now() - started < budgetMs; i += 5) {
    await Promise.all(list.slice(i, i + 5).map(async (uid) => {
      try { out.set(uid, await fetchDetail(uid, { maxAgeMs: DETAIL_AGE_MS })); } catch (e) { /* next run */ }
    }));
  }
  return out;
}

// ---- new cards -------------------------------------------------------------------------------
async function newCards(startedMs, nowMs) {
  const from = Math.max(startedMs, nowMs - LOOKBACK_MS);
  const ids = (await db().zrange(K.index, from, '+inf', { byScore: true })) || [];
  if (!ids.length) return { cards: [], skip: [] };
  const seen = (await db().zmscore(X.done, ids)) || [];
  const fresh = ids.filter((id, i) => seen[i] == null);
  if (!fresh.length) return { cards: [], skip: [] };
  const items = ((await db().mget(...fresh.map((id) => K.item(id)))) || []).map(parse);
  const cards = [], skip = [];
  fresh.forEach((id, i) => {
    const it = items[i];
    if (!it) return;                                   // not written yet: next run
    const act = it.tp_raw ? tradepedia.serverToUtc(it.tp_raw.activationDate) : null;
    // Only signals Tradepedia activated that the desk saw while they were still running; re-opened
    // trades and typed-in signals are the desk's own business.
    if (it.source !== 'tradepedia' || !it.tp_raw || /^ro\d/.test(id) || it.status === 'finished' || !act) { skip.push(id); return; }
    cards.push({ ...it, _act: act });
  });
  return { cards, skip };
}

// ---- one run ---------------------------------------------------------------------------------
// Opens and closes are replayed in time order, so a trade Tradepedia closed before a new signal
// activated frees its money before that signal is judged.
async function run(opts = {}) {
  const { now = new Date(), fetchDetail } = opts;
  if (!(await db().set(X.lock, 1, { nx: true, ex: 280 }))) return { skipped: 'another run is in progress' };
  const nowMs = now.getTime();
  try {
    let meta = await db().get(X.meta);
    if (!meta) {
      meta = { started_at: isoOf(nowMs), start_balance: START_BALANCE,
        rules: { min_edge: MIN_EDGE, risk_pct: RISK_PCT, max_open_risk: MAX_OPEN_RISK, target: 'desk target (t1)' } };
      await db().set(X.meta, meta);
    }
    // a bot added later (the dollar bot, 7 Dec) starts its own clock at its first run
    const late = BOTS.filter((b) => LATE_BOTS.includes(b) && !(meta.bots_started && meta.bots_started[b]));
    if (late.length) {
      meta = { ...meta, bots_started: { ...(meta.bots_started || {}), ...Object.fromEntries(late.map((b) => [b, isoOf(nowMs)])) } };
      await db().set(X.meta, meta);
    }
    // the chart reader switched to its own trades (7 Dec): its counts start again from that run
    let taReset = false;
    if (!meta.ta_own) { meta = { ...meta, ta_own: { from: isoOf(nowMs) } }; await db().set(X.meta, meta); taReset = true; }
    // the chart reader waits 15 minutes after a candle's close from this run on (user, 7 Dec evening)
    if (!meta.ta_settle) { meta = { ...meta, ta_settle: { from: isoOf(nowMs), wait_min: own.SETTLE_MS / 60000 } }; await db().set(X.meta, meta); }
    // the chart reader's upgrade from this run on (user, 8 Dec): daily + 4-hour agree, RSI divergence or Fibonacci zone,
    // trailing stop instead of the Elliott target (trades already open keep their target)
    if (!meta.ta_top) { meta = { ...meta, ta_top: { from: isoOf(nowMs), trail: own.TRAIL } }; await db().set(X.meta, meta); }
    // the fix (user, 8 Dec evening: "below expectation ... please fix"): both versions skip a trade whose spread is over
    // 10% of its stop; version 2 no longer trades currencies (trades already open run on as they are)
    if (!meta.ta_fix) { meta = { ...meta, ta_fix: { from: isoOf(nowMs), maxSpreadOfStop: own.MAX_SPREAD_OF_STOP, skip41: Object.keys(own.SKIP41) } }; await db().set(X.meta, meta); }
    // version 2 on the A+ grade only (user, 8 Dec night): from this run it reads and trades only those 20 markets
    if (!meta.ta41_aplus) { meta = { ...meta, ta41_aplus: { from: isoOf(nowMs), markets: Object.keys(own.V2) } }; await db().set(X.meta, meta); }
    // the model bot switched to its own trades, the learned-points bot got its two limits (7 Dec night)
    // (its Tradepedia trades still open close at the latest price, then its own account starts at $5,000;
    // meta.model_own is written once that is saved, step 5)
    const modelReset = !meta.model_own;
    const accts = await loadAccounts();
    const stats = (await db().get(X.stats)) || {};
    if (taReset) delete stats.ta;
    if (modelReset) delete stats.model;
    for (const b of BOTS) stats[b] = { seen: 0, taken: 0, passed: 0, blocked: 0, no_score: 0, ...(b === 'usd' ? { other: 0 } : {}), ...(stats[b] || {}) };
    // The dollar reading (Yahoo, refreshed at most every 30 minutes; the page shows it too)
    let usdSnap = null;
    try { usdSnap = await (opts.dollarLoad || dollar.load)(); } catch (e) { usdSnap = null; }

    // 1. Tradepedia's record for every open trade (one read per signal, shared by both bots)
    const open = BOTS.flatMap((b) => accts[b].positions.map((p) => ({ b, p })));
    const tpOpen = open.filter((x) => !x.p.own), ownOpen = open.filter((x) => x.p.own);
    const det = await details(tpOpen.map((x) => x.p.uid), { fetchDetail });
    const marks = {};
    const events = [];
    // the chart reader's own trades: Yahoo prices (also what it reads for new trades, step 4)
    let ownPx = null;
    const trailMoves = [];
    // version 2 reads the A+ markets (8 Dec night) plus any market where a trade is still open
    const ownMkts = { ...own.V2, ...Object.fromEntries(ownOpen.map((x) => [x.p.own.mk, own.ALL[x.p.own.mk]]).filter(([, m]) => m)) };
    try { ownPx = await own.load({ fetchChart: opts.fetchChart, nowMs, markets: ownMkts, fine: [...new Set(ownOpen.map((x) => x.p.own.mk))] }); } catch (e) { ownPx = null; }
    for (const { b, p } of ownOpen) {
      const px = ownPx && ownPx[p.own.mk];
      if (!px) continue;
      if (px.price != null) marks[p.id] = px.price;
      const w = own.walk(p, px, nowMs);
      if (w && w.exit) events.push({ t: w.exit.at, kind: 0, b, p, ex: w.exit });
      else if (w && p.own.trail && w.sl !== p.sl) { p.sl = w.sl; trailMoves.push({ b, p }); }   // the trailing stop moved
    }
    for (const { b, p } of tpOpen) {
      const d = det.get(p.uid);
      if (!d) continue;
      const last = (d.candles || [])[d.candles.length - 1];
      if (last) marks[p.id] = last[4];
      const ex = exitOf(p, d, nowMs);
      if (ex) events.push({ t: ex.at, kind: 0, b, p, ex });
    }

    if (modelReset) {
      const prev = (await db().get(X.snap)) || {};
      const closing = new Set(events.filter((e) => e.kind === 0 && e.b === 'model').map((e) => e.p.id));
      for (const p of accts.model.positions) {
        if (closing.has(p.id)) continue;
        const inst = INSTRUMENTS[p.symbol] || {};
        const mark = marks[p.id] ?? (prev.marks || {})[p.id] ?? p.entry;
        const price = p.direction === 'SELL' ? round(mark + (inst.spread || 0), inst.digits ?? 5) : mark;
        events.push({ t: nowMs - 1, kind: 0, b: 'model', p, ex: { price, reason: 'switched to its own trades', at: nowMs - 1 } });
      }
    }

    // 2. signals the desk saw since the last run
    const { cards, skip } = await newCards(Date.parse(meta.started_at), nowMs);
    let spreadOf = () => 0;
    if (cards.length) {
      try {
        spreadOf = await learn.costs(cards.map((it) => ({ s: it.tp_raw.symbol, raw: it.tp_raw, cls: (INSTRUMENTS[it.broker_symbol] || {}).cls })));
        await registry.ready(cards.map((it) => it.broker_symbol).filter(Boolean));
      } catch (e) { /* the class figure */ }
    }
    for (const it of cards) events.push({ t: it._act, kind: 1, it });
    events.sort((a, b) => a.t - b.t || a.kind - b.kind);

    // 3. replay
    const writes = { closes: [], opens: [], logs: Object.fromEntries(BOTS.map((b) => [b, []])) };
    for (const e of events) {
      if (e.kind === 0) {
        const acct = accts[e.b];
        const k = acct.positions.findIndex((x) => x.id === e.p.id);
        if (k < 0) continue;
        acct.positions.splice(k, 1);
        let profit = 0;
        try { profit = round(pnl(e.p.symbol, e.p.direction, e.p.volume, e.p.entry, e.ex.price), 2); } catch (err) { continue; }
        acct.balance = round(acct.balance + profit, 2);
        const risk = e.p.risk_amount > 0 ? e.p.risk_amount : null;
        writes.closes.push({ b: e.b, id: e.p.id, profit, rec: { ...e.p, exit: e.ex.price, pnl: profit, reason: e.ex.reason,
          r: risk ? round(profit / risk, 2) : null, closed_at: isoOf(e.ex.at), balance_after: acct.balance } });
        delete marks[e.p.id];
        continue;
      }
      const it = e.it, raw = it.tp_raw;
      const sp = spreadOf({ s: raw.symbol, raw, cls: (INSTRUMENTS[it.broker_symbol] || {}).cls }) || 0;
      const dj = dollarJudge(it, usdSnap);
      // what the dollar said, on every bot's record of a signal on its five markets (for later study)
      const usdTag = dj.info ? { usd: { ...dj.info, agrees: dj.info.side ? dj.info.side === it.signal.direction : null } } : {};
      for (const b of BOTS) {
        if (CHART_READERS.includes(b) || b === 'model') continue;   // they find their own trades (step 4)
        const acct = accts[b];
        if (b === 'usd' && !dj.mk) { stats[b].other = (stats[b].other || 0) + 1; continue; }
        const j = b === 'usd' ? { edge: null } : edgeOf(b, it, sp);
        const riskUsd = round(accountNow(acct, marks).equity * RISK_PCT / 100, 2);
        const entry = { id: it.id, at: isoOf(it._act), sym: it.broker_symbol || raw.symbol, side: it.signal.direction, tf: raw.timeframe,
          edge: j.edge, risk_usd: riskUsd, ...(j.p != null ? { p: j.p } : {}), ...usdTag };
        stats[b].seen++;
        if (b === 'usd') {
          if (dj.none) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: dj.none }); continue; }
          if (!dj.take) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: dj.pass }); continue; }
        } else {
          if (j.edge == null) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: j.why }); continue; }
          if (j.edge < MIN_EDGE) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed' }); continue; }
          const lim = b === 'lp' ? lpLimit(acct, it, sp) : null;
          if (lim) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: lim }); continue; }
        }
        const size = sizeFor(acct, marks, it, now);
        if (!size.ok) { stats[b].blocked++; writes.logs[b].push({ ...entry, act: 'blocked', why: size.why }); continue; }
        const p = { id: it.id, symbol: it.broker_symbol, direction: it.signal.direction, volume: size.volume,
          entry: round(size.fill, (INSTRUMENTS[it.broker_symbol] || {}).digits ?? 5), sl: Number(raw.s2), tp: it.signal.tp != null ? Number(it.signal.tp) : null,
          target: it.signal.target || 't1', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(it._act), uid: raw.uid,
          tf: raw.timeframe, edge: j.edge, ...(j.p != null ? { p: j.p } : {}), ...(b === 'usd' && dj.info ? { usd: dj.info } : {}) };
        acct.positions.push(p);
        stats[b].taken++;
        writes.opens.push({ b, p });
        writes.logs[b].push({ ...entry, act: 'took', risk_usd: p.risk_amount });
      }
    }

    let modelBefore = null;
    if (modelReset) { modelBefore = accts.model.balance; accts.model.balance = OWN_START.model; }

    // 4. own trades (chart reader, model bot): the newest closed 1-hour and 4-hour candle of each market,
    // judged once, right after it closes (one that closed over 30 minutes ago, e.g. after missed runs, is
    // too late to enter and is only marked as seen). They enter at the latest price.
    // The model bot's model: trained on two years of Yahoo prices, again every 30 days (a failed try, e.g.
    // Yahoo down, is repeated after 6 hours; until then the last model keeps working).
    let omodel = await db().get(X.ownModel), trained = null;
    if (!omodel || !omodel.ready || nowMs - Date.parse(omodel.trained_at) > ownmodel.RETRAIN_MS) {
      const tried = Number((await db().get(X.ownModelTry)) || 0);
      if (nowMs - tried > TRAIN_RETRY_MS) {
        await db().set(X.ownModelTry, nowMs);
        try {
          const hist = await ownmodel.loadHistory({ fetchChart: opts.fetchChart, nowMs });
          if (ownmodel.MKS.every((mk) => hist[mk] && hist[mk].length)) {
            const m = ownmodel.train(ownmodel.trainingRows(hist, nowMs), { now: nowMs });
            if (m.ready) { omodel = m; trained = m.n; await db().set(X.ownModel, m); }
          }
        } catch (e) { /* tried again in 6 hours */ }
      }
    }
    // the model bot on one closed candle: is it a wave setup, does the model expect enough, then the limits
    const judgeModel = async (mk, m, tfName, tf, cand, px) => {
      const acct = accts.model, id = `mdl-${mk}-${tfName}-${cand.t}`;
      const riskUsd = round(accountNow(acct, marks).equity * RISK_PCT / 100, 2);
      const su = cand.none ? { none: cand.none, few: true } : ownmodel.setupOf(cand.window, mk, tf, cand.t, m.spread);
      const ex = !su.none && omodel && omodel.ready ? ownmodel.expectR(omodel, su.x) : null;
      const entry = { id, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: su.side || null, tf: tfName, edge: ex ? ex.edge : null,
        risk_usd: riskUsd, ...(ex ? { p: ex.p } : {}), ...(su.info ? { ta: su.info } : {}) };
      const log = (act, why) => { writes.logs.model.push({ ...entry, act, ...(why ? { why } : {}) }); };
      stats.model.seen++;
      if (su.few) { stats.model.no_score++; return log('no-score', su.none); }
      if (su.none) { stats.model.passed++; return log('passed', su.none); }
      if (!ex) { stats.model.no_score++; return log('no-score', 'the model is not trained yet'); }
      if (ex.edge < MIN_EDGE) { stats.model.passed++; return log('passed'); }
      let why = acct.positions.some((p) => p.own && p.own.mk === mk && p.own.tf === tf) ? `a trade on the ${m.name} ${tfName} chart is still open` : null;
      if (!why) why = own.recheck({ side: su.side, stop: su.stop, target: su.target, atr: su.atr }, px.price);
      if (why) { stats.model.passed++; return log('passed', why); }
      try { await registry.ensure(m.symbol, { ref: px.price }); } catch (e) { /* sizeCore says so */ }
      const size = sizeCore(acct, marks, { sym: m.symbol, label: m.name, direction: su.side, en: px.price, sl: su.stop, tp: su.target, spread: m.spread }, now);
      if (!size.ok) { stats.model.blocked++; return log('blocked', size.why); }
      const dg = (INSTRUMENTS[m.symbol] || {}).digits ?? 5;
      const p = { id, symbol: m.symbol, market: m.name, direction: su.side, volume: size.volume, entry: round(size.fill, dg),
        sl: round(su.stop, dg), tp: round(su.target, dg), target: 'elliott', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(nowMs),
        tf: tfName, spread: m.spread, edge: ex.edge, p: ex.p, own: { mk, yahoo: m.yahoo, tf, candle: isoOf(cand.t), wave: su.kind }, ta: su.info, why: su.why };
      acct.positions.push(p);
      marks[p.id] = px.price;
      stats.model.taken++;
      writes.opens.push({ b: 'model', p });
      writes.logs.model.push({ ...entry, act: 'took', risk_usd: p.risk_amount, why: su.why, stop: p.sl, target: p.tp });
    };
    // a chart reader on one closed candle: version 1 ("ta", the five markets) or version 2 ("ta41", all 41, user 8 Dec).
    // Same rule, own account; version 2 pays XM's spread as a share of the price on the markets version 1 does not trade.
    const judgeOwn = async (b, mk, m, tfName, tf, cand, px) => {
      const acct = accts[b], id = `${b === 'ta' ? 'own' : 'o41'}-${mk}-${tfName}-${cand.t}`, off = px.off || 0;
      const riskUsd = round(accountNow(acct, marks).equity * RISK_PCT / 100, 2);
      const jd0 = cand.none ? { none: cand.none } : own.judge(cand.window);
      const jd = jd0.take ? own.topDown(jd0, cand.window, px.hourly, cand.t, off) : jd0;
      const entry = { id, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: jd.side || null, tf: tfName, edge: null, risk_usd: riskUsd, ...(jd.info ? { ta: jd.info } : {}) };
      stats[b].seen++;
      if (jd.none) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: jd.none }); return; }
      let why = jd.take ? null : jd.why;
      if (!why && b === 'ta41') why = own.skip41(m.group);                // the fix (8 Dec evening): no currencies
      if (!why && acct.positions.some((p) => p.own && p.own.mk === mk && p.own.tf === tf)) why = `a trade on the ${m.name} ${tfName} chart is still open`;
      if (!why) why = own.recheck(jd, px.price);
      const pass = (w) => { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: w }); };
      if (why) return pass(why);
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: px.price }); if (r && r.symbol) sym = r.symbol; } catch (e) { /* sizeCore says so */ }
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
      const spread = m.spread != null ? m.spread : round(m.bp / 1e4 * px.price, dg);
      why = own.spreadCheck(jd, px.price, spread);                        // the fix (8 Dec evening): spread <= 10% of the stop
      if (why) return pass(why);
      const size = sizeCore(acct, marks, { sym, label: m.name, direction: jd.side, en: px.price, sl: jd.stop, tp: jd.target, spread, sellSpreadInRisk: false }, now);
      if (!size.ok) { stats[b].blocked++; writes.logs[b].push({ ...entry, act: 'blocked', why: size.why }); return; }
      const p = { id, symbol: sym, market: m.name, direction: jd.side, volume: size.volume, entry: round(size.fill, dg),
        sl: round(jd.stop, dg), tp: null, target: 'trailing', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(nowMs),
        tf: tfName, spread, edge: null, own: { mk, yahoo: m.yahoo, tf, candle: isoOf(cand.t), wave: jd.wave, ...(off ? { off } : {}),
          trail: { ...own.TRAIL, atr: Number(jd.atr.toPrecision(8)), sl0: round(jd.stop, dg) } }, ta: jd.info, why: jd.why };
      acct.positions.push(p);
      marks[p.id] = px.price;
      stats[b].taken++;
      writes.opens.push({ b, p });
      writes.logs[b].push({ ...entry, act: 'took', risk_usd: p.risk_amount, why: jd.why, stop: p.sl, target: p.tp });
    };
    const [ownSeen, modelSeen, ownSeen41] = (await Promise.all([db().hgetall(X.ownSeen), db().hgetall(X.modelSeen), db().hgetall(X.ownSeen41)])).map((h) => h || {});
    const ownSeenW = {}, modelSeenW = {}, ownSeen41W = {};
    let ownChecked = 0, modelChecked = 0, own41Checked = 0;
    // version 1's five first, in their usual order, then the rest of the 41
    for (const mk of [...Object.keys(own.MARKETS), ...Object.keys(own.V2).filter((k) => !own.MARKETS[k])]) {
      const px = ownPx && ownPx[mk], v1 = !!own.MARKETS[mk];
      if (!px) continue;
      for (const [tfName, tf] of Object.entries(own.TFS)) {
        const cand = own.latestCandle(px.hourly, tf, nowMs, px.off || 0);
        if (!cand) continue;
        const sk = `${mk}:${tfName}`;
        if (nowMs - cand.t < own.SETTLE_MS) continue;        // not complete at Yahoo yet: the next run
        if (v1 && Number(modelSeen[sk] || 0) < cand.t) {
          modelSeenW[sk] = cand.t;
          if (nowMs - cand.t <= own.FRESH_MS) { modelChecked++; await judgeModel(mk, own.MARKETS[mk], tfName, tf, cand, px); }
        }
        if (v1 && Number(ownSeen[sk] || 0) < cand.t) {
          ownSeenW[sk] = cand.t;
          if (nowMs - cand.t <= own.FRESH_MS) { ownChecked++; await judgeOwn('ta', mk, own.MARKETS[mk], tfName, tf, cand, px); }
        }
        if (own.V2[mk] && Number(ownSeen41[sk] || 0) < cand.t) {
          ownSeen41W[sk] = cand.t;
          if (nowMs - cand.t <= own.FRESH_MS) { own41Checked++; await judgeOwn('ta41', mk, own.ALL[mk], tfName, tf, cand, px); }
        }
      }
    }

    // 5. save (each close is decided once: HDEL says whether this run removed it)
    let closed = 0;
    for (const c of writes.closes) {
      if (!(await db().hdel(X.pos(c.b), c.id))) continue;
      await db().incrbyfloat(X.bal(c.b), c.profit);
      await db().lpush(X.closed(c.b), c.rec);
      closed++;
    }
    if (modelReset) {
      const from = isoOf(nowMs);
      meta = { ...meta, model_own: { from, start: OWN_START.model, before: { start: startOf('model'), end: round(modelBefore, 2) } },
        lp_rules: { from, ...LP }, bots_started: { ...(meta.bots_started || {}), model: from } };
      await db().set(X.bal('model'), OWN_START.model);
      await db().set(X.meta, meta);
    }
    const closedNow = new Set(writes.closes.map((c) => c.id));
    for (const { b, p } of trailMoves) if (!closedNow.has(p.id) && accts[b].positions.some((x) => x.id === p.id)) await db().hset(X.pos(b), { [p.id]: p });
    for (const b of BOTS) {
      const opens = writes.opens.filter((o) => o.b === b);
      if (opens.length) await db().hset(X.pos(b), Object.fromEntries(opens.map((o) => [o.p.id, o.p])));
      if (writes.closes.some((c) => c.b === b)) await db().ltrim(X.closed(b), 0, KEEP_CLOSED - 1);
      if (writes.logs[b].length) { await db().lpush(X.log(b), ...writes.logs[b]); await db().ltrim(X.log(b), 0, KEEP_LOG - 1); }
    }
    const judged = [...cards.map((c) => c.id), ...skip];
    if (judged.length) await db().zadd(X.done, ...judged.map((id) => ({ score: nowMs, member: id })));
    await db().zremrangebyscore(X.done, 0, nowMs - 3 * 86400000);
    if (Object.keys(ownSeenW).length) await db().hset(X.ownSeen, ownSeenW);
    if (Object.keys(modelSeenW).length) await db().hset(X.modelSeen, modelSeenW);
    if (Object.keys(ownSeen41W).length) await db().hset(X.ownSeen41, ownSeen41W);
    if (cards.length || ownChecked || modelChecked || own41Checked || taReset || modelReset) await db().set(X.stats, stats);
    const summary = { at: isoOf(nowMs), signals: cards.length, opened: writes.opens.length, closed, open_checked: det.size + ownOpen.length, open_total: open.length,
      own_checked: ownChecked, own41_checked: own41Checked, model_checked: modelChecked, own_prices: ownPx ? Object.keys(ownPx).filter((k) => ownPx[k]).length : 0, ...(trained ? { model_trained: trained } : {}) };
    await db().set(X.snap, { ...summary, marks });
    return summary;
  } finally {
    await db().del(X.lock);
  }
}

// ---- for the page ----------------------------------------------------------------------------
async function state({ closedN = 300, logN = 150 } = {}) {
  const [meta, snap, stats, model, brief, usd, om, ...rest] = await Promise.all([
    db().get(X.meta), db().get(X.snap), db().get(X.stats), db().get(K.mlModel), db().get(K.rulebookBrief), dollar.peek(), db().get(X.ownModel),
    ...BOTS.flatMap((b) => [db().get(X.bal(b)), db().hgetall(X.pos(b)), db().lrange(X.closed(b), 0, closedN - 1), db().lrange(X.log(b), 0, logN - 1)]),
  ]);
  const marks = (snap && snap.marks) || {};
  const posBy = BOTS.map((b, i) => { const h = rest[4 * i + 1]; return h ? Object.values(h).map(parse) : []; });
  // currency rates for pairs not priced in dollars (GBPJPY, EURGBP...): without them their open P/L can't be shown
  try { await registry.ready(posBy.flat().map((p) => p.symbol)); } catch (e) { /* shown as unknown below */ }
  const bots = {};
  BOTS.forEach((b, i) => {
    const [bal, , closed, log] = rest.slice(4 * i, 4 * i + 4);
    const balance = bal == null ? startOf(b) : Number(bal);
    const positions = posBy[i];
    let floating = 0;
    const open = positions.map((p) => { const f = marks[p.id] != null ? floatOrNull(p, marks[p.id]) : null; floating += f || 0; return { ...p, mark: marks[p.id] ?? null, pnl: f }; })
      .sort((x, y) => Date.parse(y.opened_at) - Date.parse(x.opened_at));
    bots[b] = { balance: round(balance, 2), equity: round(balance + floating, 2), floating: round(floating, 2), open,
      closed: (closed || []).map(parse), log: (log || []).map(parse), stats: (stats && stats[b]) || null };
  });
  const m = model || null;
  // the model bot's own model since 7 Dec night (no weights to the page), before that the desk's model
  const ownModelOut = om && om.ready
    ? { own: true, ready: true, trained_at: om.trained_at, n: om.n, from: om.from, to: om.to, val_log_loss: om.val_log_loss, val_base_log_loss: om.val_base_log_loss, win_rate: om.win_rate, lab: ownmodel.LAB }
    : { own: true, ready: false, why: 'not trained yet: the first training runs with the next check', lab: ownmodel.LAB };
  const learners = {
    model: meta && meta.model_own ? ownModelOut : m ? { ready: !!m.ready, why: m.why || null, trained_at: m.trained_at,
      test: m.metrics ? { all: m.metrics.all_avg_r, picked: m.metrics.picked_avg_r, picked_n: m.metrics.picked_n, n: m.metrics.test } : null } : null,
    lp: brief ? { ready: !!brief.ready, why: brief.why || null, built_at: brief.built_at, picked: brief.picked, all: brief.all } : null,
  };
  const dollarOut = usd ? { ...usd, recent: undefined, names: Object.fromEntries(Object.entries(dollar.MARKETS).map(([k, m]) => [k, m.name])) } : null;
  const starts = { ...START, ...(meta && meta.model_own && meta.model_own.start ? { model: meta.model_own.start } : {}) };
  return { meta, snap: snap ? { ...snap, marks: undefined } : null, bots, learners, dollar: dollarOut, start_balance: START_BALANCE, starts, own_rule: own.BACKTEST, own_rule41: own.BACKTEST41 };
}

// "Why this trade?": one of a bot's own trades (chart reader, model bot) redrawn for the page
// (api/_lib/explaintrade.js). Trades from before the switch to own trades have no chart of their own.
async function explain({ bot, id, fetchChart, nowMs = Date.now() } = {}) {
  if (!BOTS.includes(bot) || !id) return { status: 404, error: 'no such trade' };
  const [h, closed, snap] = await Promise.all([db().hgetall(X.pos(bot)), db().lrange(X.closed(bot), 0, KEEP_CLOSED - 1), db().get(X.snap)]);
  const p = (h && h[id] ? parse(h[id]) : null) || (closed || []).map(parse).find((c) => c.id === id);
  if (!p) return { status: 404, error: 'no such trade' };
  if (!p.own) return { legacy: true, id: p.id, symbol: p.symbol, direction: p.direction, tf: p.tf, readings: p.ta || null, entry: p.entry, sl: p.sl, tp: p.tp,
    exit: p.exit ?? null, reason: p.reason || null, pnl: p.pnl ?? null, risk_amount: p.risk_amount, opened_at: p.opened_at, closed_at: p.closed_at || null };
  const mark = snap && snap.marks && snap.marks[p.id] != null ? snap.marks[p.id] : null;
  return explainTrade(p, { fetchChart, nowMs, mark: p.closed_at ? null : mark });
}

module.exports = { BOTS, CHART_READERS, START, START_BALANCE, MIN_EDGE, LP, X, edgeOf, dollarJudge, lpLimit, sizeFor, sizeCore, exitOf, run, state, explain };
