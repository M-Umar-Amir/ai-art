// /api/trade — backend for epical.art/trade (approve/deny desk).
// Runs fully in the cloud: signals are sized against the 1-2% rule book and
// approvals fill on the internal $1,000 paper account. The 15-minute job lives
// in api/trade-poll.mjs.
//   TRADE_APPROVER_KEY  phone/browser: state, decide, signal, close, scan, kill, view, chart,
//                       insights, settings, retrain, harvest, relabel, profile
//   TRADE_AGENT_TOKEN   MT5 Expert Advisor: ea-sync, ea-report, sb-mirror (Superbot mirror EA)  (older PC agent: sync, report)
const crypto = require('crypto');
const { metric, waitUntil } = require('@vercel/functions');
const { K, db, getItem, putItem, newId, expireIfLate, recentItems, validId } = require('./_lib/store');
const engine = require('./_lib/engine');
const paper = require('./_lib/paper');
const market = require('./_lib/market');
const registry = require('./_lib/registry');
const tradepedia = require('./_lib/tradepedia');
const learn = require('./_lib/learn');
const rulebook = require('./_lib/rulebook');
const settings = require('./_lib/settings');
const rules = require('./_lib/rules');
const lessons = require('./_lib/lessons');
const views = require('./_lib/views');
const ask = require('./_lib/ask');
const { INSTRUMENTS } = require('./_lib/instruments');
const { RULES } = require('./_lib/risk');

function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function role(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  const token = m && m[1].trim();
  if (sameSecret(token, process.env.TRADE_APPROVER_KEY)) return 'approver';
  if (sameSecret(token, process.env.TRADE_AGENT_TOKEN)) return 'agent';
  return null;
}

function body(req) {
  let b = req.body;
  if (!b || typeof b === 'string') { try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; } }
  return b;
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : NaN);
const modelSummary = (m) => (m ? { trained_at: m.trained_at, target: m.target, n: m.n, rows: m.rows, ready: m.ready,
  why: m.why, metrics: m.metrics, factors: m.factors } : null);

// ---- approver ---------------------------------------------------------------
// New Tradepedia activations and closes between the 15-minute runs (at most once a minute),
// run after the reply so neither the page nor the MT5 EA waits for it.
// 25 Dec: off while the desk is removed (runall.DESK_REMOVED, 15 Dec). It had kept collecting Tradepedia's signals with
// nothing left to trim them: ml:rows grew from 2,500 to 71,087 rows and filled Upstash.
const { DESK_REMOVED } = require('./_lib/runall');
const quickPollLater = () => { if (!DESK_REMOVED) waitUntil(engine.quickPoll().catch((e) => console.error('quick poll', e.message))); };

// The kill switches (api/_lib/views.js) with how far each market has moved the view's way since it
// was set. Prices are kept a minute, so an open page costs at most one price check per view a minute.
const viewPx = new Map();
async function viewPrice(sym) {
  const hit = viewPx.get(sym);
  if (hit && Date.now() - hit.at < 60000) return hit.price;
  const price = await Promise.race([engine.priceNow(sym).catch(() => null), new Promise((r) => setTimeout(() => r(null), 3000))]);
  viewPx.set(sym, { at: Date.now(), price });
  return price;
}
async function viewsState() {
  const [active, log] = await Promise.all([views.list({ priceOf: viewPrice }), views.history(40)]);
  const live = await Promise.all(active.map(async (v, i) => {
    if (i >= 8) return v;
    const p = await viewPrice(v.symbol);
    return { ...v, now_price: p, move: views.moveOf(v, p) };
  }));
  return { active: live, log, durations: views.DURATIONS };
}

// Upstash bandwidth (13 Dec 2026, Upstash email: 8 GB of the 10 GB monthly transfer used): the signal profile (~36 KB)
// changes only when Tradepedia's profile is switched, so the page's state reads it at most every 10 minutes per instance.
let profileMemo = null;
async function profileCached() {
  if (profileMemo && Date.now() - profileMemo.t < 10 * 60000) return profileMemo.v;
  const v = await db().get(tradepedia.PROFILE_KEY);
  profileMemo = { t: Date.now(), v };
  return v;
}

async function state(res) {
  quickPollLater();
  await engine.manageThrottled();
  const [items, account, closed, misc, viewsNow] = await Promise.all([
    recentItems(80), paper.snapshot(), db().lrange(K.closed, 0, 99),
    db().mget(K.kill, K.scan, K.agent, K.settings, K.mlModel, K.eaStatus, K.mlHarvest, K.inbox, K.rulebookBrief),
    viewsState().catch(() => null)]);
  const [kill, lastscan, agent, st, model, ea, harvest, inbox, book] = misc || [];
  const profile = await profileCached();
  res.status(200).json({ now: new Date().toISOString(), mode: 'paper', kill: !!kill, lastscan: lastscan || null,
    rules: { min: RULES.minPct, max: RULES.maxPct, window: RULES.approvalWindowMinutes, daily: RULES.maxDailyLossPct },
    settings: settings.clean(st), profile: slimProfile(profile), model: modelSummary(model), rulebook: book || null,
    mt5: { status: ea || null, queued: (inbox && inbox.orders || []).length },
    harvest: harvest ? { done: harvest.done, oldest: harvest.oldest, queued: (harvest.queue || []).length, added: harvest.added } : null,
    account, closed: closed || [], items: items.map(slim), agent: agent || null,
    views: viewsNow, markets: Object.keys(INSTRUMENTS).sort() });
}

