// The experiment (epical.art/trade/experiment): three test bots, each on its own paper account.
// Removed 8 Dec night (user: "remove model bot and learning point bot"): "lp" (followed the learned points on the
// desk's Tradepedia signals) and "model" (its own model picked among wave setups). On the first run after, their open
// paper trades closed at the last price the experiment saw (meta.bots_removed); their exp:lp:* / exp:model:* records
// are kept as they are, nothing reads or writes them any more.
//   - "usd"   follows the US dollar (api/_lib/dollar.js, added 7 Dec); since 15 Dec its own hourly dollar rule only (no
//             Tradepedia signals, see TP_OFF). Before: it took gold, silver, Bitcoin and
//             Nasdaq 100 and WTI crude oil signals, and only when the dollar's move points the same way
//   - "ta"    the chart reader ($5,000, added 7 Dec): since the evening of 7 Dec it no longer looks at
//             Tradepedia at all. It finds its own trades (api/_lib/ownsignals.js): the textbook Elliott
//             rule on 1-hour and 4-hour charts of gold, silver, Nasdaq 100, WTI crude and Bitcoin, with
//             its own stop and target. Its last Tradepedia-based trades still close on Tradepedia's record.
//   - "ta41"  version 2 of the chart reader ($5,000, added 8 Dec; user: "2 versions, first version is to keep current 5,
//             second version includes all"): the same rule on all 41 markets of api/_lib/universe41.js; since the night
//             of 8 Dec (user: "make chart reader 41 reduced to a+ class") only the 20 graded A+ (own.V2), currencies read only.
//   - "sc"    the scalper ($5,000, added 10 Dec; user: "use best tuned version without xm spread"): the user's short-candle
//             reversal plan in the version the tuning study picked with NO spread paid, on 5-minute candles of the 41
//             markets (api/_lib/scalper.js). It paid no spread on purpose until 14 Dec; since then (user: "update all bots to ensure
//             xm spread is included") it pays XM's spread like every bot (with the spread the rule lost in every test).
//             REMOVED 14 Dec (user: "remove both scalper bots"): on the first run after, its open trades close at the last
//             price seen (meta.sc_removed); its exp:sc:* records are kept, nothing trades on them any more.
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
const xmspread = require('./xmspread');
const { RULES, evaluate } = require('./risk');
const deskRules = require('./rules');
const paper = require('./paper');
const registry = require('./registry');
const tradepedia = require('./tradepedia');
const dollar = require('./dollar');
const own = require('./ownsignals');
const hispread = require('./hispread');
const session = require('./session');   // 18 Dec: market sessions
const brake = require('./brake');   // 17 Dec (user): A+ V1 losing-streak brake   // 17 Dec (user): high-spread markets
const xmlive = require('./xmlive');
const scalper = require('./scalper');
const quota = require('./quota');
const pullback = require('./pullback');   // 23 Dec: Chart reader 5's second setup
const ask = require('./ask');
const NAMES_EXP = { ta: 'Chart reader 5', ta41: 'Chart reader A+', usd: 'Dollar bot' };
const chartread = require('./chartread');
const { explainTrade } = require('./explaintrade');

const BOTS = ['usd', 'ta', 'ta41'];
const evening = require('./evening');
const news = require('./news');
const family = require('./family');
const inverse = require('./inverse');
const REMOVED = ['lp', 'model'];                                   // removed 8 Dec night (see the top)
const REMOVED_SC = ['sc'];                                         // the scalper, removed 14 Dec (see the top)
// the dollar bot STOPPED 21 Dec (user, after the lab audit ml-lab/out/audit/dollar_audit.js: its rule did no better than random
// trades, profit factor 1.00 over 2 years and 0.95 on unseen months; its extra trades lost): on the first run after, its open
// trades close at the last price seen (meta.usd_stopped, reason 'bot stopped'); it judges no more candles; its account and
// history stay on the Dollar tab.
const STOPPED = ['usd'];
// Tradepedia off for every experiment bot (user 15 Dec: "make sure tradepedia doesnt influence any bots except tradepedia
// v1-v4"): the dollar bot no longer takes Tradepedia signals the dollar agrees with (step 2 is skipped). On the first run
// after, its open Tradepedia trades close at the last price seen (meta.usd_tp_off, reason 'Tradepedia removed').
const FOLLOWS_TP = [];                                             // experiment bots that may read Tradepedia signals: none
const TP_OFF = ['usd'];
const START_BALANCE = 1000;
const START = { lp: 1000, model: 5000, usd: 2000, ta: 2000, ta41: 2000, sc: scalper.START };   // the chart readers had $5,000 (user, 7 Dec); 18 Dec (user): every bot $2,000, history replayed from 14 Dec
const startOf = (b) => START[b] || START_BALANCE;
const LATE_BOTS = ['usd', 'ta', 'ta41'];                          // added after the start: own start time
const CHART_READERS = ['ta', 'ta41'];                             // version 1 (5 markets) and version 2 (all 41)
// Platinum (version 2): XM files XPTUSD under "Derivatives", which the desk's spec builder does not model. The experiment
// adds the spec in its own memory only (never written to inst:dyn), so the desk is unchanged.
if (!INSTRUMENTS.XPTUSD) register('XPTUSD', { cls: 'metal', digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 50, quote: 'USD', yahoo: 'PL=F', spread: 0.6 });
const RISK_PCT = 2;                // the stop-loss loses 2% of the balance (lot steps: 1.6-2.4%); 1% until 17 Dec (user: "for all bots do 2% risk")
const MAX_OPEN_RISK = 20;          // at most 20% of the balance at risk at once
const LOOKBACK_MS = 6 * 3600000;   // cards older than this are not picked up (missed runs catch up within it)
const DETAIL_AGE_MS = 4 * 60000;   // Tradepedia's record for open trades: at most 4 minutes old
const KEEP_CLOSED = 1000, KEEP_LOG = 400;
const ENDED = /stop|clos|expir|exit|cancel|invalid|target 3/i;
// The chart readers judge a candle 15-45 minutes after its close, once Yahoo's late futures prices
// (about 10 minutes behind) have filled it in (ownsignals.SETTLE_MS / FRESH_MS). The chart reader judged at
// 0-30 minutes until meta.ta_settle.from (7 Dec evening).

const X = {
  eve: 'exp:eve',                  // the UTC day of the last evening close (evening.js, 17 Dec)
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
  scSeen: 'exp:sc:seen',           // hash market -> start time (ms) of the last 5-minute candle the scalper judged
  scState: 'exp:sc:state',         // { run, pause, day, dayStart, dayPnl }: its losing run, pause and daily stop
  taPend: 'exp:ta:pb_pend',        // { orders, seen }: Chart reader 5's waiting pullback orders (23 Dec)
  quota: 'exp:quota',              // hash bot -> { day, own, extra }: today's trades for the daily target of 20 (quota.js)
  usdSeen: 'exp:usd:own_seen',     // hash market -> closing time (ms) of the last hourly candle the dollar bot judged itself
};

