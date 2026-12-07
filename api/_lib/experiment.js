// The experiment (epical.art/trade/experiment): three test bots, each on its own $1,000 paper account,
// pick from the same Tradepedia signals the desk sees and trade them by themselves.
//   - "lp"    follows the learned points (api/_lib/rulebook.js weights, the guess stored on the card)
//   - "model" follows the model (api/_lib/learn.js, the chance stored on the card)
//   - "usd"   follows the US dollar (api/_lib/dollar.js, added 7 Dec): only gold, silver, Bitcoin and
//             Nasdaq 100 and WTI crude oil signals, and only when the dollar's move points the same way
//   - "ta"    the chart reader (api/_lib/chartread.js, added 7 Dec, $5,000): every signal, judged on its
//             own chart as it stood at activation: trend, candles, Elliott wave position, XM's spread
// lp and model take a signal when they expect a profit after XM's spread of at least MIN_EDGE of the risk.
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
const { INSTRUMENTS, spec, marginPerLot, pnl, round } = require('./instruments');
const { RULES, evaluate } = require('./risk');
const deskRules = require('./rules');
const paper = require('./paper');
const registry = require('./registry');
const tradepedia = require('./tradepedia');
const learn = require('./learn');
const dollar = require('./dollar');
const chartread = require('./chartread');

const BOTS = ['lp', 'model', 'usd', 'ta'];
const START_BALANCE = 1000;
const START = { lp: 1000, model: 1000, usd: 1000, ta: 5000 };   // the chart reader has $5,000 (user, 7 Dec)
const startOf = (b) => START[b] || START_BALANCE;
const LATE_BOTS = ['usd', 'ta'];                                  // added after the start: own start time
const MIN_EDGE = 0.15;             // expected profit after the spread, as a share of the risk (0.15 = $1.50 on $10)
const RISK_PCT = 1;                // the stop-loss loses 1% of the balance (lot steps: 0.8-1.2%)
const MAX_OPEN_RISK = 20;          // at most 20% of the balance at risk at once
const LOOKBACK_MS = 6 * 3600000;   // cards older than this are not picked up (missed runs catch up within it)
const DETAIL_AGE_MS = 4 * 60000;   // Tradepedia's record for open trades: at most 4 minutes old
const KEEP_CLOSED = 1000, KEEP_LOG = 400;
const ENDED = /stop|clos|expir|exit|cancel|invalid|target 3/i;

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