// A profile like "ALL INSTRUMENTS" lists 1,500 symbols: the page only needs a sample and the count.
function slimProfile(p) {
  if (!p) return null;
  const { main, keys, ...rest } = p;
  return { ...rest, symbols: (p.symbols || []).slice(0, 40), symbols_count: (p.symbols || []).length };
}

const utc = (s) => { const t = tradepedia.serverToUtc(s); return t ? new Date(t).toISOString() : null; };
// The signal's own dates, as Tradepedia's page lists them (ISO, UTC).
function tpDates(r) {
  return { inception: Date.parse(r.signalInceptionDate || '') ? new Date(Date.parse(r.signalInceptionDate)).toISOString() : null,
    activation: utc(r.activationDate), t1: utc(r.reachedT1Date), t2: utc(r.reachedT2Date), t3: utc(r.reachedT3Date),
    stop: utc(r.reachedStopDate), exit: utc(r.reachedEarlyExitDate) };
}

// Cards do not need the full Tradepedia record.
function slim(i) {
  if (!i.tp_raw) return i;
  const r = i.tp_raw;
  return { ...i, tp_raw: undefined, tp: { score: r.score, timeframe: r.timeframe, name: r.name, strategy: r.fullStrategy,
    type: r.fullType, pattern: r.fullPattern, status: r.currentStatus, t1: r.t1, t2: r.t2, t3: r.t3, dates: tpDates(r) } };
}

async function decide(res, b) {
  const decision = b.decision === 'approve' ? 'approved' : b.decision === 'deny' ? 'denied' : null;
  if (!decision) return res.status(400).json({ error: 'decision must be approve or deny' });
  const item = await getItem(b.id);
  if (!item) return res.status(404).json({ error: 'no such signal' });
  if (expireIfLate(item, Date.now())) {
    await putItem(item);
    return res.status(409).json({ error: 'the approval window has closed', item: slim(item) });
  }
  if (item.status !== 'pending') return res.status(409).json({ error: `already ${item.status}`, item: slim(item) });
  if (decision === 'denied') {
    Object.assign(item, { status: 'denied', status_at: new Date().toISOString(), decided_at: new Date().toISOString() });
    await putItem(item);
    metric('trade.decisions', 1, { outcome: 'denied' });
    return res.status(200).json({ ok: true, item: slim(item) });
  }
  const out = await engine.approve(item);
  if (out.conflict) return res.status(409).json({ error: out.conflict });
  metric('trade.decisions', 1, { outcome: out.item.status });
  res.status(200).json({ ok: true, item: slim(out.item) });
}

async function newSignal(res, b) {
  const symbol = String(b.symbol || '').trim().toUpperCase();
  const direction = String(b.direction || '').toUpperCase();
  const [entry, sl, tp] = [num(b.entry), num(b.sl), num(b.tp)];
  if (!/^[A-Z0-9/._ -]{3,20}$/.test(symbol)) return res.status(400).json({ error: 'symbol looks wrong' });
  if (!['BUY', 'SELL'].includes(direction)) return res.status(400).json({ error: 'direction must be BUY or SELL' });
  if ([entry, sl, tp].some((v) => Number.isNaN(v) || (v !== null && v <= 0))) {
    return res.status(400).json({ error: 'prices must be positive numbers' });
  }
  const now = new Date();
  const item = { id: newId(now), source: 'manual', created_at: now.toISOString(), status: 'received',
    signal: { symbol, direction, entry, sl, tp, note: String(b.note || '').slice(0, 200) } };
  const done = await engine.assess(item);
  metric('trade.signals', 1, { outcome: done.status, source: 'manual' });
  res.status(200).json({ ok: true, item: slim(done) });
}

// Re-open a trade the user closed by hand: GET shows the fresh plan, POST places it.
async function reopenPlan(res, q) {
  if (!validId(q.id)) return res.status(400).json({ error: 'bad id' });
  const plan = await engine.reopenPlan(q.id, q.target);
  if (plan.error) return res.status(404).json({ error: plan.error });
  res.status(200).json(plan);
}
async function reopenTrade(res, b) {
  if (!validId(b.id)) return res.status(400).json({ error: 'bad id' });
  const out = await engine.reopen(b.id, b.target, typeof b.seen_rr === 'number' ? b.seen_rr : null);
  if (out.error) return res.status(409).json(out);
  res.status(200).json({ ok: true, item: slim(out.item), plan: out.plan });
}

async function closeTrade(res, b) {
  if (!validId(b.id)) return res.status(400).json({ error: 'bad id' });
  const rec = await engine.closePosition(b.id);
  if (!rec) return res.status(404).json({ error: 'position is not open' });
  res.status(200).json({ ok: true, closed: rec });
}