const RULES_X = { ...deskRules.riskRules(RULES, { riskPct: RISK_PCT, maxOpenRisk: MAX_OPEN_RISK }),
  maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
// the scalper: the plan's 0.5% per trade (its own daily stop is kept in exp:sc:state)
const RULES_SC = { ...deskRules.riskRules(RULES, { riskPct: scalper.RULE.riskPct, maxOpenRisk: MAX_OPEN_RISK }),
  maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
// the extra trades of the daily target (quota.js, user 10 Dec): 0.25% risk, any lot step between 0.1% and 0.5%
// the Trading assistant keeps 1% (it is not one of the bots; user 17 Dec: "for all bots do 2% risk")
const RULES_1PCT = { ...deskRules.riskRules(RULES, { riskPct: 1, maxOpenRisk: MAX_OPEN_RISK }), maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
// 23 Dec (client Amir: 1% standard, 2% at most; "a middle ground between best setups and number of trades"): Chart reader 5 V1 trades
// its own setups at 1% and the Superbot's 3x-candle pullbacks (pullback.js) at 0.5% instead of the daily target's extra trades,
// which lost 94% over 2 years after costs. The smallest lot may round a trade up, to 2% / 1% at most.
// Lab (ml-lab/out/audit/middle, $2,000, realistic costs): 6.7 trades a week, 2 years +153%, worst fall -17%; harsh costs +70% / -26%.
const RULES_TA = { ...RULES_1PCT, maxPct: 2 };
const PB_RISK = 0.5;
const RULES_PB = { ...deskRules.riskRules(RULES, { riskPct: PB_RISK, maxOpenRisk: MAX_OPEN_RISK }), maxPct: 1, maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
const NO_EXTRAS = ['ta'];
const isPb = (p) => !!(p.own && p.own.pb);   // a pullback trade: no 10 pm close and no close before news (as in the lab and the Superbot)
const RULES_EXTRA = { ...RULES_X, targetPct: quota.EXTRA_RISK.riskPct, minPct: quota.EXTRA_RISK.minPct, maxPct: quota.EXTRA_RISK.maxPct, nearest: true };
// the dollar bot's own hourly signal (10 Dec): 1.5 average candles of the hourly chart to the stop, then version 2's exit
// (trailing 1.5 average candles behind the best price from +1R, stop to break-even at +1R), 48 hourly candles at most
const USD_STOP_ATR = 1.5;
const USD_OWN = { GOLD: 'gold', SILVER: 'silver', NASDAQ: 'nasdaq', OIL: 'oil', BTC: 'btc' };

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const isoOf = (ms) => new Date(ms).toISOString();

// ---- the dollar bot ----------------------------------------------------------------------------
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

// The chart readers find their own trades: api/_lib/ownsignals.js (judged in run(), step 4).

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
// the scalper pays XM's spread since 14 Dec (user: "ensure xm spread is included"): the median XM quote of the market, or its
// share of the price; a buy fills one spread higher (sizeCore), a sell closes one spread higher (scClose)
const scSpread = (mk, price, dg) => { const a = own.ALL[mk] || {}; return a.spread != null ? a.spread : round((a.bp || 0) / 1e4 * price, dg); };
const scClose = (p, price) => (p.direction === 'SELL' && p.spread > 0 ? round(price + p.spread, (INSTRUMENTS[p.symbol] || {}).digits ?? 5) : price);
const spreadOfPos = (p) => (p.spread != null ? p.spread : (INSTRUMENTS[p.symbol] || {}).spread || 0);
const floatOf = (p, mark) => {
  if (mark == null) return 0;
  const spread = spreadOfPos(p);
  try { return pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mark : mark + spread); } catch (e) { return 0; }
};
// For the page: the open profit, or null when it can't be worked out (no currency rate), never a false $0.
const floatOrNull = (p, mark, live) => {
  const spread = p.direction === 'SELL' && live && live[p.symbol] != null ? live[p.symbol] : spreadOfPos(p);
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
function sizeCore(acct, marks, { sym, label, direction, en, sl, tp, spread: spreadIn, sellSpreadInRisk = true, rules = RULES_X }, now) {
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
  const d = evaluate(ctx, { approved: true, rules });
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
async function newCards(startedMs, nowMs, { done = X.done, lookbackMs = LOOKBACK_MS } = {}) {   // the versions (12 Dec) keep their own list
  const from = Math.max(startedMs, nowMs - lookbackMs);
  const ids = (await db().zrange(K.index, from, '+inf', { byScore: true })) || [];
  if (!ids.length) return { cards: [], skip: [] };
  const seen = (await db().zmscore(done, ids)) || [];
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
        rules: { risk_pct: RISK_PCT, max_open_risk: MAX_OPEN_RISK, target: 'desk target (t1)' } };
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
    // the books (user, 9 Dec: Wilder, Elliott Wave Principle, KG's videos): from this run version 1's new trades exit on
    // Wilder's Volatility System, version 2's lock in break-even at +1R (trades already open run on as they are)
    if (!meta.ta_books) { meta = { ...meta, ta_books: { from: isoOf(nowMs), v1: { exit: 'volatility', ...own.VOL }, v2: { breakEven: own.BE } } }; await db().set(X.meta, meta); }
    // the model bot and the learned-points bot are removed (user, 8 Dec night): on this first run after, their open paper
    // trades close at the last price the experiment saw (exp:snap marks; a sell pays one spread to close), and they stop
    let removedNow = null;
    for (const [flag, list, which, reason] of [['bots_removed', REMOVED], ['sc_removed', REMOVED_SC], ['usd_tp_off', TP_OFF, (p) => !p.own, 'Tradepedia removed'], ['usd_stopped', STOPPED, null, 'bot stopped']]) {
      if (meta[flag]) continue;
      const prev = (await db().get(X.snap)) || {}, pm = prev.marks || {}, out = {};
      for (const b of list) {
        const h = (await db().hgetall(X.pos(b))) || {};
        const ps = Object.values(h).map(parse).filter(which || (() => true));
        try { await registry.ready(ps.map((p) => p.symbol)); } catch (e) { /* priced as they can be */ }
        let bal = Number((await db().get(X.bal(b))) ?? startOf(b)), n = 0;
        for (const p of ps) {
          const inst = INSTRUMENTS[p.symbol] || {}, mark = pm[p.id] ?? p.entry;
          const price = p.direction === 'SELL' ? round(mark + (p.spread != null ? p.spread : inst.spread || 0), inst.digits ?? 5) : mark;
          let profit = 0;
          try { profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, price), 2); } catch (e) { profit = 0; }
          if (!(await db().hdel(X.pos(b), p.id))) continue;
          await db().incrbyfloat(X.bal(b), profit);
          bal = round(bal + profit, 2); n++;
          const risk = p.risk_amount > 0 ? p.risk_amount : null;
          await db().lpush(X.closed(b), { ...p, exit: price, pnl: profit, reason: reason || 'bot removed', r: risk ? round(profit / risk, 2) : null, closed_at: isoOf(nowMs), balance_after: bal });
        }
        out[b] = { closed: n, balance: bal };
      }
      meta = { ...meta, [flag]: { at: isoOf(nowMs), bots: list, ...out } };
      await db().set(X.meta, meta);
      if (flag !== 'usd_tp_off') removedNow = { ...(removedNow || {}), ...out };
    }
    if (!meta.ta_mid) { meta = { ...meta, ta_mid: { from: isoOf(nowMs), risk: 1, pullback: PB_RISK, extras: false } }; await db().set(X.meta, meta); }
    const accts = await loadAccounts();
    const newsEv = await require('./assistant').calendar(nowMs).catch(() => []);   // ForexFactory high impact (news.js, 17 Dec)
    // XM's live spread (user 15 Dec): new trades open with it, sells close with it, the page shows open profit with it
    const LS = await xmspread.load([...BOTS.flatMap((b) => accts[b].positions.map((p) => p.symbol)), ...Object.values(own.ALL).map((m) => m.symbol),
      ...Object.values(own.MARKETS).map((m) => m.symbol)], { nowMs, fetchPrices: opts.fetchPrices });
    for (const b of BOTS) xmspread.refreshSells(accts[b].positions, LS);
    const liveSp = (sym, fallback) => (LS[sym] != null ? LS[sym] : fallback);
    const followsTp = opts.followsTp || FOLLOWS_TP;   // tests of the old Tradepedia path pass ['usd']
    const stats = (await db().get(X.stats)) || {};
    if (taReset) delete stats.ta;
    for (const b of BOTS) stats[b] = { seen: 0, taken: 0, passed: 0, blocked: 0, no_score: 0, ...(b === 'usd' ? { other: 0 } : {}), ...(stats[b] || {}) };
    // the daily target (quota.js): today's trades per bot so far
    const qh = (await db().hgetall(X.quota)) || {};
    const Q = Object.fromEntries(BOTS.map((b) => [b, quota.fresh(qh[b] ? parse(qh[b]) : null, nowMs)]));
    const ownCands = { usd: [], ta: [], ta41: [] };       // near misses of this run, for the extra trades
    const invQ = [];                                      // rejected setups for the inverse accounts (17 Dec, inverse.js)
    // The dollar reading (Yahoo, refreshed at most every 30 minutes; the page shows it too)
    let usdSnap = null;
    try { usdSnap = await (opts.dollarLoad || dollar.load)(); } catch (e) { usdSnap = null; }

    // 1. Tradepedia's record for every open trade (one read per signal, shared by both bots)
    const open = BOTS.flatMap((b) => accts[b].positions.map((p) => ({ b, p })));   // the scalper: step 4b
    const tpOpen = open.filter((x) => !x.p.own), ownOpen = open.filter((x) => x.p.own);
    const det = await details(tpOpen.map((x) => x.p.uid), { fetchDetail });
    const marks = {};
    const events = [];
    // the chart reader's own trades: Yahoo prices (also what it reads for new trades, step 4)
    let ownPx = null;
    const trailMoves = [];
    const BRK = await brake.load(db, 'exp:brake', (b) => X.closed(b), brake.BOTS.filter((b) => BOTS.includes(b)));   // 17 Dec: losing streaks
    // version 2 reads the A+ markets (8 Dec night) plus any market where a trade is still open
    // Chart reader 5's pullback orders: the Superbot (versions.js, which runs after this) finds them and keeps them in xv:sb:pend;
    // each new one is copied here once and then followed on its own, so the 41 markets are not read twice.
    const pbKeep = (await db().get(X.taPend)) || {}, pb0 = JSON.stringify(pbKeep), pbOrd = { ...(pbKeep.orders || {}) }, pbSeen = { ...(pbKeep.seen || {}) };
    for (const [id, o] of Object.entries((await db().get('xv:sb:pend')) || {})) {
      if (pbSeen[id] || !own.ALL[o.mk] || !(o.big >= pullback.MULT) || o.t + pullback.HOUR < Date.parse(meta.ta_mid.from)) continue;
      pbSeen[id] = o.t; pbOrd[id] = o;
    }
    for (const [id, t] of Object.entries(pbSeen)) if (nowMs - t > 3 * 86400000) delete pbSeen[id];
    const ownMkts = { ...Object.fromEntries(Object.values(pbOrd).map((o) => [o.mk, own.ALL[o.mk]])), ...own.V2, ...Object.fromEntries(ownOpen.map((x) => [x.p.own.mk, own.ALL[x.p.own.mk]]).filter(([, m]) => m)) };
    try { ownPx = await own.load({ fetchChart: opts.fetchChart, nowMs, markets: ownMkts, fine: [...new Set(ownOpen.map((x) => x.p.own.mk))] }); } catch (e) { ownPx = null; }
    for (const { b, p } of ownOpen) {
      const px = ownPx && ownPx[p.own.mk];
      if (!px) continue;
      if (px.price != null) marks[p.id] = px.price;
      const w = own.walk(p, px, nowMs);
      if (w && w.exit) events.push({ t: w.exit.at, kind: 0, b, p, ex: w.exit });
      else if (w) {
        let moved = false;
        if ((p.own.trail || p.own.step) && w.sl != null && w.sl !== p.sl) { p.sl = w.sl; moved = true; }   // the trailing stop / step lock moved
        if (p.own.vol && (w.vstop ?? null) !== (p.own.vol.at ?? null)) { p.own.vol.at = w.vstop ?? null; moved = true; }   // the volatility exit moved
        if (moved) trailMoves.push({ b, p });
      }
    }
    for (const { b, p } of tpOpen) {
      const d = det.get(p.uid);
      if (!d) continue;
      const last = (d.candles || [])[d.candles.length - 1];
      if (last) marks[p.id] = last[4];
      const ex = exitOf(p, d, nowMs);
      if (ex) events.push({ t: ex.at, kind: 0, b, p, ex });
    }

    // 2. signals the desk saw since the last run
    const { cards, skip } = followsTp.length ? await newCards(Date.parse(meta.started_at), nowMs) : { cards: [], skip: [] };
    if (cards.length) { try { await registry.ready(cards.map((it) => it.broker_symbol).filter(Boolean)); } catch (e) { /* sized without */ } }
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
      const dj = dollarJudge(it, usdSnap);
      // what the dollar said, on every bot's record of a signal on its five markets (for later study)
      const usdTag = dj.info ? { usd: { ...dj.info, agrees: dj.info.side ? dj.info.side === it.signal.direction : null } } : {};
      for (const b of BOTS) {
        if (!followsTp.includes(b)) continue;   // no experiment bot follows Tradepedia since 15 Dec (chart readers since 7 Dec)
        const acct = accts[b];
        if (b === 'usd' && !dj.mk) { stats[b].other = (stats[b].other || 0) + 1; continue; }
        const j = { edge: null };
        const riskUsd = round(accountNow(acct, marks).equity * RISK_PCT / 100, 2);
        const entry = { id: it.id, at: isoOf(it._act), sym: it.broker_symbol || raw.symbol, side: it.signal.direction, tf: raw.timeframe,
          edge: j.edge, risk_usd: riskUsd, ...(j.p != null ? { p: j.p } : {}), ...usdTag };
        stats[b].seen++;
        if (dj.none) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: dj.none }); continue; }
        if (!dj.take) { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: dj.pass }); continue; }
        const size = sizeFor(acct, marks, it, now);
        if (!size.ok) { stats[b].blocked++; writes.logs[b].push({ ...entry, act: 'blocked', why: size.why }); continue; }
        const p = { id: it.id, symbol: it.broker_symbol, direction: it.signal.direction, volume: size.volume,
          entry: round(size.fill, (INSTRUMENTS[it.broker_symbol] || {}).digits ?? 5), sl: Number(raw.s2), tp: it.signal.tp != null ? Number(it.signal.tp) : null,
          target: it.signal.target || 't1', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(it._act), uid: raw.uid,
          tf: raw.timeframe, edge: j.edge, ...(j.p != null ? { p: j.p } : {}), ...(b === 'usd' && dj.info ? { usd: dj.info } : {}) };
        acct.positions.push(p);
        stats[b].taken++;
        if (quota.dayOf(it._act) === Q[b].day) Q[b].own++;
        writes.opens.push({ b, p });
        writes.logs[b].push({ ...entry, act: 'took', risk_usd: p.risk_amount, entry: p.entry });
      }
    }

    // 4. own trades (the chart readers): the newest closed 1-hour and 4-hour candle of each market,
    // judged once, right after it closes (one that closed over 30 minutes ago, e.g. after missed runs, is
    // too late to enter and is only marked as seen). They enter at the latest price.
    // a chart reader on one closed candle: version 1 ("ta", the five markets) or version 2 ("ta41", all 41, user 8 Dec).
    // Same rule, own account; version 2 pays XM's spread as a share of the price on the markets version 1 does not trade.
    const judgeOwn = async (b, mk, m, tfName, tf, cand, px) => {
      const acct = accts[b], id = `${b === 'ta' ? 'own' : 'o41'}-${mk}-${tfName}-${cand.t}`, off = px.off || 0;
      const riskUsd = round(accountNow(acct, marks).equity * (b === 'ta' ? 1 : RISK_PCT) / 100, 2);
      const jd0 = cand.none ? { none: cand.none } : own.judge(cand.window);
      const jd = jd0.take ? own.topDown(jd0, cand.window, px.hourly, cand.t, off) : jd0;
      const entry = { id, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: jd.side || null, tf: tfName, edge: null, risk_usd: riskUsd, ...(jd.info ? { ta: jd.info } : {}) };
      stats[b].seen++;
      if (jd.none) { stats[b].no_score++; writes.logs[b].push({ ...entry, act: 'no-score', why: jd.none }); return; }
      if (!jd.take && jd.side && !(b === 'ta41' && own.skip41(m.group)))   // inverse accounts (17 Dec, versions.js opens them)
        invQ.push({ parent: b, mk, tf, tfName, t: cand.t, price: px.price, side: jd.side, stop: jd.stop ?? null, atr: jd.atr || chartread.atr(cand.window), why: jd.why, off: off || 0 });
      let why = jd.take ? null : jd.why;
      if (!why && b === 'ta41') why = own.skip41(m.group);                // the fix (8 Dec evening): no currencies
      if (!why && acct.positions.some((p) => p.own && p.own.mk === mk && p.own.tf === tf && !p.extra && !isPb(p))) why = `a trade on the ${m.name} ${tfName} chart is still open`;
      if (!why) why = own.recheck(jd, px.price);
      if (!why && news.NO_ENTRY.includes(b)) why = news.blockWhy(mk, newsEv, nowMs, own.ALL);   // ForexFactory (17 Dec): A+ V1
      if (!why) why = session.blockWhy(mk, nowMs, b);   // market sessions (18 Dec)
      // a setup it skips is a candidate for the daily target's extra trades (quota.js)
      const candidate = () => { const n = own.near(jd, cand.window, px.hourly, cand.t, off, px.price); if (n) ownCands[b].push({ ...n, b, mk, m, tfName, tf, t: cand.t, px, id: `${id}-x`, entry }); };
      const pass = (w) => { stats[b].passed++; writes.logs[b].push({ ...entry, act: 'passed', why: w }); candidate(); };
      if (why) return pass(why);
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: px.price }); if (r && r.symbol) sym = r.symbol; } catch (e) { /* sizeCore says so */ }
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
      const spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * px.price, dg));
      why = own.spreadCheck(jd, px.price, spread);                        // the fix (8 Dec evening): spread <= 10% of the stop
      if (why) return pass(why);
      const braked = BRK[b] != null && brake.on(BRK[b]);   // 17 Dec: after 3 losses in a row, 1% until a win
      const size = sizeCore(acct, marks, { sym, label: m.name, direction: jd.side, en: px.price, sl: jd.stop, tp: jd.target, spread, sellSpreadInRisk: false, ...(b === 'ta' ? { rules: RULES_TA } : braked ? { rules: RULES_1PCT } : {}) }, now);
      if (!size.ok) { stats[b].blocked++; writes.logs[b].push({ ...entry, act: 'blocked', why: size.why }); candidate(); return; }
      const p = { id, symbol: sym, market: m.name, direction: jd.side, volume: size.volume, entry: round(size.fill, dg),
        sl: round(jd.stop, dg), tp: null, target: b === 'ta' ? 'volatility' : 'trailing', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(nowMs),
        tf: tfName, spread, edge: null, own: { mk, yahoo: m.yahoo, tf, candle: isoOf(cand.t), wave: jd.wave, ...(off ? { off } : {}),
          // the books (9 Dec): version 1 exits on Wilder's Volatility System, version 2 trails with a break-even lock
          ...(b === 'ta' ? { vol: { ...own.VOL, sl0: round(jd.stop, dg), at: null } }
            : { trail: { ...own.TRAIL, atr: Number(jd.atr.toPrecision(8)), sl0: round(jd.stop, dg), be: true } }), step: true },   // step lock from +2R (16 Dec)
        ta: jd.info, why: jd.why, ...(jd.levels ? { levels: jd.levels } : {}) };
      acct.positions.push(p);
      marks[p.id] = px.price;
      stats[b].taken++;
      Q[b].own++;
      writes.opens.push({ b, p });
      writes.logs[b].push({ ...entry, act: 'took', risk_usd: p.risk_amount, why: jd.why, stop: p.sl, target: p.tp, entry: p.entry });
    };
    // the dollar bot's own signal (10 Dec, user: "dollar bot ... make it take 20 a day"): at each closed hourly candle of gold,
    // silver, the Nasdaq 100, WTI crude and Bitcoin, the dollar's 24-hour move as of the candle's close (dollar.leanAt). When
    // the link is clear and the dollar moved (its rule), a trade at 1% risk; otherwise the way the dollar points is a
    // candidate for the extra trades (score = the move it points to, in %). Stop 1.5 average candles; version 2's exit.
    const usdTrade = (mk, m, cand, px, side, atr, { extra = false, why, rules = RULES_X, dry = false } = {}) => {
      const acct = accts.usd, dg = (INSTRUMENTS[m.symbol] || {}).digits ?? 5, s = side === 'BUY' ? 1 : -1;
      const fw = family.blockWhy('usd', acct.positions, mk, side);   // linked markets (17 Dec): one per family and direction
      if (fw) return { why: fw };
      { const sw = session.blockWhy(mk, nowMs, 'usd'); if (sw) return { why: sw }; }   // market sessions (18 Dec)
      { const hw = hispread.entryWhy(liveSp(m.symbol, m.spread), atr); if (hw) return { why: hw }; }   // 17 Dec: high-spread market
      const stop = px.price - s * USD_STOP_ATR * atr, id = `usd-${mk}-H1-${cand.t}${extra ? '-x' : ''}`;
      const size = sizeCore(acct, marks, { sym: m.symbol, label: m.name, direction: side, en: px.price, sl: stop, tp: null, spread: liveSp(m.symbol, m.spread), sellSpreadInRisk: false, rules }, now);
      if (!size.ok) return { why: size.why };
      const p = { id, symbol: m.symbol, market: m.name, direction: side, volume: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
        target: 'trailing', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: 'H1', spread: liveSp(m.symbol, m.spread), edge: null,
        own: { mk, yahoo: m.yahoo, tf: 60, candle: isoOf(cand.t), trail: { ...own.TRAIL, atr: Number(atr.toPrecision(8)), sl0: round(stop, dg), be: true } },
        why, ...(extra ? { extra: true } : {}) };
      if (dry) return { p };
      acct.positions.push(p);
      marks[p.id] = px.price;
      writes.opens.push({ b: 'usd', p });
      return { p };
    };
    const judgeUsd = (mk, cand, px) => {
      const m = own.MARKETS[mk], key = USD_OWN[mk], acct = accts.usd, id = `usd-${mk}-H1-${cand.t}`;
      const riskUsd = round(accountNow(acct, marks).equity * RISK_PCT / 100, 2);
      const L = usdSnap ? dollar.leanAt(usdSnap, key, cand.t) : null;
      const info = L ? { mk: key, side: L.side, points: L.points, usd24: L.usd24, r30: L.r30 } : null;
      const entry = { id, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: L && L.side, tf: 'H1', edge: null, risk_usd: riskUsd, own_signal: true, ...(info ? { usd: info } : {}) };
      stats.usd.seen++;
      if (!L || cand.none) { stats.usd.no_score++; writes.logs.usd.push({ ...entry, act: 'no-score', why: !L ? 'the dollar prices could not be read' : cand.none }); return; }
      const atr = chartread.atr(cand.window);
      const lean = L.points ? (L.points > 0 ? 'BUY' : 'SELL') : null;
      const candidate = () => { if (lean && atr > 0) ownCands.usd.push({ b: 'usd', mk, m, t: cand.t, px, cand, side: lean, atr, score: Math.abs(L.points), closeUsd: ask.closeUsd(L),
        why: `extra trade (near miss): the dollar's move points ${lean === 'BUY' ? 'up' : 'down'} for ${m.name} (${L.points > 0 ? '+' : ''}${L.points}%), but ${L.why || 'the rule did not take it'}`, entry }); };
      let why = L.side ? null : L.why;
      if (!L.side && lean && atr > 0) invQ.push({ parent: 'usd', mk, tf: 60, tfName: 'H1', t: cand.t, price: px.price, side: lean, stop: null, atr, why: L.why || "the dollar's lean was too weak", off: px.off || 0, kind: 'usd' });   // inverse (17 Dec)
      if (!why && !(atr > 0)) why = 'the candles have no range';
      if (!why && acct.positions.some((p) => p.own && p.own.mk === mk && !p.extra)) why = `a trade on ${m.name} is still open`;
      if (why) { stats.usd.passed++; writes.logs.usd.push({ ...entry, act: 'passed', why }); candidate(); return; }
      const r = usdTrade(mk, m, cand, px, L.side, atr, { why: `the dollar's 24-hour move (${L.usd24 > 0 ? '+' : ''}${L.usd24}%) points ${L.side === 'BUY' ? 'up' : 'down'} for ${m.name} (link ${L.r30})` });
      if (!r.p) { stats.usd.blocked++; writes.logs.usd.push({ ...entry, act: 'blocked', why: r.why }); candidate(); return; }
      stats.usd.taken++;
      Q.usd.own++;
      writes.logs.usd.push({ ...entry, act: 'took', risk_usd: r.p.risk_amount, why: r.p.why, stop: r.p.sl, entry: r.p.entry });
    };
    // an extra trade for a chart reader (quota.js): the candle's near miss, 0.25% risk, the bot's own exit
    const ownExtra = async (c, { rules = RULES_EXTRA, dry = false } = {}) => {
      const { b, mk, m, tfName, tf, px } = c, acct = accts[b], off = px.off || 0;
      if (acct.positions.some((p) => p.id === c.id)) return { why: 'already open' };
      { const sw = session.blockWhy(mk, nowMs, b); if (sw) return { why: sw }; }   // market sessions (18 Dec)
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: px.price }); if (r && r.symbol) sym = r.symbol; } catch (e) { /* sizeCore says so */ }
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
      const spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * px.price, dg));
      const sd = Math.abs(px.price - c.stop);
      { const w = quota.spreadWhy(spread, sd); if (w) return { why: w }; }
      { const hw = hispread.entryWhy(spread, c.atr); if (hw) return { why: hw }; }   // 17 Dec: high-spread market
      const size = sizeCore(acct, marks, { sym, label: m.name, direction: c.side, en: px.price, sl: c.stop, tp: null, spread, sellSpreadInRisk: false, rules }, now);
      if (!size.ok) return { why: size.why };
      const p = { id: c.id, symbol: sym, market: m.name, direction: c.side, volume: size.volume, entry: round(size.fill, dg),
        sl: round(c.stop, dg), tp: null, target: b === 'ta' ? 'volatility' : 'trailing', risk_amount: round(size.riskAmount, 2), opened_at: isoOf(nowMs),
        tf: tfName, spread, edge: null, extra: true, own: { mk, yahoo: m.yahoo, tf, candle: isoOf(c.t), ...(off ? { off } : {}),
          ...(b === 'ta' ? { vol: { ...own.VOL, sl0: round(c.stop, dg), at: null } }
            : { trail: { ...own.TRAIL, atr: Number(c.atr.toPrecision(8)), sl0: round(c.stop, dg), be: true } }), step: true }, why: c.why };
      if (dry) return { p };
      acct.positions.push(p);
      marks[p.id] = px.price;
      writes.opens.push({ b, p });
      return { p };
    };
    const [ownSeen, ownSeen41, usdSeen] = (await Promise.all([db().hgetall(X.ownSeen), db().hgetall(X.ownSeen41), db().hgetall(X.usdSeen)])).map((h) => h || {});
    const ownSeenW = {}, ownSeen41W = {}, usdSeenW = {};
    let usdChecked = 0;
    let ownChecked = 0, own41Checked = 0;
    // version 1's five first, in their usual order, then the rest of the 41
    for (const mk of [...Object.keys(own.MARKETS), ...Object.keys(own.V2).filter((k) => !own.MARKETS[k])]) {
      const px = ownPx && ownPx[mk], v1 = !!own.MARKETS[mk];
      if (!px) continue;
      for (const [tfName, tf] of Object.entries(own.TFS)) {
        const cand = own.latestCandle(px.hourly, tf, nowMs, px.off || 0);
        if (!cand) continue;
        const sk = `${mk}:${tfName}`;
        if (!xmlive.ready(cand, px, nowMs, own.SETTLE_MS)) continue;   // not complete at Yahoo yet (and not finished with XM's prices): the next run
        if (v1 && Number(ownSeen[sk] || 0) < cand.t) {
          ownSeenW[sk] = cand.t;
          if (nowMs - cand.t <= own.FRESH_MS) { ownChecked++; await judgeOwn('ta', mk, own.MARKETS[mk], tfName, tf, cand, px); }
        }
        if (own.V2[mk] && Number(ownSeen41[sk] || 0) < cand.t) {
          ownSeen41W[sk] = cand.t;
          if (nowMs - cand.t <= own.FRESH_MS) { own41Checked++; await judgeOwn('ta41', mk, own.ALL[mk], tfName, tf, cand, px); }
        }
        if (USD_OWN[mk] && !STOPPED.includes('usd') && tfName === 'H1' && Number(usdSeen[mk] || 0) < cand.t) {
          usdSeenW[mk] = cand.t;
          if (nowMs - cand.t <= own.FRESH_MS) { usdChecked++; judgeUsd(mk, cand, px); }
        }
      }
    }
    // 4a0. Chart reader 5's pullback orders (23 Dec): filled as XM fills a limit (pullback.fillOf), 0.5% risk, Chart reader 5's exit
    for (const [id, o] of Object.entries(pbOrd).sort((x, y) => x[1].t - y[1].t)) {
      if (!pbOrd[id]) continue;
      const px = ownPx && ownPx[o.mk], m = own.ALL[o.mk], acct = accts.ta;
      if (!px) { if (nowMs > o.until + 6 * 3600000) delete pbOrd[id]; continue; }
      const entry = { id: `own-P-${o.mk}-${o.t}`, at: isoOf(o.t + pullback.HOUR), sym: m.symbol, market: m.name, side: o.side, tf: 'H1', edge: null, pb: true };
      const no = (act, why) => { writes.logs.ta.push({ ...entry, act, why }); };
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: o.limit }); if (r && r.symbol) sym = r.symbol; } catch (e) { /* sizeCore says so */ }
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5, spread = liveSp(sym, m.spread != null ? m.spread : round(m.bp / 1e4 * o.limit, dg));
      const f = pullback.fillOf(o, pullback.clean(px.hourly), nowMs, spread);
      if (!f) continue;
      delete pbOrd[id];
      if (f.expired) { no('passed', 'the price did not come back to the limit level within 12 hours: order cancelled'); continue; }
      const { t: ft, price, stopped } = f.fill, at = Math.min(ft + pullback.HOUR, nowMs);
      if (acct.positions.some((p) => isPb(p) && p.own.mk === o.mk)) { no('passed', `the order filled, but a pullback trade on ${m.name} is still open`); continue; }
      { const sw = session.blockWhy(o.mk, ft, 'ta'); if (sw) { no('passed', sw); continue; } }
      if (!(o.s * (price - o.stop) > 0.2 * o.atr)) { no('passed', 'the order filled too close to the stop (under 0.2 of a normal candle)'); continue; }
      const size = sizeCore(acct, marks, { sym, label: m.name, direction: o.side, en: price, sl: o.stop, tp: null, spread, sellSpreadInRisk: false, rules: RULES_PB }, now);
      if (!size.ok) { stats.ta.blocked++; no('blocked', size.why); continue; }
      const why = `${o.why}; filled at ${round(price, dg)}`, off = px.off || 0;
      // opened_at = the end of the hour it filled in: the exit is walked from the next hourly bar
      const p = { id: entry.id, symbol: sym, market: m.name, direction: o.side, volume: size.volume, entry: round(size.fill, dg), sl: round(o.stop, dg), tp: null, target: 'volatility',
        risk_amount: round(size.riskAmount, 2), opened_at: isoOf(at), tf: 'H1', spread, edge: null, why,
        own: { mk: o.mk, yahoo: m.yahoo, tf: 60, candle: isoOf(o.t + pullback.HOUR), ...(off ? { off } : {}), vol: { ...own.VOL, sl0: round(o.stop, dg), at: null, atr: Number(o.atr.toPrecision(8)) }, step: true,
          pb: { big: o.big, limit: round(o.limit, dg), hi: round(o.h, dg), lo: round(o.l, dg), open: round(o.o, dg) } } };
      stats.ta.taken++; Q.ta.own++;
      writes.logs.ta.push({ ...entry, act: 'took', risk_usd: p.risk_amount, why, stop: p.sl, entry: p.entry });
      if (stopped) {   // the hour it filled in also reached the stop: booked at once, never saved as open
        const exit = o.s < 0 ? round(o.stop + spread, dg) : round(o.stop, dg), profit = round(pnl(sym, o.side, p.volume, p.entry, exit), 2);
        acct.balance = round(acct.balance + profit, 2);
        writes.closes.push({ b: 'ta', id: p.id, profit, fresh: true, rec: { ...p, exit, pnl: profit, reason: 'stop-loss', r: round(profit / p.risk_amount, 2), closed_at: isoOf(at), balance_after: acct.balance } });
        continue;
      }
      acct.positions.push(p);
      if (px.price != null) marks[p.id] = px.price;
      writes.opens.push({ b: 'ta', p });
    }

    // 4a. the daily target (quota.js): a bot behind schedule takes the best near misses of this run as extra trades
    // (not Chart reader 5 since 23 Dec: NO_EXTRAS)
    const extraTaken = {};
    for (const b of ['ta', 'ta41', 'usd'].filter((x) => !NO_EXTRAS.includes(x))) {
      let want = quota.need(Q[b].own + Q[b].extra, nowMs), shown = 0;
      for (const c of quota.rank(ownCands[b])) {
        if (want <= 0) break;
        if (b === 'ta41' && quota.heldWhy(accts[b].positions.map((p) => ({ ...p, x: p.own })), c.mk, c.side)) continue;   // A+ V1 (29 Dec): one trade per market and direction, as A+ V2
        if (news.NO_ENTRY.includes(b) && news.blockWhy(c.mk, newsEv, nowMs, own.ALL)) continue;   // ForexFactory (17 Dec)
        const r = b === 'usd' ? usdTrade(c.mk, c.m, c.cand, c.px, c.side, c.atr, { extra: true, why: c.why, rules: RULES_EXTRA }) : await ownExtra(c);
        const entry = { ...c.entry, id: `${c.entry.id}-x`, side: c.side, extra: true, score: c.score };
        if (!r.p) { if (shown++ < 3) writes.logs[b].push({ ...entry, act: 'extra-blocked', why: r.why }); continue; }
        Q[b].extra++; want--; extraTaken[b] = (extraTaken[b] || 0) + 1;
        writes.logs[b].push({ ...entry, act: 'took-extra', risk_usd: r.p.risk_amount, why: c.why, stop: r.p.sl, entry: r.p.entry });
      }
    }

    // 4a2. close calls (user 13 Dec: "if they are not confident then give me a mobile notification"): the best near miss that
    // just missed the rule is asked on the phone; yes = the bot's normal 1% risk (ask.js). Not the scalper.
    const asked = {};
    if (!opts.noAsk) for (const b of ['ta', 'ta41', 'usd']) {
      const kind = b === 'usd' ? 'usd' : 'chart';
      const idOf = (c) => (b === 'usd' ? `usd-${c.mk}-H1-${c.cand.t}` : String(c.id).replace(/-x$/, ''));
      const c = quota.rank(ownCands[b]).find((x) => ask.closeCall(x, kind) && !accts[b].positions.some((p) => p.id === `${idOf(x)}-x` || p.id === `${idOf(x)}-a`));
      if (!c) continue;
      if (news.NO_ENTRY.includes(b) && news.blockWhy(c.mk, newsEv, nowMs, own.ALL)) continue;   // ForexFactory (17 Dec)
      try {
        if (!(await ask.allowed(b, c.m.name, c.side, nowMs))) continue;
        const r = b === 'usd' ? usdTrade(c.mk, c.m, c.cand, c.px, c.side, c.atr, { why: c.why, dry: true }) : await ownExtra({ ...c, id: `${idOf(c)}-a` }, { rules: b === 'ta' ? RULES_TA : RULES_X, dry: true });
        if (!r.p) continue;
        const { extra, ...p0 } = r.p; void extra;
        const p = { ...p0, id: `${idOf(c)}-a`, asked: true, why: (c.why || '').replace(/^extra trade \(near miss[^)]*\): /, '') };
        const q = await ask.create({ engine: 'exp', setup: `${c.m.name}|${c.side}|${b === 'usd' ? c.cand.t : c.t}|${b === 'usd' ? 'H1' : c.tfName}`, bot: b, botName: NAMES_EXP[b], market: c.m.name, side: c.side, entry: p.entry, stop: p.sl, why: p.why, p,
          keys: { pos: X.pos(b), log: X.log(b), lock: X.lock } }, nowMs, opts.askSend ? { send: opts.askSend } : {});
        writes.logs[b].push({ ...(c.entry || {}), id: p.id, side: c.side, act: 'asked', why: `close call, asked you on your phone (${q.sent && q.sent.sent ? 'sent' : 'no phone has alerts on'}): ${p.why}` });
        asked[b] = q.id;
      } catch (err) { console.error('[trade-exp] ask', b, err.message); }
    }

    // 4a. evening close (user 17 Dec, all bots): at the first run from 17:00 UTC (10 pm PKT) the trades in profit close at the
    // current price (a sell pays the spread, as floatOf counts it); losing trades keep their stops. Once a day (exp:eve).
    const eveDay = evening.dayDue(nowMs);
    if (eveDay != null && Number(await db().get(X.eve)) !== eveDay) {
      for (const b of BOTS) {
        const acct = accts[b];
        const g = evening.greens(acct.positions.filter((p) => !isPb(p)), (p) => (marks[p.id] == null ? null : floatOf(p, marks[p.id])));
        let sum = 0, nClose = 0, nBe = 0;
        for (const p of g) {
          const mk = marks[p.id], exit = p.direction === 'BUY' ? mk : round(mk + spreadOfPos(p), 8);
          let profit = 0;
          try { profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, exit), 2); } catch (err) { continue; }
          if (evening.SOFT.includes(b) && evening.softPlan(profit, p.risk_amount) === 'be') {   // 17 Dec: under +1R -> break-even, rides on
            const s = p.direction === 'BUY' ? 1 : -1, be = evening.beLevel(p);
            if (s * (be - p.sl) > 1e-12) { const from = p.sl; p.sl = Number(be.toPrecision(10)); p.own = { ...(p.own || {}), hs: hispread.addFloor((p.own || {}).hs, p.sl, s, isoOf(nowMs), { eve: true }) };
              if (!trailMoves.some((t) => t.p === p)) trailMoves.push({ b, p }); nBe++;
              writes.logs[b].push({ id: `${p.id}-evebe-${eveDay}`, at: isoOf(nowMs), act: 'moved', market: p.market, why: `${evening.BE_REASON}: stop ${from} -> ${p.sl}` }); }
            continue;
          }
          nClose++;
          acct.positions.splice(acct.positions.indexOf(p), 1);
          acct.balance = round(acct.balance + profit, 2); sum += profit;
          const risk = p.risk_amount > 0 ? p.risk_amount : null;
          writes.closes.push({ b, id: p.id, profit, rec: { ...p, exit, pnl: profit, reason: evening.REASON, r: risk ? round(profit / risk, 2) : null, closed_at: isoOf(nowMs), balance_after: acct.balance } });
          delete marks[p.id];
        }
        if (nClose) writes.logs[b].push({ id: `${b}-eve-${eveDay}`, at: isoOf(nowMs), act: 'evening', market: 'Trades in profit',
          why: `evening close at 10 pm PKT: ${nClose} trade${nClose === 1 ? '' : 's'} in profit closed (${sum >= 0 ? '+' : '-'}$${Math.abs(round(sum, 2)).toFixed(2)})${nBe ? `; ${nBe} under +1R moved to break-even` : ''}; losing trades keep their stops` });
      }
      await db().set(X.eve, eveDay, { ex: 3 * 86400 });
    }

    // 4a3. ForexFactory (17 Dec, news.js): Chart reader 5 V1 and Dollar V1 close their trades in profit shortly before a
    // high-impact release for the market's currency; losing trades keep their stops.
    for (const b of BOTS.filter((x) => news.CLOSE.includes(x))) {
      const acct = accts[b];
      for (const p of [...acct.positions]) {
        if (isPb(p)) continue;
        const mkKey = (p.own || p.x || {}).mk, e = news.soon(mkKey, newsEv, nowMs, own.ALL), mk = marks[p.id];
        if (!e || mk == null || !(floatOf(p, mk) > 0)) continue;
        const exit = p.direction === 'BUY' ? mk : round(mk + spreadOfPos(p), 8);
        let profit = 0;
        try { profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, exit), 2); } catch (err) { continue; }
        acct.positions.splice(acct.positions.indexOf(p), 1);
        acct.balance = round(acct.balance + profit, 2);
        const risk = p.risk_amount > 0 ? p.risk_amount : null;
        writes.closes.push({ b, id: p.id, profit, rec: { ...p, exit, pnl: profit, reason: news.REASON, r: risk ? round(profit / risk, 2) : null, closed_at: isoOf(nowMs), balance_after: acct.balance } });
        delete marks[p.id];
        writes.logs[b].push({ id: `${p.id}-news`, at: isoOf(nowMs), market: p.market, side: p.direction, act: 'news',
          why: `closed in profit (+$${profit.toFixed(2)}) before ${news.label(e)} at ${new Date(e.t).toISOString().slice(11, 16)} UTC (ForexFactory, high impact)` });
      }
    }

    // 4a4. high-spread markets (user 17 Dec, hispread.js): once clearly in profit, stop to break-even + spread, then 1 candle behind
    for (const b of BOTS) {
      for (const p of accts[b].positions) {
        const sl = hispread.guard(p, marks[p.id], LS[p.symbol]);
        if (sl == null) continue;
        const from = p.sl;
        p.sl = sl; p.own = { ...(p.own || {}), hs: { at: isoOf(nowMs), sl, from: (((p.x || p.own || {}).hs || {}).from ?? from), spread: LS[p.symbol] } };
        if (!trailMoves.some((t) => t.p === p)) trailMoves.push({ b, p });
        writes.logs[b].push({ id: `${p.id}-hs-${nowMs}`, at: isoOf(nowMs), act: 'moved', market: p.market,
          why: `high spread (XM ${LS[p.symbol]}): stop tightened from ${from} to ${sl} to protect the profit` });
      }
    }

    // inverse accounts (17 Dec): hand the V1 bots' rejected setups to versions.js, which runs next
    // 18 Dec: no inverse accounts left (all removed to save Vercel CPU), so nothing is queued
    if (invQ.length && Object.values(inverse.PARENT).some((ib) => require('./versions').BOTS.includes(ib))) { try { await db().rpush(inverse.QUEUE, ...invQ); await db().expire(inverse.QUEUE, 7200); } catch (err) { console.error('[trade-exp] inverse queue', err.message); } }

    // 4b. the scalper (10 Dec) was removed 14 Dec (REMOVED_SC); scalpStep below is no longer called
    const sc = null;

    // 5. save (each close is decided once: HDEL says whether this run removed it)
    let closed = 0;
    for (const c of writes.closes) {
      if (!(await db().hdel(X.pos(c.b), c.id)) && !c.fresh) continue;
      await db().incrbyfloat(X.bal(c.b), c.profit);
      await db().lpush(X.closed(c.b), c.rec);
      closed++;
    }
    { const upd = {}; for (const b of Object.keys(BRK)) { const n = brake.step(BRK[b], writes.closes.filter((c) => c.b === b).map((c) => c.rec)); upd[b] = n; } try { await brake.save(db, 'exp:brake', upd); } catch (err) { console.error('[trade-exp] brake', err.message); } }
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
    { const pb1 = { orders: pbOrd, seen: pbSeen }; if (JSON.stringify(pb1) !== pb0) await db().set(X.taPend, pb1); }
    if (Object.keys(ownSeenW).length) await db().hset(X.ownSeen, ownSeenW);
    if (Object.keys(ownSeen41W).length) await db().hset(X.ownSeen41, ownSeen41W);
    if (Object.keys(usdSeenW).length) await db().hset(X.usdSeen, usdSeenW);
    await db().hset(X.quota, Object.fromEntries(BOTS.map((b) => [b, Q[b]])));
    if (cards.length || ownChecked || own41Checked || usdChecked || taReset || (sc && sc.checked)) await db().set(X.stats, stats);
    const summary = { at: isoOf(nowMs), signals: cards.length, opened: writes.opens.length, closed, open_checked: det.size + ownOpen.length, open_total: open.length,
      own_checked: ownChecked, own41_checked: own41Checked, usd_checked: usdChecked, extra: extraTaken,
      quota: Object.fromEntries(BOTS.map((b) => [b, Q[b].own + Q[b].extra])), own_prices: ownPx ? Object.keys(ownPx).filter((k) => ownPx[k]).length : 0, ...(sc ? { scalper: sc } : {}), ...(removedNow ? { removed: removedNow } : {}) };
    await db().set(X.snap, { ...summary, marks, spreads: Object.fromEntries(Object.entries(LS).filter(([k]) => BOTS.some((b) => accts[b].positions.some((p) => p.symbol === k)))) });
    return summary;
  } finally {
    await db().del(X.lock);
  }
}