// The chart reader: the signal's own chart, candles closed before activation only (chartread.assess).
// det = Tradepedia's detail of the signal (candles on its timeframe); sp = XM's spread in price.
// Settings per market (chartread.TRAINED): gold, silver, Nasdaq, oil and Bitcoin trained on Yahoo history,
// other crypto on Binance history; everything else the starting rules.
function chartJudge(item, det, sp, cls = (INSTRUMENTS[item.broker_symbol] || {}).cls) {
  const sym = item.broker_symbol || (item.tp_raw && item.tp_raw.symbol);
  if (!det || !Array.isArray(det.candles) || !det.candles.length) return { none: "couldn't read the signal's chart" };
  const raw = item.tp_raw;
  const a = chartread.assess({ candles: det.candles, tfSec: det.tfSec, act: item._act, side: item.signal.direction,
    en: Number(raw.en), sl: Number(raw.s2), spread: sp, settings: chartread.settingsFor(cls, sym) });
  if (a.none) return { none: a.none };
  const tk = chartread.trainedKey(cls, sym);
  return { take: a.take, info: { ...a.info, score: a.score, ...(tk ? { trained: tk } : {}) }, why: a.why };
}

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
const floatOf = (p, mark) => {
  if (mark == null) return 0;
  const spread = (INSTRUMENTS[p.symbol] || {}).spread || 0;
  try { return pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mark : mark + spread); } catch (e) { return 0; }
};
// For the page: the open profit, or null when it can't be worked out (no currency rate), never a false $0.
const floatOrNull = (p, mark) => {
  const spread = (INSTRUMENTS[p.symbol] || {}).spread || 0;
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
  const raw = item.tp_raw, s = item.signal || {}, sym = item.broker_symbol;
  const inst = sym && INSTRUMENTS[sym];
  if (!inst) return { ok: false, why: 'the desk has no price details for this market' };
  const en = Number(raw.en), spread = inst.spread || 0, buy = s.direction === 'BUY';
  const fill = buy && spread > 0 ? Number((en + spread).toFixed(inst.digits ?? 5)) : en;
  let sp, margin;
  try { sp = spec(sym, en); margin = marginPerLot(sym, buy ? en + spread : en); } catch (e) { return { ok: false, why: 'the desk has no price details for this market' }; }
  const a = accountNow(acct, marks);
  const ctx = {
    signal: { symbol: s.symbol, direction: s.direction, entry: en, sl: Number(raw.s2), tp: s.tp != null ? Number(s.tp) : null,
      issuedAt: now, expiresAt: null, parseConfident: true },
    spec: sp, mappingConfident: true, quote: { bid: en, ask: en + spread, mid: en + spread / 2, time: now },
    equity: a.equity, freeMargin: a.freeMargin, marginPerLot: margin, openRisk: a.openRisk, dailyLoss: 0,
    isDuplicate: false, connected: true, now, killSwitch: false, fillAt: fill, driftAt: en,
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
    const accts = await loadAccounts();
    const stats = (await db().get(X.stats)) || {};
    for (const b of BOTS) stats[b] = { seen: 0, taken: 0, passed: 0, blocked: 0, no_score: 0, ...(b === 'usd' ? { other: 0 } : {}), ...(stats[b] || {}) };
    // The dollar reading (Yahoo, refreshed at most every 30 minutes; the page shows it too)
    let usdSnap = null;
    try { usdSnap = await (opts.dollarLoad || dollar.load)(); } catch (e) { usdSnap = null; }

    // 1. Tradepedia's record for every open trade (one read per signal, shared by both bots)
    const open = BOTS.flatMap((b) => accts[b].positions.map((p) => ({ b, p })));
    const det = await details(open.map((x) => x.p.uid), { fetchDetail });
    const marks = {};
    const events = [];
    for (const { b, p } of open) {
      const d = det.get(p.uid);
      if (!d) continue;
      const last = (d.candles || [])[d.candles.length - 1];
      if (last) marks[p.id] = last[4];
      const ex = exitOf(p, d, nowMs);
      if (ex) events.push({ t: ex.at, kind: 0, b, p, ex });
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
    // the signals' own charts, for the chart reader (one read per signal, shared cache with the desk)
    const cardDet = cards.length ? await details(cards.map((it) => it.tp_raw.uid), { fetchDetail, budgetMs: 60000 }) : new Map();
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
        const acct = accts[b];
        if (b === 'usd' && !dj.mk) { stats[b].other = (stats[b].other || 0) + 1; continue; }
        const cj = b === 'ta' ? chartJudge(it, cardDet.get(raw.uid), sp) : null;
        const j = b === 'usd' || b === 'ta' ? { edge: null } : edgeOf(b, it, sp);
        const riskUsd = round(accountNow(acct, marks).equity * RISK_PCT / 100, 2);
        const entry = { id: it.id, at: isoOf(it._act), sym: it.broker_symbol || raw.symbol, side: it.signal.direction, tf: raw.timeframe,
          edge: j.edge, risk_usd: riskUsd, ...(j.p != null ? { p: j.p } : {}), ...usdTag, ...(cj && cj.info ? { ta: cj.info } : {}) };
        stats[b].seen++;
        if (b === 'usd') {
          if (dj.none) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: dj.none }); continue; }
          if (!dj.take) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: dj.pass }); continue; }
        } else if (b === 'ta') {
          if (cj.none) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: cj.none }); continue; }
          if (!cj.take) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: cj.why }); continue; }
        } else {
          if (j.edge == null) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: j.why }); continue; }
          if (j.edge < MIN_EDGE) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed' }); continue; }
        }
        const size = sizeFor(acct, marks, it, now);
        if (!size.ok) { stats[b].blocked++; writes.logs[b].push({ ...entry, act: 'blocked', why: size.why }); continue; }
        const p = { id: it.id, symbol: it.broker_symbol, direction: it.signal.direction, volume: size.volume,
          entry: round(size.fill, (INSTRUMENTS[it.broker_symbol] || {}).digits ?? 5), sl: Number(raw.s2), tp: it.signal.tp != null ? Number(it.signal.tp) : null,
          target: it.signal.target || 't1', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(it._act), uid: raw.uid,
          tf: raw.timeframe, edge: j.edge, ...(j.p != null ? { p: j.p } : {}), ...(b === 'usd' && dj.info ? { usd: dj.info } : {}),
          ...(cj && cj.info ? { ta: cj.info, why: cj.why } : {}) };
        acct.positions.push(p);
        stats[b].taken++;
        writes.opens.push({ b, p });
        writes.logs[b].push({ ...entry, act: 'took', risk_usd: p.risk_amount, ...(cj ? { why: cj.why } : {}) });
      }
    }

    // 4. save (each close is decided once: HDEL says whether this run removed it)
    let closed = 0;
    for (const c of writes.closes) {
      if (!(await db().hdel(X.pos(c.b), c.id))) continue;
      await db().incrbyfloat(X.bal(c.b), c.profit);
      await db().lpush(X.closed(c.b), c.rec);
      closed++;
    }
    for (const b of BOTS) {
      const opens = writes.opens.filter((o) => o.b === b);
      if (opens.length) await db().hset(X.pos(b), Object.fromEntries(opens.map((o) => [o.p.id, o.p])));
      if (writes.closes.some((c) => c.b === b)) await db().ltrim(X.closed(b), 0, KEEP_CLOSED - 1);
      if (writes.logs[b].length) { await db().lpush(X.log(b), ...writes.logs[b]); await db().ltrim(X.log(b), 0, KEEP_LOG - 1); }
    }
    const judged = [...cards.map((c) => c.id), ...skip];
    if (judged.length) await db().zadd(X.done, ...judged.map((id) => ({ score: nowMs, member: id })));
    await db().zremrangebyscore(X.done, 0, nowMs - 3 * 86400000);
    if (cards.length) await db().set(X.stats, stats);
    const summary = { at: isoOf(nowMs), signals: cards.length, opened: writes.opens.length, closed, open_checked: det.size, open_total: open.length };
    await db().set(X.snap, { ...summary, marks });
    return summary;
  } finally {
    await db().del(X.lock);
  }
}