// Reset the paper account (client email: "Reset Tradepedia to $1000 on 12-12-2026"; user: "Close all, archive", "tradepedia
// reset ok"). Closes every open trade at its last price (and on MT5, through the usual close), keeps the old history under
// paper:archive:<day>, then starts a clean $1,000. The learning data (ml:*) is not touched. Once a day at most.
async function paperReset(res, b) {
  if (b.confirm !== 'RESET-1000') return res.status(400).json({ error: 'confirm with RESET-1000' });
  const day = new Date().toISOString().slice(0, 10), arch = `paper:archive:${day}`;
  if (await db().get(arch)) return res.status(409).json({ error: `already reset today (${arch})` });
  // its own lock (trade:managelock is a once-a-minute throttle, held most of the time); a trade the regular check closes at the
  // same moment cannot be closed twice (paper.close: HDEL decides who wins)
  if (!(await db().set('paper:resetlock', 1, { nx: true, ex: 120 }))) return res.status(429).json({ error: 'a reset is already running' });
  try {
    const open = await paper.positions();
    // every trade needs a price first: nothing changes unless all of them can close
    const quotes = {};
    for (const p of open) {
      let q = null;
      try { q = await market.quote(p.symbol, p.uid ? { uid: p.uid } : {}); } catch (e) { /* next */ }
      if (!(q && q.bid > 0 && q.ask > 0)) { try { q = await market.quote(p.symbol); } catch (e) { q = null; } }
      if (!(q && q.bid > 0 && q.ask > 0)) return res.status(503).json({ error: `no price for ${p.symbol}; nothing was changed` });
      quotes[p.id] = q;
    }
    const before = await paper.snapshot();
    const closed = [];
    for (const p of open) {
      const q = quotes[p.id];
      const rec = await paper.close(p, p.direction === 'BUY' ? q.bid : q.ask, 'closed at the reset to $1,000');
      if (rec) closed.push(rec);
    }
    await engine.mirrorCloses(closed);
    const [meta, balance, history] = await Promise.all([db().get(K.meta), db().get(K.balance), db().lrange(K.closed, 0, 499)]);
    await db().set(arch, { archived_at: new Date().toISOString(), balance_before_closes: before.balance, equity_before: before.equity,
      balance_after_closes: Number(balance), meta, closed: history || [] });
    await db().del(K.closed);
    await db().set(K.balance, paper.START_BALANCE);
    await db().set(K.meta, { start_balance: paper.START_BALANCE, currency: 'USD', created_at: new Date().toISOString(), reset_from: arch,
      previous: { start_balance: (meta && meta.start_balance) || paper.START_BALANCE, created_at: meta && meta.created_at, final_balance: Number(balance) } });
    metric('trade.paper_reset', 1, { closed: String(closed.length) });
    res.status(200).json({ ok: true, archive: arch, closed: closed.map((c) => ({ id: c.id, symbol: c.symbol, direction: c.direction, exit: c.exit, pnl: c.pnl })),
      balance_before: before.balance, equity_before: before.equity, balance_after_closes: Number(balance), history_archived: (history || []).length, balance_now: paper.START_BALANCE });
  } finally { await db().del('paper:resetlock'); }
}

async function scanNow(res) {
  const lock = await db().set('trade:manualscan', 1, { nx: true, ex: 120 });
  if (!lock) return res.status(429).json({ error: 'a check ran less than 2 minutes ago' });
  const summary = DESK_REMOVED ? { skipped: 'desk removed', created: [] } : await engine.hourly({ manual: true });   // 25 Dec: no collecting by hand either
  res.status(200).json({ ok: true, summary });
}

// Kill switch per market: { symbol, side: 'BUY' | 'SELL' | null (clear), hours: 4|24|168|0, close }
async function setViewOp(res, b) {
  const side = b.side === 'BUY' || b.side === 'SELL' ? b.side : null;
  const out = await engine.setView({ symbol: b.symbol, side, hours: Number(b.hours), closeOpposite: !!b.close });
  if (out.error) return res.status(400).json(out);
  metric('trade.view', 1, { outcome: side ? side.toLowerCase() : 'clear', closed: String((out.closed || []).length) });
  res.status(200).json({ ok: true, ...out, views: await viewsState().catch(() => null) });
}

async function setKill(res, b) {
  if (b.on) await db().set(K.kill, new Date().toISOString());
  else await db().del(K.kill);
  metric('trade.kill_switch', 1, { outcome: b.on ? 'on' : 'off' });
  res.status(200).json({ ok: true, kill: !!b.on });
}