// ---- the scalper (10 Dec) ---------------------------------------------------------------------------------------
// One run: closes of its open trades and new setups on the 5-minute candles that closed since the last run (15 minutes
// after their close, Yahoo is late), in time order, under the plan's account rules. Entries are at the next candle's
// open, as a bot watching live would have filled; XM's spread is paid since 14 Dec (scSpread, scClose).
async function scalpStep({ acct, marks, stats, writes, now, nowMs, fetchChart, Q = null }) {
  const R = scalper.RULE, M5 = scalper.M5;
  const [px, seen0, st0] = await Promise.all([scalper.load({ fetchChart, nowMs }), db().hgetall(X.scSeen), db().get(X.scState)]);
  const seen = seen0 || {}, st = { run: 0, pause: 0, day: null, dayStart: null, dayPnl: 0, ...(st0 || {}) };
  const ev = [], seenW = {}, cands = [];
  let checked = 0;
  // open trades: where they end on the candles so far
  for (const p of acct.positions) {
    const d = px[p.sc && p.sc.mk];
    if (!d) continue;
    marks[p.id] = d.price;
    const ex = scalper.exitOf(p, d.k);
    if (ex && ex.at <= nowMs) ev.push({ t: ex.at, kind: 0, p, ex });
  }
  // new candles: judged once each, 15 minutes after they close, while the next candle (the entry) is there
  for (const [mk, d] of Object.entries(px)) {
    if (!d) continue;
    const k = d.k, ind = scalper.indicators(k), last = Number(seen[mk] || 0);
    let newest = last;
    for (let i = 0; i + 1 < k.length; i++) {
      const t = k[i][0];
      if (t <= last || t + M5 > nowMs - scalper.SETTLE_MS) continue;
      newest = Math.max(newest, t);
      if (t + M5 < nowMs - scalper.CATCHUP_MS) continue;        // too old to enter (missed runs): only marked as seen
      checked++;
      const j = scalper.judge(k, ind, i) || scalper.judgeB(k, ind, i);   // 11 Dec: the colour fade as a second rule
      if (j) ev.push({ t: j.entryAt, kind: 1, mk, j, k });
      else if (Q) { const n = scalper.near(k, ind, i); if (n) cands.push({ mk, j: n, k, score: n.score, t: n.entryAt }); }
    }
    if (newest > last) seenW[mk] = newest;
  }
  ev.sort((a, b) => a.t - b.t || a.kind - b.kind);
  const dayOf = (t) => {
    const d = Math.floor(t / 86400000);
    if (st.day !== d) { st.day = d; st.dayStart = round(acct.balance, 2); st.dayPnl = 0; }
  };
  let opened = 0, closed = 0;
  for (let q = 0; q < ev.length; q++) {
    const e = ev[q];
    dayOf(e.t);
    if (e.kind === 0) {
      const at = acct.positions.findIndex((x) => x.id === e.p.id);
      if (at < 0) continue;
      acct.positions.splice(at, 1);
      let profit = 0;
      const xp = scClose(e.p, e.ex.price);
      try { profit = round(pnl(e.p.symbol, e.p.direction, e.p.volume, e.p.entry, xp), 2); } catch (err) { continue; }
      acct.balance = round(acct.balance + profit, 2);
      st.dayPnl = round(st.dayPnl + profit, 2);
      if (profit < 0) { st.run++; if (st.run >= R.lossRun) { st.pause = e.ex.at + R.pauseMin * 60000; st.run = 0; } } else st.run = 0;
      writes.closes.push({ b: 'sc', id: e.p.id, profit, rec: { ...e.p, exit: xp, pnl: profit, reason: e.ex.reason,
        r: e.p.risk_amount > 0 ? round(profit / e.p.risk_amount, 2) : null, closed_at: isoOf(e.ex.at), balance_after: acct.balance } });
      delete marks[e.p.id];
      closed++;
      continue;
    }
    const { mk, j, k } = e, m = scalper.MARKETS[mk], id = `sc-${mk}-${k[j.i][0]}`;
    const entry = { id, at: isoOf(k[j.i][0] + M5), sym: m.symbol, market: m.name, side: j.side, tf: 'M5', edge: null,
      risk_usd: round(accountNow(acct, marks).equity * R.riskPct / 100, 2) };
    const pass = (why) => { stats.passed++; writes.logs.sc.push({ ...entry, act: 'passed', why }); };
    if (acct.positions.some((p) => p.sc && p.sc.mk === mk)) { pass(`a trade on ${m.name} is still open`); continue; }
    if (e.t < st.pause) { pass('paused for 15 minutes after 4 losing trades in a row'); continue; }
    if (st.dayStart != null && st.dayPnl <= -R.dayLossPct / 100 * st.dayStart) { pass(`today's trades lost ${R.dayLossPct}% of the day's starting balance: no new trade until tomorrow (UTC)`); continue; }
    let sym = m.symbol;
    try { const r = await registry.ensure(m.symbol, { ref: j.en }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
    const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
    const spread = scSpread(mk, j.en, dg);   // XM's spread (user 14 Dec: every bot pays it; the scalper paid none before)
    const size = sizeCore(acct, marks, { sym, label: m.name, direction: j.side, en: j.en, sl: j.sl, tp: j.tp, spread, sellSpreadInRisk: false, rules: RULES_SC }, now);
    if (!size.ok) { stats.blocked++; writes.logs.sc.push({ ...entry, act: 'blocked', why: size.why }); continue; }
    const p = { id, symbol: sym, market: m.name, direction: j.side, volume: size.volume, entry: round(size.fill, dg), sl: round(j.sl, dg), tp: j.tp == null ? null : round(j.tp, dg),
      target: j.exit === 'dav' ? 'day average' : j.exit === 'colour' ? 'after 6 candles' : '1 ATR', exit: j.exit, ...(j.rule ? { rule: j.rule } : {}), risk_amount: round(size.riskAmount, 2), opened_at: isoOf(j.entryAt), tf: 'M5', spread, edge: null,
      sc: { mk, yahoo: m.yahoo, c1: isoOf(k[j.i][0]), atr: Number(j.atr.toPrecision(8)) }, why: j.why };
    acct.positions.push(p);
    marks[p.id] = px[mk].price;
    stats.taken++;
    opened++;
    if (Q && quota.dayOf(j.entryAt) === Q.day) Q.own++;
    writes.opens.push({ b: 'sc', p });
    writes.logs.sc.push({ ...entry, act: 'took', risk_usd: p.risk_amount, why: j.why, stop: p.sl, target: p.tp, entry: p.entry });
    const ex = scalper.exitOf(p, k);
    if (ex && ex.at <= nowMs) {                                     // it already ended on the candles we have: in its place
      const ce = { t: ex.at, kind: 0, p, ex };
      let at = q + 1;
      while (at < ev.length && (ev[at].t < ce.t || (ev[at].t === ce.t && ev[at].kind === 0))) at++;
      ev.splice(at, 0, ce);
    }
  }
  // the daily target (quota.js): behind schedule, the best near misses of this run as extra trades (0.25% risk). The 4-loss
  // pause does not stop them; the day's -3% stop does.
  let extra = 0;
  if (Q) {
    let want = quota.need(Q.own + Q.extra, nowMs), shown = 0;
    dayOf(nowMs);
    const stopped = st.dayStart != null && st.dayPnl <= -R.dayLossPct / 100 * st.dayStart;
    for (const c of quota.rank(cands)) {
      if (want <= 0 || stopped) break;
      const { mk, j, k } = c, m = scalper.MARKETS[mk], id = `sc-${mk}-${k[j.i][0]}-x`;
      if (acct.positions.some((p) => p.sc && p.sc.mk === mk)) continue;
      const entry = { id, at: isoOf(k[j.i][0] + M5), sym: m.symbol, market: m.name, side: j.side, tf: 'M5', edge: null, extra: true, score: j.score,
        risk_usd: round(accountNow(acct, marks).equity * quota.EXTRA_RISK.riskPct / 100, 2) };
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: j.en }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeCore says so */ }
      const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
      const spread = scSpread(mk, j.en, dg);
      const size = sizeCore(acct, marks, { sym, label: m.name, direction: j.side, en: j.en, sl: j.sl, tp: j.tp, spread, sellSpreadInRisk: false, rules: { ...RULES_EXTRA, maxOpenRiskPct: MAX_OPEN_RISK } }, now);
      if (!size.ok) { if (shown++ < 3) writes.logs.sc.push({ ...entry, act: 'extra-blocked', why: size.why }); continue; }
      const p = { id, symbol: sym, market: m.name, direction: j.side, volume: size.volume, entry: round(size.fill, dg), sl: round(j.sl, dg), tp: round(j.tp, dg),
        target: j.exit === 'dav' ? 'day average' : '1 ATR', exit: j.exit, risk_amount: round(size.riskAmount, 2), opened_at: isoOf(j.entryAt), tf: 'M5', spread, edge: null,
        extra: true, sc: { mk, yahoo: m.yahoo, c1: isoOf(k[j.i][0]), atr: Number(j.atr.toPrecision(8)) }, why: j.why };
      acct.positions.push(p);
      marks[p.id] = px[mk].price;
      writes.opens.push({ b: 'sc', p });
      writes.logs.sc.push({ ...entry, act: 'took-extra', risk_usd: p.risk_amount, why: j.why, stop: p.sl, target: p.tp, entry: p.entry });
      Q.extra++; want--; extra++;
      const ex = scalper.exitOf(p, k);
      if (ex && ex.at <= nowMs) {                                   // it already ended on the candles we have
        acct.positions.splice(acct.positions.indexOf(p), 1);
        let profit = 0;
        const xp = scClose(p, ex.price);
        try { profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, xp), 2); } catch (err) { profit = 0; }
        acct.balance = round(acct.balance + profit, 2);
        st.dayPnl = round(st.dayPnl + profit, 2);
        writes.closes.push({ b: 'sc', id: p.id, profit, rec: { ...p, exit: xp, pnl: profit, reason: ex.reason,
          r: p.risk_amount > 0 ? round(profit / p.risk_amount, 2) : null, closed_at: isoOf(ex.at), balance_after: acct.balance } });
        delete marks[p.id];
        closed++;
      }
    }
  }
  dayOf(nowMs);
  stats.seen += checked;
  // a trade opened and closed in this run must not be saved as open
  const closedIds = new Set(writes.closes.filter((c) => c.b === 'sc').map((c) => c.id));
  for (let q = writes.opens.length - 1; q >= 0; q--) {
    const o = writes.opens[q];
    if (o.b === 'sc' && closedIds.has(o.p.id)) {
      writes.opens.splice(q, 1);
      const c = writes.closes.find((x) => x.b === 'sc' && x.id === o.p.id);
      c.fresh = true;                                               // never saved as open: no HDEL to wait for
    }
  }
  await db().set(X.scState, st);
  if (Object.keys(seenW).length) await db().hset(X.scSeen, seenW);
  return { checked, opened, extra, closed, markets: Object.values(px).filter(Boolean).length };
}