// ---- for the page ----------------------------------------------------------------------------
async function state({ closedN = 300, logN = 150 } = {}) {
  const [meta, snap, stats, model, brief, usd, ...rest] = await Promise.all([
    db().get(X.meta), db().get(X.snap), db().get(X.stats), db().get(K.mlModel), db().get(K.rulebookBrief), dollar.peek(),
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
  const learners = {
    model: m ? { ready: !!m.ready, why: m.why || null, trained_at: m.trained_at,
      test: m.metrics ? { all: m.metrics.all_avg_r, picked: m.metrics.picked_avg_r, picked_n: m.metrics.picked_n, n: m.metrics.test } : null } : null,
    lp: brief ? { ready: !!brief.ready, why: brief.why || null, built_at: brief.built_at, picked: brief.picked, all: brief.all } : null,
  };
  const dollarOut = usd ? { ...usd, recent: undefined, names: Object.fromEntries(Object.entries(dollar.MARKETS).map(([k, m]) => [k, m.name])) } : null;
  return { meta, snap: snap ? { ...snap, marks: undefined } : null, bots, learners, dollar: dollarOut, start_balance: START_BALANCE, starts: START, chart_rules: chartread.TRAINING };
}

module.exports = { BOTS, START, START_BALANCE, MIN_EDGE, X, edgeOf, dollarJudge, chartJudge, sizeFor, exitOf, run, state };