// Candles + levels + fill/exit for one card, open position or closed trade.
async function chart(res, q) {
  const id = String(q.id || '');
  if (!validId(id)) return res.status(400).json({ error: 'bad id' });
  const [item, open, closed] = await Promise.all([getItem(id), paper.positions(), paper.closedTrades(500)]);
  const pos = open.find((p) => p.id === id) || null;
  const done = closed.find((c) => c.id === id) || null;
  const trade = pos || done;
  if (!item && !trade) return res.status(404).json({ error: 'not found' });
  const sig = (item && item.signal) || {};
  const uid = (item && engine.uidOf(item)) || (trade && trade.uid) || null;
  const symbol = (trade && trade.symbol) || (item && item.broker_symbol) || sig.symbol;
  const t0 = Date.parse((trade && trade.opened_at) || (item && item.created_at));
  let data;
  try {
    if (uid) data = await market.candles(symbol, { uid });
    else {
      await registry.ready([symbol]);
      if (!INSTRUMENTS[symbol]) return res.status(404).json({ error: `${symbol}: no price feed` });
      data = await market.candles(symbol, { interval: Date.now() - t0 > 4 * 86400000 ? '60m' : undefined });
    }
  } catch (err) { return res.status(502).json({ error: `price data unavailable: ${err.message}`.slice(0, 160) }); }
  const start = t0 - 50 * data.tfSec * 1000;
  let candles = data.candles.filter((c) => c.t >= start);
  if (candles.length < 40) candles = data.candles.slice(-150);
  const raw = (item && item.tp_raw) || data.raw || {};
  res.setHeader('Cache-Control', 'private, max-age=20');
  res.status(200).json({
    id, symbol, direction: sig.direction || (trade && trade.direction), tf: data.tf, feed: data.feed,
    digits: (INSTRUMENTS[symbol] && INSTRUMENTS[symbol].digits) || null,
    candles: candles.map((c) => [Math.floor(c.t / 1000), c.o, c.h, c.l, c.c]),
    levels: { entry: sig.entry ?? (trade && trade.entry) ?? null, sl: (trade && trade.sl) ?? sig.sl ?? null,
      tp: (trade && trade.tp) ?? sig.tp ?? null, t1: raw.t1 ?? null, t2: raw.t2 ?? null, t3: raw.t3 ?? null },
    // the trade opens at Tradepedia's activation date (not its inception date) and closes at its close date
    signal_at: (raw.activationDate && utc(raw.activationDate)) || (item ? item.created_at : null),
    dates: raw.uid ? tpDates(raw) : null,
    fill: trade ? { t: trade.opened_at, price: trade.entry, volume: trade.volume } : null,
    exit: done ? { t: done.closed_at, price: done.exit, reason: done.reason, pnl: done.pnl, r: done.r, target: done.target || null } : null,
    mark: pos ? { price: null } : null,
    info: { name: raw.name, score: raw.score, trend_quality: raw.trendQuality, strategy: raw.fullStrategy, type: raw.fullType,
      pattern: raw.fullPattern, status: raw.currentStatus, description: data.description || (sig.tradepedia && sig.tradepedia.description) || sig.note || null,
      image: raw.image || null },
    ml: item ? item.ml || null : null, shadow: item ? item.shadow || null : null, rb: item ? item.rb || null : null,
  });
}

async function insights(res, q) {
  if (!q.fresh) {
    const hit = await db().get(K.insights);
    if (hit) return res.status(200).json(hit);
  }
  const [rows, items, model, st, closed, account] = await Promise.all([learn.allRows(), recentItems(300), learn.loadModel(),
    settings.get(), paper.closedTrades(500), paper.snapshot()]);
  const finished = rows.filter((r) => { const o = learn.outcome(r.raw); return o && o.r.t1 != null; });
  const pr = closed.filter((c) => c.r != null);
  // Hindsight may hold as many trades at once as the combined-risk limit allows at the chosen risk.
  const maxOpen = Math.max(1, Math.min(20, Math.floor(st.maxOpenRisk / st.riskPct)));
  const spreadOf = await learn.costs(rows);
  const book = await rulebook.save(rulebook.build(rows, { target: st.target, minEV: st.minEV, spreadOf }));
  const { weights, ...bookOut } = book;
  const out = {
    at: new Date().toISOString(), rows: rows.length, finished: finished.length,
    first: rows.length ? new Date(Math.min(...rows.map((r) => r.act || Date.now()))).toISOString() : null,
    rules: learn.bestRules(finished), hindsight: learn.hindsight(finished, { riskPct: st.riskPct, maxOpen, start: account.start_balance || 1000 }),
    hindsight7: learn.hindsight(finished, { days: 7, riskPct: st.riskPct, maxOpen, start: account.start_balance || 1000 }),
    rulebook: bookOut,
    // The client's rulebook: what Tradepedia's signals did under the risk-to-reward rule, and the
    // desk's own record since autopilot started following the rules.
    research: rules.research(rows, { minRR: st.minRR, target: st.target, spreadOf }),
    rules_track: rulesTrack(closed, items, st),
    decisions: learn.decisions(items), model: modelSummary(model), lessons,
    paper: { trades: closed.length, net: Number(closed.reduce((a, c) => a + c.pnl, 0).toFixed(2)),
      win: closed.length ? Number((closed.filter((c) => c.pnl > 0).length / closed.length).toFixed(3)) : null,
      avg_r: pr.length ? Number((pr.reduce((a, c) => a + c.r, 0) / pr.length).toFixed(3)) : null,
      per_day: closed.length ? Number((closed.length / Math.max(1, (Date.now() - Date.parse(closed[closed.length - 1].opened_at)) / 86400000)).toFixed(2)) : null },
    // Read-only, for the page's balance line and Performance tab: every closed trade, newest first,
    // as [opened, closed, symbol, side, reason, profit/loss in dollars, target].
    perf: closed.map((c) => [c.opened_at, c.closed_at, c.symbol, c.direction, c.reason, Number(Number(c.pnl || 0).toFixed(2)), c.target || null]),
  };
  await db().set(K.insights, out, { ex: 3600 });   // an hour (13 Dec, Upstash bandwidth: each rebuild reads ~3.6 MB)
  res.status(200).json(out);
}