// ---- for the page ----------------------------------------------------------------------------
async function state({ closedN = 300, logN = 150 } = {}) {
  const [meta, snap, stats, usd, scState, qh, ...rest] = await Promise.all([
    db().get(X.meta), db().get(X.snap), db().get(X.stats), dollar.peek(), db().get(X.scState), db().hgetall(X.quota),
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
    const open = positions.map((p) => { const f = marks[p.id] != null ? floatOrNull(p, marks[p.id], snap && snap.spreads) : null; floating += f || 0; return { ...p, mark: marks[p.id] ?? null, pnl: f }; })
      .sort((x, y) => Date.parse(y.opened_at) - Date.parse(x.opened_at));
    const closedL = (closed || []).map(parse);
    bots[b] = { balance: round(balance, 2), equity: round(balance + floating, 2), floating: round(floating, 2), open,
      closed: closedL, log: (log || []).map(parse), stats: (stats && stats[b]) || null };
    // the chart readers without the spread (user, 10 Dec: "show me chart reader 5 and chart reader a+ results without
    // spreads"): the same trades, with what XM's spread cost each one given back (a buy filled one spread higher, a sell
    // closed one spread higher)
    if (CHART_READERS.includes(b)) {
      let cost = 0, n = 0, openCost = 0;
      const costOf = (p) => { const sp = spreadOfPos(p); if (!(sp > 0)) return 0; try { return Math.abs(pnl(p.symbol, 'BUY', p.volume, p.entry, p.entry + sp)); } catch (e) { return 0; } };
      for (const c of closedL) { cost += costOf(c); n++; }
      for (const p of open) openCost += costOf(p);
      bots[b].nospread = { cost: round(cost, 2), closed: n, balance: round(balance + cost, 2), open_cost: round(openCost, 2) };
    }
  });
  const dollarOut = usd ? { ...usd, recent: undefined, names: Object.fromEntries(Object.entries(dollar.MARKETS).map(([k, m]) => [k, m.name])) } : null;
  const starts = Object.fromEntries(BOTS.map((b) => [b, startOf(b)]));
  return { meta, snap: snap ? { ...snap, marks: undefined } : null, bots, dollar: dollarOut, start_balance: START_BALANCE, starts, own_rule: own.BACKTEST, own_rule41: own.BACKTEST41, books: own.BOOKS,
    scalper: { study: scalper.STUDY, rule: scalper.RULE, state: scState || null },
    // the daily target (quota.js): today's trades per bot, the rule
    quota: { daily: quota.DAILY, close_utc: '20:30', extra_risk_pct: quota.EXTRA_RISK.riskPct, today: quota.dayOf(Date.now()),
      bots: Object.fromEntries(BOTS.filter((b) => !NO_EXTRAS.includes(b)).map((b) => { const r = quota.fresh(qh && qh[b] ? parse(qh[b]) : null, Date.now()); return [b, { own: r.own, extra: r.extra, due: quota.due(Date.now()) }]; })) } };
}

// "Why this trade?": one of a chart reader's own trades redrawn for the page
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

module.exports = { NO_EXTRAS, RULES_TA, RULES_PB, STOPPED, RULES_1PCT, floatOrNull, FOLLOWS_TP, BOTS, REMOVED, REMOVED_SC, CHART_READERS, START, START_BALANCE, X, dollarJudge, sizeFor, sizeCore, accountNow, exitOf, details, newCards, run, state, explain };