// The desk under the rulebook, since autopilot started following it: the signals it saw and what it
// did with them, and the trades it closed (in dollars on the paper account).
function rulesTrack(closed, items, st) {
  const since = Date.parse(st.rulesSince || '') || null;
  if (!since) return null;
  const after = (iso) => Date.parse(iso || 0) >= since;
  const seen = items.filter((i) => i.source === 'tradepedia' && after(i.created_at) && !i.reopen_of);
  const n = (f) => seen.filter(f).length;
  const done = closed.filter((c) => after(c.opened_at));
  const net = done.reduce((a, c) => a + c.pnl, 0);
  return { since: st.rulesSince, signals: seen.length, taken: n((i) => i.status === 'executed'),
    below_rr: n((i) => i.status === 'skipped' && i.skip_by === 'rr'),
    blocked: n((i) => ['rejected', 'blocked', 'suspended'].includes(i.status)), over: n((i) => ['finished', 'cancelled'].includes(i.status)),
    waiting: n((i) => i.status === 'pending'),
    closed: done.length, won: done.filter((c) => c.pnl > 0).length, lost: done.filter((c) => c.pnl < 0).length,
    net: Number(net.toFixed(2)), stops: done.filter((c) => c.reason === 'stop-loss').length,
    targets: done.filter((c) => c.reason === 'take-profit').length };
}

async function saveSettings(res, b) {
  const next = await settings.update(b.settings || {});
  metric('trade.settings', 1, { autopilot: next.autopilot ? 'on' : 'off', mt5: next.mt5 ? 'on' : 'off' });
  res.status(200).json({ ok: true, settings: next });
}

async function retrain(res) {
  const lock = await db().set('ml:trainlock', 1, { nx: true, ex: 60 });
  if (!lock) return res.status(429).json({ error: 'training ran less than a minute ago' });
  const st = await settings.get();
  const model = await learn.retrain(st.target, { minProb: st.minProb, minEV: st.minEV });
  const book = await rulebook.rebuild({ target: st.target, minEV: st.minEV });
  res.status(200).json({ ok: true, model, rulebook: rulebook.brief(book) });
}

// ---- the copy of Tradepedia's Signals page (/trade/signals) ---------------------------------
async function tpSignals(res, q) {
  const kind = ['pending', 'active', 'cancelled'].includes(q.kind) ? q.kind : 'pending';
  const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter((x) => /^[A-Za-z0-9._#-]{1,30}$/.test(x)).slice(0, 30);
  const out = q.search
    ? await tradepedia.searchSignals({ status: q.kind === 'active' ? 'active' : 'pending', symbols: list(q.sym), timeframes: list(q.tf), from: Number(q.from) || 0 })
    : await tradepedia.listSignals({ kind, from: Number(q.from) || 0, cat: String(q.cat || '') });
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json(out);
}

async function tpSignal(res, q) {
  const uid = String(q.uid || '');
  const [d, item] = await Promise.all([tradepedia.fullDetail(uid), getItem(`tp-${uid.slice(0, 20)}`).catch(() => null)]);
  const desk = item ? { id: item.id, status: item.status, auto: !!item.auto, risk_amount: item.risk_amount ?? null,
    note: item.finish_note || item.skip_reason || [...(item.suspends || []), ...(item.rejects || [])][0] || null,
    result: item.result || null, shadow: item.shadow || null, rb: item.rb || null, ml: item.ml || null,
    rr1: item.rr1 ?? null, min_rr: item.min_rr ?? null, skip_by: item.skip_by || null } : null;
  res.setHeader('Cache-Control', 'private, max-age=20');
  res.status(200).json({ ...d, desk });
}

// The profile's symbols for the Search tab's suggestions.
async function tpSymbols(res) {
  const m = await tradepedia.mySignalsProfile();
  res.setHeader('Cache-Control', 'private, max-age=120');
  res.status(200).json({ name: m.name, source: m.source, symbols: m.symbols, timeframes: m.timeframes });
}

async function tpPrice(res, q) {
  res.setHeader('Cache-Control', 'private, max-age=2');
  res.status(200).json(await tradepedia.currentPrice(String(q.symbol || '')));
}

async function harvestNow(res, b) {
  const lock = await db().set('ml:harvestlock', 1, { nx: true, ex: 280 });
  if (!lock) return res.status(429).json({ error: 'a history download is already running' });
  try {
    const budget = Math.min(250000, Math.max(20000, Number(b.budget_ms) || 200000));
    if (b.restart) await db().del(K.mlHarvest);
    res.status(200).json({ ok: true, harvest: await learn.harvest({ budgetMs: budget, maxDays: Number(b.max_days) || 120 }) });
  } finally { await db().del('ml:harvestlock'); }
}

// Catch up on results: read every signal the learner still thinks is running, once (budgeted; call
// again until open_left is 0). Normally the poll records results from Tradepedia's notices.
async function relabelNow(res, b) {
  const lock = await db().set('ml:relabellock', 1, { nx: true, ex: 280 });
  if (!lock) return res.status(429).json({ error: 'a results catch-up is already running' });
  try {
    const budget = Math.min(250000, Math.max(20000, Number(b.budget_ms) || 230000));
    res.status(200).json({ ok: true, relabel: await learn.relabel({ budgetMs: budget }) });
  } finally { await db().del('ml:relabellock'); }
}

async function profileNow(res) {
  const p = await tradepedia.syncProfile();
  const symbols = await Promise.all(p.symbols.map(async (s) => {
    const c = await tradepedia.catalogEntry(s).catch(() => null);
    return { symbol: s, class: learn.classOf(c && c.category), known: !!c };
  }));
  profileMemo = null;
  res.status(200).json({ ok: true, profile: { ...p, symbols_info: symbols } });
}

// ---- MT5 Expert Advisor -----------------------------------------------------------
// ea-sync replies in plain lines so the EA needs no JSON parser:
//   OK|<server unix time>
//   KILL|0 or KILL|1
//   ORDER|<id>|<symbol>|<BUY/SELL>|<sl>|<tp>|<risk %>|<expires unix>
//   CLOSE|<id>
// The EA reports every 30 s; its status is stored when it changed, or every 2 minutes ("Connected"
// needs a report within 5), to spare Redis.
let lastEa = { key: '', at: 0 };
async function eaSync(req, res, b) {
  quickPollLater();
  // Live profit and equity change every report; what matters is which trades exist and the balance.
  const eaKey = b && b.account ? JSON.stringify([b.account.balance, (b.positions || []).map((p) => [p.ticket, p.volume, p.sl, p.tp]),
    ((b.deals || [])[0] || {}).ticket]) : '';
  if (b && b.account && (eaKey !== lastEa.key || Date.now() - lastEa.at > 120000)) {
    lastEa = { key: eaKey, at: Date.now() };
    await db().set(K.eaStatus, { account: b.account, positions: (b.positions || []).slice(0, 50),
      deals: (b.deals || []).slice(0, 30), version: String(b.version || ''), seen_at: new Date().toISOString() }, { ex: 900 });
  }
  const [inbox, kill] = (await db().mget(K.inbox, K.kill)) || [];
  const now = Date.now();
  const waiting = ((inbox && inbox.orders) || []).filter((o) => now - o.at < 10 * 60000);
  // Each order goes to ONE sync at a time: whoever claims it first. Several copies of the EA (one
  // per chart) used to receive the same order in the same second and all place it (5 Dec: one
  // approval became 22 MT5 trades). Unreported after 90 s, it is offered again; the EA's own
  // check then finds the position it already placed.
  const claimed = await Promise.all(waiting.map((o) => db().set(`ea:claim:${o.id}`, 1, { nx: true, ex: 90 })));
  const orders = waiting.filter((o, k) => claimed[k]);
  const lines = [`OK|${Math.floor(now / 1000)}`, `KILL|${kill ? 1 : 0}`];
  for (const o of orders) lines.push(['ORDER', o.id, o.symbol, o.side, o.sl, o.tp, o.risk, Math.floor((o.at + 10 * 60000) / 1000)].join('|'));
  for (const c of (inbox && inbox.closes) || []) lines.push(`CLOSE|${c}`);
  // the Trading Assistant's alerts (9 Dec): EA 1.11 shows them and pushes them to the MT5 phone app; older EAs skip them
  try { lines.push(...await require('./_lib/assistant').eaAlerts(now)); } catch (e) { /* alerts never block orders */ }
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.status(200).send(lines.join('\n') + '\n');
}

async function eaReport(res, b) {
  const id = String(b.id || '');
  if (!validId(id)) return res.status(400).json({ error: 'bad id' });
  const inbox = (await db().get(K.inbox)) || { orders: [], closes: [] };
  inbox.orders = (inbox.orders || []).filter((o) => o.id !== id);
  if (b.kind === 'close') inbox.closes = (inbox.closes || []).filter((c) => c !== id);
  await db().set(K.inbox, inbox);
  const item = await getItem(id);
  // The paper trade may have closed while the EA was placing this order: close it on MT5 too.
  if (item && b.kind !== 'close' && b.ok && !(await paper.positions()).some((p) => p.id === id)) {
    inbox.closes = [...new Set([...(inbox.closes || []), id])].slice(-40);
    await db().set(K.inbox, inbox);
  }
  if (item) {
    const prev = item.mt5 || {};
    item.mt5 = b.kind === 'close'
      ? { ...prev, closed: !!b.ok, close_message: String(b.message || '').slice(0, 200), closed_at: new Date().toISOString() }
      : { status: b.ok ? 'placed' : 'failed', ticket: b.ticket || null, price: num(b.price), volume: num(b.volume),
        symbol: String(b.symbol || '').slice(0, 30), message: String(b.message || '').slice(0, 200), at: new Date().toISOString() };
    await putItem(item);
  }
  metric('trade.mt5', 1, { outcome: b.kind === 'close' ? 'close' : b.ok ? 'placed' : 'failed' });
  res.status(200).json({ ok: true });
}

// ---- older PC agent (Python, MT5 stage) ----------------------------------------------
const AGENT_MOVES = { none: ['pending', 'rejected', 'suspended', 'executed', 'failed'],
  received: ['pending', 'rejected', 'suspended', 'executed', 'failed'], pending: ['expired'],
  approved: ['executed', 'failed', 'blocked'] };
const AGENT_FIELDS = ['broker_symbol', 'volume', 'risk_amount', 'risk_pct', 'entry_used', 'currency',
  'reviews', 'rejects', 'suspends', 'expires_at', 'result', 'source', 'signal'];

async function sync(res, b) {
  await db().set(K.agent, { ...(b.status || {}), seen_at: new Date().toISOString() }, { ex: 90 });
  const ids = await db().zrange(K.todo, 0, 19);
  const items = ids.length ? ((await db().mget(...ids.map((id) => K.item(id)))) || []).filter(Boolean) : [];
  res.status(200).json({ kill: !!(await db().get(K.kill)), todo: items });
}

async function report(res, b) {
  const incoming = b.item || {};
  let item = await getItem(incoming.id);
  const from = item ? item.status : 'none';
  if (!(AGENT_MOVES[from] || []).includes(incoming.status)) {
    return res.status(409).json({ error: `cannot move ${from} -> ${incoming.status}` });
  }
  if (!item) {
    if (!validId(incoming.id)) return res.status(400).json({ error: 'bad id' });
    item = { id: incoming.id, created_at: new Date().toISOString(), source: 'tradepedia' };
    await db().zadd(K.index, { score: Date.now(), member: item.id });
  }
  for (const f of AGENT_FIELDS) if (incoming[f] !== undefined) item[f] = incoming[f];
  Object.assign(item, { status: incoming.status, status_at: new Date().toISOString() });
  await putItem(item);
  await db().zrem(K.todo, item.id);
  res.status(200).json({ ok: true, item });
}

// ---- "Not sure? Ask me" (13 Dec; api/_lib/ask.js) ----
// The answer comes from the notification (service worker) or /trade/ask with the question's own token, so no desk key is
// needed for it; everything else here needs the desk key.
async function askAnswer(res, b) {
  const yes = b.answer === 'yes';
  if (!['yes', 'no'].includes(b.answer)) return res.status(400).json({ error: 'answer yes or no' });
  const opener = async (q) => {
    if (q.engine !== 'desk') return ask.openPrepared(q);
    const item = await getItem(q.itemId);
    if (!item) return { error: 'the signal is gone' };
    if (expireIfLate(item, Date.now())) { await putItem(item); return { error: 'too late: the 15 minutes are over' }; }
    if (item.status !== 'pending') return { error: `already ${item.status}` };
    const out = await engine.approve(item);
    if (out.conflict) return { error: out.conflict };
    return out.item.status === 'executed' ? { ok: true, note: `opened on the desk at ${(out.item.result && out.item.result.price) || out.item.signal.entry}` } : { error: `the desk did not open it (${out.item.status}${out.item.reason ? ': ' + out.item.reason : ''})` };
  };
  const out = await ask.answer(String(b.id || ''), String(b.t || ''), yes, Date.now(), { opener });
  if (out.error) return res.status(out.status || 400).json(out);
  // "no" on a desk question: the card is skipped at once (not left waiting)
  if (!yes && out.q && out.q.bot === 'desk' && !out.already) {
    const q = await ask.get(out.q.id), item = q && (await getItem(q.itemId));
    if (item && item.status === 'pending') { Object.assign(item, { status: 'skipped', skip_by: 'you', skip_reason: 'you said no on your phone', status_at: new Date().toISOString() }); await putItem(item); }
  }
  metric('trade.ask.answer', 1, { outcome: out.q ? out.q.status : 'none' });
  res.status(200).json(out);
}
async function askShow(res, q) {
  const x = await ask.get(String(q.id || ''));
  if (!x || !ask.sameToken(x.token, String(q.t || ''))) return res.status(404).json({ error: 'This question was not found (it may be over a day old).' });
  if (x.status === 'open' && Date.now() > Date.parse(x.expires_at)) x.status = 'expired';
  res.status(200).json({ q: ask.pub(x) });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const op = String(req.query.op || '');
  // the question's own token stands in for the desk key (a tap on the phone's notification)
  if (op === 'ask-answer' && req.method === 'POST') { try { return await askAnswer(res, body(req)); } catch (e) { return res.status(500).json({ error: e.message }); } }
  if (op === 'ask-show' && req.method === 'GET') { try { return await askShow(res, req.query); } catch (e) { return res.status(500).json({ error: e.message }); } }
  if (op === 'push-key' && req.method === 'GET') { const v = ask.vapid(); return res.status(200).json({ key: v ? v.pub : null }); }
  const who = role(req);
  if (!who) return res.status(401).json({ error: 'not authorised' });
  const b = req.method === 'POST' ? body(req) : {};
  const started = Date.now();
  try {
    if (who === 'approver') {
      if (req.method === 'GET') {
        if (op === 'state') return await state(res);
        if (op === 'one') return res.status(200).json({ report: await require('./_lib/one').read() });   // the Bot tab (29 Dec)
        if (op === 'chart') return await chart(res, req.query);
        if (op === 'insights') return await insights(res, req.query);
        if (op === 'tpsignals') return await tpSignals(res, req.query);
        if (op === 'tpsignal') return await tpSignal(res, req.query);
        if (op === 'tpprice') return await tpPrice(res, req.query);
        if (op === 'tpsymbols') return await tpSymbols(res);
        if (op === 'reopen') return await reopenPlan(res, req.query);
        if (op === 'notif-list') { const n = require('./_lib/notify'); return res.status(200).json({ ...(await n.config()), feed: await n.feed(50) }); }
        if (op === 'ask-list') return res.status(200).json({ level: await ask.sigLevel(), ...(await ask.today()), test: await ask.lastTest(), phones: (await ask.phones()).map((p) => ({ id: p.id, label: p.label, at: p.at })), ready: !!ask.vapid() });
      } else if (req.method === 'POST') {
        if (op === 'push-sub') return res.status(200).json(await ask.subscribe(b.sub, b.label));
        if (op === 'one-test') { const sent = await ask.sendAll({ title: 'Trade Desk test', body: 'Alerts work on this phone.', tag: 'one-test', data: { url: '/trade?tab=settings' } }); return res.status(200).json({ sent: (sent && sent.sent) || 0 }); }
        if (op === 'sig-level') { const r = await ask.sigLevel(b.level); return res.status(r ? 200 : 400).json(r ? { level: r } : { error: 'unknown choice' }); }
        if (op === 'push-unsub') return res.status(200).json(await ask.unsubscribe(b.endpoint));
        if (op === 'notif-level') return res.status(200).json(await require('./_lib/notify').setConfig(b));
        if (op === 'notif-latest') return res.status(200).json(await require('./_lib/notify').sendLatest(5));
        // the test (13 Dec): a test question with Yes / No buttons; the answer comes back as a second alert and in ask-list
        if (op === 'push-test') { const q = await ask.createTest(); return res.status(200).json({ ...q.sent, q: { ...q, sent: undefined } }); }
        if (op === 'decide') return await decide(res, b);
        if (op === 'signal') return await newSignal(res, b);
        if (op === 'close') return await closeTrade(res, b);
        if (op === 'reopen') return await reopenTrade(res, b);
        if (op === 'scan') return await scanNow(res);
        if (op === 'kill') return await setKill(res, b);
        if (op === 'view') return await setViewOp(res, b);
        if (op === 'settings') return await saveSettings(res, b);
        if (op === 'retrain') return await retrain(res);
        if (op === 'harvest') return await harvestNow(res, b);
        if (op === 'relabel') return await relabelNow(res, b);
        if (op === 'profile') return await profileNow(res);
        if (op === 'paper-reset') return await paperReset(res, b);
      }
    } else if (req.method === 'POST') {
      // EpicalOne.mq5 (29 Dec): a one-way report. The answer carries nothing and the EA ignores it
      if (op === 'one') return res.status(200).json({ ok: typeof b.rep === 'string' && await require('./_lib/one').store(b.rep, Date.now(), ask.sendAll) });
      if (op === 'ea-sync') return await eaSync(req, res, b);
      if (op === 'ea-report') return await eaReport(res, b);
      // the Superbot mirror EA (19 Dec, SuperbotMirror.mq5): read-only copy of the Superbot's trades and pullback orders
      // 20 Dec: the EA (1.04+) may send what it holds on MT5 (b.rep), shown on the Superbot tab; it never changes the Superbot
      if (op === 'sb-mirror') { const M = require('./_lib/sbmirror'); if (typeof b.rep === 'string' && b.rep) await M.store(b.rep, Date.now(), b.bot === 'apv2' ? 'apv2' : 'sb');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8'); return res.status(200).send(await (b.bot === 'apv2' ? M.replyAp() : M.reply())); }
      if (op === 'sync') return await sync(res, b);
      if (op === 'report') return await report(res, b);
    }
    return res.status(404).json({ error: 'unknown operation' });
  } catch (err) {
    console.error('[trade]', op, err);
    return res.status(500).json({ error: String(err && err.message || 'server error').slice(0, 200) });
  } finally {
    metric('trade.api.duration_ms', Date.now() - started, { op: op || 'none' });
  }
};
