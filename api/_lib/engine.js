// Cloud trading engine: assesses signals, executes approvals on the paper
// account, runs the 15-minute job. No PC needed. When the MT5 bridge is on,
// every paper fill is also queued for the MT5 Expert Advisor (demo account).
const NO_OIL = ['OILCash', 'BRENTCash', 'OIL', 'BRENT'];   // user 14 Dec: Tradepedia V1 does not trade oil
const crypto = require('crypto');
const { K, db, getItem, putItem, addItem, newId, recentItems } = require('./store');
const { INSTRUMENTS, spec, marginPerLot } = require('./instruments');
const { RULES, evaluate } = require('./risk');
const market = require('./market');
const paper = require('./paper');
const registry = require('./registry');
const strategy = require('./strategy');
const tradepedia = require('./tradepedia');
const learn = require('./learn');
const rulebook = require('./rulebook');
const settings = require('./settings');
const deskRules = require('./rules');
const deskViews = require('./views');
const ask = require('./ask');
const { resolve: resolveSymbol } = require('./instruments');

const DAY = 86400;
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);

// Tradepedia's own record of a signal: when it activated, and whether it has already ended for
// our target (target or stop reached, closed early, or ended). Trades open at the activation date.
function tpState(raw, target = 't1') {
  if (!raw) return { act: null, ended: false };
  const act = tradepedia.serverToUtc(raw.activationDate);
  const o = learn.outcome(raw);
  const ended = !!(o && (o.r[target] != null || o.terminal));
  if (!ended) return { act, ended: false };
  const r = o.r[target], at = o.at[target] || o.exit || o.stop || null;
  const how = r === -1 ? 'hit the stop' : o.exit && o.at[target] === o.exit ? 'closed the signal early'
    : r > 0 ? `reached ${target.toUpperCase()}` : /cancel/i.test(o.status) ? 'cancelled the signal' : 'ended the signal';
  return { act, ended: true, at, how };
}
const endedNote = (ts, when) => `Tradepedia ${ts.how}${ts.at ? ` at ${hhmm(ts.at)} UTC` : ''}, before ${when}, so it was not traded (no trades after the fact)`;

const viewNote = (v) => `your kill switch on ${v.symbol} says ${deskViews.sideWord(v.side)}`;
async function opposingView(item) {
  try {
    const v = deskViews.match(await deskViews.list(), item, item.broker_symbol);
    return deskViews.against(v, item.signal && item.signal.direction) ? v : null;
  } catch (e) { return null; }
}

function fingerprint(s) {
  const key = s.provider_id ? `id:${s.provider_id}` : [String(s.symbol).toUpperCase(), s.direction, s.entry, s.sl, s.tp].join('|');
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
}

function toSignal(item) {
  const s = item.signal || {};
  return { symbol: s.symbol, direction: s.direction, entry: s.entry ?? null, sl: s.sl ?? null, tp: s.tp ?? null,
    issuedAt: new Date(item.created_at), expiresAt: s.expires_at ? new Date(s.expires_at) : null,
    parseConfident: s.parse_confident !== false };
}

// XM's spread is paid on every trade: a buy fills one spread above Tradepedia's entry and a sell
// closes one spread above its target or stop. That is one spread of money per trade, win or lose,
// so the expected result after it is (expected x stop - spread) / (stop + spread), counted against
// the real risk. On M5 crypto the spread can be bigger than the whole way to target 1 (ETCUSD,
// 5 Dec: 1.9% spread, target 1.7% away), and such a trade loses even when Tradepedia marks a win.
function afterSpread(ev, sig, spread) {
  const stop = Math.abs(Number(sig && sig.entry) - Number(sig && sig.sl));
  if (ev == null || !(stop > 0) || !(spread > 0)) return ev;
  return Math.round(((ev * stop - spread) / (stop + spread)) * 100) / 100;
}
const spreadOf = (ctx, symbol) => (ctx.quote && ctx.quote.ask > ctx.quote.bid ? ctx.quote.ask - ctx.quote.bid
  : (INSTRUMENTS[symbol] && INSTRUMENTS[symbol].spread) || 0);

const uidOf = (item) => (item.source === 'tradepedia' && item.signal && item.signal.provider_id) || null;
// Rule 3 (stop-loss = 1% of equity) and the most at risk at once, from Settings.
const rulesFor = (st) => deskRules.riskRules(RULES, st);

// A Tradepedia trade fills at Tradepedia's entry price, as of its activation date.
function activationFill(item) {
  const raw = item.source === 'tradepedia' ? item.tp_raw : null;
  const at = raw ? tradepedia.serverToUtc(raw.activationDate) : null;
  if (!(at && Number.isFinite(Number(raw.en)) && Number(raw.en) === Number(item.signal.entry))) return null;
  // Tradepedia's entry is a level on XM's bid chart: a sell fills there, a buy at the ask, one
  // spread higher (what MT5 pays).
  const spec = INSTRUMENTS[item.broker_symbol] || INSTRUMENTS[item.signal.symbol];
  const en = Number(raw.en);
  if (item.signal.direction !== 'BUY' || !spec || !(spec.spread > 0)) return { at, price: en };
  return { at, price: Number((en + spec.spread).toFixed(spec.digits ?? 5)) };
}

// Every paper close is mirrored on MT5: an order the EA has not picked up yet is withdrawn, and a
// trade that went to MT5 gets a CLOSE. Before this only manual closes reached MT5, so a signal
// Tradepedia ended early stayed open there until its own stop (COMPUSD, 5 Dec: -$21 vs +$3).
async function mirrorCloses(recs) {
  const ids = (recs || []).map((r) => r && r.id).filter(Boolean);
  if (!ids.length) return;
  const inbox = (await db().get(K.inbox)) || { orders: [], closes: [] };
  const gone = new Set(ids);
  const before = (inbox.orders || []).length;
  inbox.orders = (inbox.orders || []).filter((o) => !gone.has(o.id));
  const items = await Promise.all(ids.map((id) => getItem(id).catch(() => null)));
  const send = ids.filter((id, k) => { const m = items[k] && items[k].mt5; return m && ['placed', 'queued'].includes(m.status) && !m.closed; });
  if (!send.length && inbox.orders.length === before) return;
  inbox.closes = [...new Set([...(inbox.closes || []), ...send])].slice(-40);
  await db().set(K.inbox, inbox);
}

// Stops, targets and Tradepedia's own closes for these positions (all when none given), mirrored on MT5.
async function settle(list) {
  const recs = await paper.checkStops(list);
  await mirrorCloses(recs);
  return recs;
}

async function context(item, { isDuplicate, account } = {}) {
  const sig = toSignal(item);
  const uid = uidOf(item);
  const r = await registry.ensure(sig.symbol, { ref: sig.entry, uid });
  const symbol = r.symbol;
  let quote = null, connected = true, sp = null, margin = null;
  if (symbol) {
    try { quote = await market.quote(symbol, { uid }); } catch (e) { connected = false; }
    try {
      sp = spec(symbol, quote ? quote.mid : (sig.entry || sig.sl || 1));
      if (quote) margin = marginPerLot(symbol, sig.direction === 'BUY' ? quote.ask : quote.bid);
    } catch (e) { sp = null; connected = false; }
  }
  const [acct, kill, dailyLoss] = await Promise.all([account || paper.snapshot(), db().get(K.kill), paper.todaysLoss()]);
  const af = activationFill(item);
  const ctx = { signal: sig, spec: sp, mappingConfident: r.confident, quote, equity: acct.equity,
    freeMargin: acct.free_margin, marginPerLot: margin, openRisk: acct.open_risk, dailyLoss,
    isDuplicate: !!isDuplicate, connected, now: new Date(), killSwitch: !!kill, fillAt: af ? af.price : null,
    // How far the market is from the entry, on the bid chart Tradepedia draws: a fill at the
    // activation entry has not moved, and a live Tradepedia fill is measured on the bid, so the
    // spread (a cost, counted below) is never read as the price running away from the entry.
    driftAt: af ? Number(item.tp_raw.en) : uid && quote ? quote.bid : null };
  return { ctx, symbol, reason: r.reason };
}

function fields(d, symbol) {
  const s = d.sizing && d.sizing.ok ? d.sizing : null;
  return { broker_symbol: symbol, currency: 'USD', volume: s ? s.volume : null,
    risk_amount: s ? Number(s.riskAmount.toFixed(2)) : null, risk_pct: s ? Number(s.riskPct.toFixed(2)) : null,
    entry_used: d.entryUsed, reviews: d.reviews, rejects: d.rejects, suspends: d.suspends };
}

// Queue a fill for the MT5 Expert Advisor. The EA sizes the lot on the real account
// with the same risk %, re-checks the stop and margin, and reports back.
async function queueMt5(item, st) {
  const inbox = (await db().get(K.inbox)) || { orders: [], closes: [] };
  const s = item.signal;
  inbox.orders = (inbox.orders || []).filter((o) => o.id !== item.id && Date.now() - o.at < 15 * 60000);
  inbox.orders.push({ id: item.id, symbol: s.symbol, side: s.direction, sl: s.sl, tp: s.tp, risk: st.riskPct,
    entry: item.result && item.result.price, at: Date.now() });
  await db().set(K.inbox, inbox);
  item.mt5 = { status: 'queued', at: new Date().toISOString() };
}

async function fill(item, d, ctx, st) {
  const af = activationFill(item);
  const price = af ? af.price : item.signal.direction === 'BUY' ? ctx.quote.ask : ctx.quote.bid;
  const p = await paper.open({ item, volume: d.sizing.volume, fill: price, riskAmount: d.sizing.riskAmount,
    at: af ? new Date(af.at) : new Date() });
  item.status = 'executed';
  item.result = { ticket: p.id, price: p.entry, volume: p.volume, opened_at: p.opened_at,
    message: af ? 'filled on the paper account at Tradepedia’s entry, as of its activation' : 'filled on the paper account' };
  if (st && st.mt5) await queueMt5(item, st);
  try { await settle([p]); } catch (e) { /* the next check settles it */ }
}

async function rulebookScore(item, symbol) {
  if (!item.tp_raw) return null;
  try {
    const book = await rulebook.load();
    const cls = await learn.catalogClass(item.tp_raw.symbol || symbol);
    const act = tradepedia.serverToUtc(item.tp_raw.activationDate) || Date.parse(item.created_at);
    return rulebook.score(book, { raw: item.tp_raw, d: item.signal.direction, cls, s: item.tp_raw.symbol || symbol }, act);
  } catch (e) { return null; }
}

// New signal (Tradepedia, typed on the page, or the stand-in scan): size it, score it, decide.
async function assess(item, opts = {}) {
  const st = await settings.get();
  if (item.source === 'tradepedia' && item.tp_raw && st.target !== 't1' && item.tp_raw[st.target] != null) {
    item.signal.tp = item.tp_raw[st.target];
    item.signal.target = st.target;
  }
  const fp = fingerprint(item.signal);
  const { ctx, symbol, reason } = await context(item, { isDuplicate: !!(await db().get(K.fp(fp))) });
  const rules = rulesFor(st);
  const d = evaluate(ctx, { rules });
  if (!symbol && reason) d.rejects.splice(0, d.rejects.length, ...d.rejects.map((x) => (/not in the registry/.test(x) ? reason : x)));
  Object.assign(item, fields(d, symbol));
  // The user's kill switch on this market (api/_lib/views.js). The card records it either way, and the
  // model reads it as an input (agrees +1 / against -1).
  let view = null;
  try { view = deskViews.match(await deskViews.list(), item, symbol); } catch (e) { view = null; }
  if (view) item.view = { id: view.id, symbol: view.symbol, side: view.side, agrees: view.side === item.signal.direction };
  try { item.ml = await learn.score(item, { cls: symbol && INSTRUMENTS[symbol] && INSTRUMENTS[symbol].cls }); } catch (e) { item.ml = null; }
  item.rb = await rulebookScore(item, symbol);
  const now = new Date();
  // A signal Tradepedia had already finished when the desk first saw it is never traded after the fact.
  const ts = item.source === 'tradepedia' ? tpState(item.tp_raw, item.signal.target || st.target) : { ended: false };
  if (ts.ended && (d.action === 'EXECUTE' || d.action === 'NEEDS_APPROVAL')) {
    item.status = 'finished';
    item.finish_note = endedNote(ts, 'the desk saw it');
    item.status_at = now.toISOString();
    await addItem(item);
    return item;
  }
  // Kill switch: a signal the other way from the user's view on this market is not traded at all.
  if (d.action !== 'SUSPEND' && deskViews.against(view, item.signal.direction)) {
    item.status = 'skipped';
    item.skip_by = 'view';
    item.skip_reason = viewNote(view);
    item.status_at = now.toISOString();
    await addItem(item);
    return item;
  }
  // No oil (user 14 Dec): the desk's Tradepedia oil trades kept losing (oil sells), so oil signals are not traded.
  if (d.action !== 'SUSPEND' && item.source === 'tradepedia' && NO_OIL.includes(symbol || (item.signal && item.signal.symbol))) {
    item.status = 'skipped';
    item.skip_by = 'market';
    item.skip_reason = 'the desk does not trade oil (since 14 Dec: its oil trades kept losing)';
    item.status_at = now.toISOString();
    await addItem(item);
    return item;
  }
  // Rule 2: Tradepedia's target 1 must pay at least 1:2 (Settings) against its stop-loss, or the
  // signal is not traded at all, by autopilot or by hand. Hard limits (stop all, no price) come first.
  const rr1 = deskRules.rr1(item, ctx.quote);
  item.rr1 = rr1;
  item.min_rr = st.minRR;
  if (d.action !== 'SUSPEND' && rr1 != null && !deskRules.passes(rr1, st.minRR)) {
    // Close call (user 13 Dec: "if they are not confident ... mobile notification with question and two buttons"): target 1
    // pays 80-100% of the minimum. The desk asks the phone instead of skipping; yes = approve, no / 15 min = skipped.
    if (item.source === 'tradepedia' && ['EXECUTE', 'NEEDS_APPROVAL'].includes(d.action) && rr1 >= 0.8 * st.minRR && !opts.noAsk) {
      try {
        const sym = symbol || (item.signal && item.signal.symbol);
        if (await ask.allowed('desk', sym, item.signal.direction, now.getTime())) {
          const q = await ask.create({ engine: 'desk', bot: 'desk', botName: 'Tradepedia desk', market: sym, side: item.signal.direction,
            entry: item.signal.entry, stop: item.signal.sl, itemId: item.id,
            why: `Tradepedia signal; target 1 pays ${deskRules.rrText(rr1)} (the rule wants ${deskRules.rrText(st.minRR)})` }, now.getTime(), opts.askSend ? { send: opts.askSend } : {});
          Object.assign(item, { rr1, min_rr: st.minRR, status: 'pending', ask_id: q.id, asked: true, expires_at: q.expires_at, status_at: now.toISOString(),
            ask_note: `Close call: target 1 pays ${deskRules.rrText(rr1)}, below the ${deskRules.rrText(st.minRR)} rule. Asked on your phone.` });
          await db().set(K.fp(fp), item.id, { ex: 3 * DAY });
          await addItem(item);
          return item;
        }
      } catch (e) { console.error('[engine] ask', e.message); }
    }
    item.status = 'skipped';
    item.skip_by = 'rr';
    item.skip_reason = `risk-to-reward ${deskRules.rrText(rr1)} at target 1 is below ${deskRules.rrText(st.minRR)}`;
    item.status_at = now.toISOString();
    await addItem(item);
    return item;
  }
  if (d.action === 'EXECUTE' || d.action === 'NEEDS_APPROVAL') await db().set(K.fp(fp), item.id, { ex: 3 * DAY });
  if (d.action === 'EXECUTE') await fill(item, d, ctx, st);
  else if (d.action === 'NEEDS_APPROVAL') {
    const onlyAutoOff = d.reviews.every((r) => /switched off/.test(r));
    // Autopilot follows the rulebook (the rules above: every activated signal that passed them is
    // taken, no learning needed) or the model (Settings). The model is followed once it has passed
    // its check, or before it when Settings says so, and takes a signal when it expects a profit
    // after XM's spread. The learned points (item.rb) keep learning for later and decide nothing.
    const ml = item.ml, rb = item.rb;
    const sign = (v) => (v > 0 ? '+' : '');
    const spread = spreadOf(ctx, symbol);
    if (ml && ml.ev != null) ml.ev_net = afterSpread(ml.ev, item.signal, spread);
    if (rb && rb.ev != null) rb.ev_net = afterSpread(rb.ev, item.signal, spread);
    const usable = (h) => h && (h.ready || st.trustEarly);
    const evWords = (ev, net) => (net == null || net === ev ? `expected ${sign(ev)}${ev}R`
      : `expected ${sign(ev)}${ev}R before the spread and ${sign(net)}${net}R after it`);
    let judge = null;
    if (st.autoBy === 'rulebook') {
      if (rr1 != null) judge = { by: 'rulebook', early: false, ok: true, why: `rulebook: risk-to-reward ${deskRules.rrText(rr1)} at target 1` };
    } else if (usable(ml) && ml.p != null && ml.ev != null) {
      const ev = ml.ev_net ?? ml.ev;
      judge = { by: 'model', early: !ml.ready, ok: ev > 0,
        why: `model: ${Math.round(ml.p * 100)}% chance of the target, ${evWords(ml.ev, ml.ev_net)}` };
    }
    if (st.autopilot && onlyAutoOff && judge) {
      item.auto_early = judge.early;
      if (judge.ok) {
        const d2 = evaluate(ctx, { approved: true, rules });
        if (d2.action === 'EXECUTE') { Object.assign(item, fields(d2, symbol)); await fill(item, d2, ctx, st); item.auto = true; item.auto_by = judge.by; }
        else { item.status = d2.action === 'REJECT' ? 'rejected' : 'suspended'; }
      } else {
        item.status = 'skipped';
        item.skip_reason = judge.why;
      }
    }
    if (item.status === 'received') {
      let deadline = now.getTime() + RULES.approvalWindowMinutes * 60000;
      const sig = toSignal(item);
      if (sig.expiresAt) deadline = Math.min(deadline, sig.expiresAt.getTime());
      item.status = 'pending';
      item.expires_at = new Date(deadline).toISOString();
    }
  } else item.status = d.action === 'REJECT' ? 'rejected' : 'suspended';
  item.status_at = now.toISOString();
  await addItem(item);
  return item;
}

// Phone approval: re-check every hard limit on a fresh price, then fill.
async function approve(item) {
  const v = await opposingView(item);
  if (v) return { conflict: `${viewNote(v)}: clear it first to take this ${item.signal.direction === 'BUY' ? 'buy' : 'sell'}` };
  const locked = await db().set(`trade:exec:${item.id}`, 1, { nx: true, ex: 30 * DAY });
  if (!locked) return { conflict: 'this signal is already being executed' };
  try {
    const st = await settings.get();
    item.decided_at = new Date().toISOString();
    // Fresh Tradepedia record: a signal that has already finished cannot be approved after the fact.
    const uid = uidOf(item);
    if (uid) {
      const det = await tradepedia.detail(uid, { maxAgeMs: 30000 });
      item.tp_raw = { ...(item.tp_raw || {}), ...det.raw };
      const ts = tpState(item.tp_raw, item.signal.target || st.target);
      if (ts.ended) {
        Object.assign(item, { status: 'finished', finish_note: endedNote(ts, 'you approved it'), status_at: new Date().toISOString() });
        await putItem(item);
        return { item };
      }
    }
    const { ctx, symbol } = await context(item, { isDuplicate: false });
    const d = evaluate(ctx, { approved: true, rules: rulesFor(st) });
    Object.assign(item, fields(d, symbol));
    if (d.action === 'EXECUTE') await fill(item, d, ctx, st);
    else item.status = 'blocked';
    item.status_at = new Date().toISOString();
    await putItem(item);
    return { item };
  } catch (err) {
    // Allow a retry only if nothing reached the paper account.
    if (!(await paper.positions()).some((p) => p.id === item.id)) await db().del(`trade:exec:${item.id}`);
    throw err;
  }
}

// ---- Re-open a trade the user closed by hand ----
// The same signal entered again at today's price, with the same stop-loss: a fresh risk-to-reward
// for every target Tradepedia has not reached yet, so the user can judge whether it is still worth
// it. On their OK it goes through the same limits as any trade (risk band, the most at risk at
// once, margin, the stop-all switch) and is copied to MT5. The new trade's id is "ro<n>-<id>": a
// prefix of its own, so the EA's "TD:<id>" tags of the first trade never match the re-opened one.
const REOPEN_MAX = 9;
const rootOf = (item) => item.reopen_of || item.id;
const rrAt = (price, sl, level) => { const risk = Math.abs(price - sl); return risk > 0 ? Math.abs(level - price) / risk : null; };

async function reopenPlan(id, wantTarget) {
  const problems = [];
  const [orig, closed, open, st] = await Promise.all([getItem(id), paper.closedTrades(500), paper.positions(), settings.get()]);
  const rec = closed.find((c) => c.id === id);
  if (!rec) return { error: 'this trade is not in the closed list' };
  if (rec.reason !== 'closed manually') return { error: 'only a trade you closed yourself can be re-opened' };
  if (!orig) return { error: 'this trade is too old to re-open' };
  const root = rootOf(orig);
  if (open.some((p) => p.id === root || p.id.endsWith('-' + root))) problems.push('this signal already has an open trade');
  let newId = null;
  for (let n = 1; n <= REOPEN_MAX && !newId; n++) if (!(await getItem(`ro${n}-${root}`))) newId = `ro${n}-${root}`;
  if (!newId) problems.push(`this signal has been re-opened ${REOPEN_MAX} times already`);
  const ov = await opposingView(orig);
  if (ov) problems.push(viewNote(ov));

  const s = orig.signal || {};
  const uid = uidOf(orig);
  const symbol = orig.broker_symbol || rec.symbol;
  const q = await market.quote(symbol, uid ? { uid } : {});
  const buy = s.direction === 'BUY';
  const price = buy ? q.ask : q.bid;
  const sl = Number(s.sl);
  if (buy ? price <= sl : price >= sl) problems.push(`the price (${price}) is already past the stop-loss (${sl})`);

  // Tradepedia's latest record: an ended signal is never re-entered; a reached target is not offered.
  let raw = null, status = null, targets;
  if (uid) {
    const det = await tradepedia.detail(uid, { maxAgeMs: 30000 });
    raw = { ...(orig.tp_raw || {}), ...det.raw };
    status = raw.currentStatus && raw.currentStatus !== raw.name ? String(raw.currentStatus) : null;
    const o = learn.outcome(raw);
    if (o && (o.stop || o.exit || o.terminal)) problems.push(`Tradepedia has ended this signal${status ? ` (${status})` : ''}`);
    targets = ['t1', 't2', 't3'].filter((k) => raw[k] != null).map((k) => ({ key: k, level: Number(raw[k]),
      reached: tradepedia.serverToUtc(raw[`reached${k.toUpperCase()}Date`]) ? new Date(tradepedia.serverToUtc(raw[`reached${k.toUpperCase()}Date`])).toISOString() : null }));
  } else targets = s.tp != null ? [{ key: s.target || 't1', level: Number(s.tp), reached: null }] : [];
  for (const t of targets) {
    t.passed = buy ? price >= t.level : price <= t.level;
    t.rr = t.passed ? null : rrAt(price, sl, t.level);
    t.rr = t.rr == null ? null : Number(t.rr.toFixed(2));
    t.ok = !t.reached && !t.passed && t.rr > 0;
  }
  const pick = targets.find((t) => t.key === wantTarget && t.ok) || targets.find((t) => t.key === (s.target || st.target) && t.ok) || targets.find((t) => t.ok) || null;
  if (!pick) problems.push(targets.length ? 'every target has already been reached or passed' : 'this trade has no take-profit to aim for');

  // Size it as the desk would right now: same limits as any trade.
  const draft = { id: newId || `ro0-${root}`, created_at: new Date().toISOString(), status: 'received', source: orig.source,
    reopen_of: root, tp_raw: raw || undefined,
    signal: { ...s, entry: null, tp: pick ? pick.level : s.tp, target: pick ? pick.key : s.target, expires_at: null } };
  const { ctx, symbol: broker } = await context(draft, { isDuplicate: false });
  const d = evaluate(ctx, { approved: true, rules: rulesFor(st) });
  for (const x of [...d.suspends, ...d.rejects]) problems.push(x);
  const sz = d.sizing && d.sizing.ok ? d.sizing : null;
  const orr = rrAt(rec.entry, Number(rec.sl), Number(rec.tp));
  return {
    id, root, new_id: newId, symbol: broker || symbol, direction: s.direction, price, sl, status, targets,
    target: pick ? pick.key : null, rr: pick ? pick.rr : null,
    volume: sz ? sz.volume : null, risk_amount: sz ? Number(sz.riskAmount.toFixed(2)) : null, risk_pct: sz ? Number(sz.riskPct.toFixed(2)) : null,
    original: { entry: rec.entry, exit: rec.exit, pnl: rec.pnl, closed_at: rec.closed_at, rr: orr == null ? null : Number(orr.toFixed(2)) },
    problems: [...new Set(problems)], ok: !problems.length && !!sz && !!pick, at: new Date().toISOString(),
    _draft: draft, _d: d, _ctx: ctx, _st: st,
  };
}

// seenRr: the risk-to-reward the user was shown. If the price has since moved enough to make the
// trade 20% less attractive, nothing is placed and the fresh plan is returned to confirm again.
async function reopen(id, wantTarget, seenRr) {
  const first = await getItem(id);
  if (!first) return { error: 'this trade is too old to re-open' };
  const lock = await db().set(`trade:reopen:${rootOf(first)}`, 1, { nx: true, ex: 20 });
  if (!lock) return { error: 'a re-open for this signal is already in progress' };
  try {
    const plan = await reopenPlan(id, wantTarget);
    if (plan.error) return { error: plan.error };
    const pub = publicPlan(plan);
    if (!plan.ok) return { error: plan.problems[0] || 'cannot re-open right now', plan: pub };
    if (typeof seenRr === 'number' && plan.rr != null && plan.rr < seenRr * 0.8) return { error: 'the price moved: check the new risk-to-reward', moved: true, plan: pub };
    const item = plan._draft;
    item.signal.note = `re-opened by you (the first trade was closed at ${plan.original.exit})`;
    item.decided_at = new Date().toISOString();
    Object.assign(item, fields(plan._d, plan.symbol));
    await fill(item, plan._d, plan._ctx, plan._st);   // entry is empty, so it fills at today's price
    item.status_at = new Date().toISOString();
    await addItem(item);
    return { item, plan: pub };
  } finally { await db().del(`trade:reopen:${rootOf(first)}`); }
}
const publicPlan = (p) => { const { _draft, _d, _ctx, _st, ...rest } = p; return rest; };

async function closePosition(id, reason = 'closed manually') {
  const p = (await paper.positions()).find((x) => x.id === id);
  if (!p) return null;
  const q = await market.quote(p.symbol, p.uid ? { uid: p.uid } : {});
  const rec = await paper.close(p, p.direction === 'BUY' ? q.bid : q.ask, reason);
  if (rec) await mirrorCloses([rec]);
  return rec;
}

// ---- Kill switch per market (api/_lib/views.js) ----
// The market's price now, for the view's own record: XM's live price from Tradepedia first, then
// the desk's usual feed.
async function priceNow(symbol) {
  try { const q = await tradepedia.currentPrice(symbol); if (q && q.bid > 0 && q.ask >= q.bid) return (q.bid + q.ask) / 2; } catch (e) { /* next */ }
  try { await registry.ready([symbol]); const q = await market.quote(symbol); return q && q.mid > 0 ? q.mid : null; } catch (e) { return null; }
}

// Set the user's view on a market (side BUY/SELL), or clear it (side null). Setting it withdraws the
// cards waiting for an OK the other way and, when asked, closes open trades the other way (and on MT5).
async function setView({ symbol, side, hours, closeOpposite = false }) {
  const name = String(symbol || '').trim();
  if (!deskViews.validSymbol(name)) return { error: 'pick a market first' };
  const r = resolveSymbol(name);
  const sym = r.symbol || name;
  const price = await priceNow(sym);
  if (!side) {
    const ended = await deskViews.clear(sym, { price });
    return ended ? { cleared: ended } : { error: `there is no kill switch on ${sym}` };
  }
  const view = await deskViews.set({ symbol: sym, side, hours, price });
  const out = { view, withdrawn: [], closed: [], failed: [] };
  for (const it of (await recentItems(80)).filter((i) => i.status === 'pending')) {
    if (!deskViews.against(deskViews.match([view], it), it.signal && it.signal.direction)) continue;
    Object.assign(it, { status: 'skipped', skip_by: 'view', skip_reason: viewNote(view), status_at: new Date().toISOString(),
      view: { id: view.id, symbol: view.symbol, side: view.side, agrees: false } });
    await putItem(it);
    out.withdrawn.push(it.id);
  }
  if (closeOpposite) {
    const open = (await paper.positions()).filter((p) => deskViews.norm(p.symbol) === deskViews.norm(view.symbol) && p.direction !== view.side);
    for (const p of open) {
      try { const rec = await closePosition(p.id, 'closed by your kill switch'); if (rec) out.closed.push({ id: p.id, pnl: rec.pnl }); }
      catch (e) { out.failed.push({ id: p.id, error: String(e.message || e).slice(0, 120) }); }
    }
  }
  return out;
}

// Rule 4: a signal Tradepedia cancels is cancelled on the desk. A card waiting for an OK is
// withdrawn; an open trade is closed at the market (and on MT5). Tradepedia normally cancels only
// signals that never activated, which the desk never trades, so this is the safety net.
const itemIdOf = (uid) => `tp-${String(uid).slice(0, 20)}`;
async function cancelSignals(uids, { note = 'Tradepedia cancelled this signal' } = {}) {
  const out = { withdrawn: 0, closed: 0 };
  const list = [...new Set((uids || []).filter(Boolean))];
  if (!list.length) return out;
  const [open, recent] = await Promise.all([paper.positions(), recentItems(80)]);
  for (const uid of list) {
    const item = recent.find((i) => uidOf(i) === uid && i.status === 'pending') || await getItem(itemIdOf(uid));
    if (item && ['pending', 'received'].includes(item.status)) {
      Object.assign(item, { status: 'cancelled', finish_note: note, status_at: new Date().toISOString() });
      await putItem(item);
      out.withdrawn++;
    }
    for (const p of open.filter((x) => x.uid === uid || x.id === itemIdOf(uid))) {
      try {
        const q = await market.quote(p.symbol, p.uid ? { uid: p.uid } : {});
        const rec = await paper.close(p, p.direction === 'BUY' ? q.bid : q.ask, 'cancelled by Tradepedia');
        if (rec) { await mirrorCloses([rec]); out.closed++; }
      } catch (e) { /* no price now: checkStops closes it at the next check (status Cancelled) */ }
    }
  }
  return out;
}

// Cards still waiting for an OK: one Tradepedia has cancelled since is withdrawn (rule 4), one it
// has already finished can no longer be approved. At most 10 per run, read from a 5-minute cache.
async function sweepPending() {
  const items = (await recentItems(80)).filter((i) => i.status === 'pending' && uidOf(i)).slice(0, 10);
  let swept = 0;
  for (const it of items) {
    try {
      const det = await tradepedia.detail(uidOf(it), { maxAgeMs: 5 * 60000 });
      const raw = { ...(it.tp_raw || {}), ...det.raw };
      if (/cancel/i.test(String(raw.currentStatus || ''))) { await cancelSignals([uidOf(it)]); swept++; continue; }
      const ts = tpState(raw, (it.signal && it.signal.target) || 't1');
      if (ts.ended) {
        Object.assign(it, { tp_raw: raw, status: 'finished', finish_note: endedNote(ts, 'it was approved'), status_at: new Date().toISOString() });
        await putItem(it);
        swept++;
      }
    } catch (e) { /* next run */ }
  }
  return swept;
}

// Tradepedia's result notices: Cancelled ones cancel the signal on the desk, then the learner
// records every result.
const onEventsWith = (budgetMs) => async (ev) => {
  const cancelled = (ev || []).filter((e) => e && e.kind === 'cancelled').map((e) => e.uid);
  let cancel = null;
  if (cancelled.length) { try { cancel = await cancelSignals(cancelled); } catch (e) { cancel = { error: e.message }; } }
  const learnt = await learn.recordEvents(ev, { budgetMs });
  return cancel ? { ...learnt, cancel } : learnt;
};

// Stops/targets are checked at most once a minute, whoever asks (page poll or schedule).
async function manageThrottled() {
  if (await db().set(K.manageLock, 1, { nx: true, ex: 60 })) return settle();
  return [];
}

// Between the 15-minute runs: Tradepedia's new activations and its closes, every QUICK_S seconds,
// whenever the MT5 EA (every 30 s) or an open desk page checks in. Activations used to wait for
// the 15-minute run, so MT5 opened 3-25 minutes after Tradepedia's entry. Each notification is
// handled once (tradepedia.poll marks it seen), so overlapping runs are safe. Each run costs about
// 8 Redis commands plus one per open position: 120 s keeps the free Upstash plan comfortable;
// 60 s halves the lag and doubles that cost.
const QUICK_S = 120;
const RETRAIN_MS = 6 * 3600000;
let lastQuick = 0, lastScanWrite = 0;
async function quickPoll() {
  if (!tradepedia.configured() || Date.now() - lastQuick < (QUICK_S - 10) * 1000) return null;
  lastQuick = Date.now();
  if (!(await db().set(K.quickLock, 1, { nx: true, ex: QUICK_S - 5 }))) return null;
  const closed = await manageThrottled();
  if (await db().get(K.kill)) return { closed: closed.length };
  const st = await settings.get();
  const tp = await tradepedia.poll(module.exports, { target: st.target, onDetail: (d) => learn.recordDetail(d),
    onEvents: onEventsWith(20000), quiet: true });
  let swept = 0;
  try { swept = await sweepPending(); } catch (e) { /* next run */ }
  const out = { at: new Date().toISOString(), quick: true, source: 'tradepedia', closed: closed.length, created: tp.created, swept,
    notes: tp.notes, error: tp.error, symbol: tp.created.length ? tp.created.join(', ') : null,
    note: tp.error ? `Tradepedia check failed: ${tp.error}` : tp.created.length ? null : 'No newly activated Tradepedia signal' };
  // The header's "checked" time: written when something happened, otherwise every 10 minutes.
  if (tp.created.length || tp.error || closed.length || Date.now() - lastScanWrite > 600000) { await db().set(K.scan, out); lastScanWrite = Date.now(); }
  return out;
}

// What each Tradepedia card's signal went on to do (shown on cards and used by the insights).
async function refreshShadows({ limit = 25 } = {}) {
  const items = await recentItems(200);
  const due = items.filter((i) => i.source === 'tradepedia' && i.tp_raw && !(i.shadow && i.shadow.final)
    && Date.now() - Date.parse(i.created_at) > 10 * 60000 && Date.now() - Date.parse(i.created_at) < 21 * 86400000)
    .sort((a, b) => Date.parse((a.shadow && a.shadow.checked) || 0) - Date.parse((b.shadow && b.shadow.checked) || 0))
    .slice(0, limit);
  let updated = 0;
  for (let i = 0; i < due.length; i += 5) {
    await Promise.all(due.slice(i, i + 5).map(async (it) => {
      try {
        const d = await tradepedia.detail(it.signal.provider_id, { maxAgeMs: 10 * 60000 });
        const o = learn.outcome(d.raw);
        it.tp_raw = { ...it.tp_raw, ...d.raw };
        it.shadow = o ? { r: o.r, rr: o.rr, status: o.status, final: o.final, checked: new Date().toISOString() } : null;
        await putItem(it);
        updated++;
      } catch (e) { /* try again next run */ }
    }));
  }
  return updated;
}

// Learning upkeep, spread over the 15-minute runs: outcomes, history harvest, daily retrain.
async function upkeep({ budgetMs = 90000 } = {}) {
  const started = Date.now();
  const out = {};
  try { out.shadows = await refreshShadows(); } catch (e) { out.shadows_error = e.message; }
  try { out.open = await learn.refreshOpen({ limit: 60, budgetMs: 30000 }); } catch (e) { out.open_error = e.message; }
  const left = budgetMs - (Date.now() - started);
  if (left > 20000) {
    try {
      const h = (await db().get(K.mlHarvest)) || {};
      if (!h.done || (h.queue && h.queue.length)) out.harvest = await learn.harvest({ budgetMs: left - 10000 });
    } catch (e) { out.harvest_error = e.message; }
  }
  const st = await settings.get();
  // The learning data (~1 KB a signal, up to 2,500) is loaded at most once per run and shared. Since
  // 6 Dec results arrive all day (about 1,000 signals a day), so the model re-learns every 6 hours
  // and the rulebook at most hourly: every 25 minutes would read ~4 GB a month from Redis.
  let rows = null;
  const load = async () => rows || (rows = await learn.allRows());
  try {
    const m = await learn.loadModel();
    // (no l2 in its metrics = trained before the calibrated model of 6 Dec: re-learn once)
    const stale = !m || Date.now() - Date.parse(m.trained_at) > RETRAIN_MS || m.target !== st.target || !(m.metrics && m.metrics.l2);
    if (stale) out.retrain = await learn.retrain(st.target, { minProb: st.minProb, minEV: st.minEV, rows: await load() });
  } catch (e) { out.retrain_error = e.message; }
  // The rulebook takes its 0.01 steps from the signals that finished since it was last built.
  try {
    const book = await rulebook.load();
    const age = book ? Date.now() - Date.parse(book.built_at) : Infinity;
    const fresh = out.open && out.open.finished > 0;
    if (!book || !book.track || book.target !== st.target || age > 3 * 3600000 || (fresh && age > 60 * 60000)) {
      out.pruned = await learn.pruneRows(await load());
      const b = await rulebook.rebuild({ target: st.target, minEV: st.minEV, rows: await load() });
      out.rulebook = { steps: b.steps, ready: b.track.ready };
    }
  } catch (e) { out.rulebook_error = e.message; }
  return out;
}

// The 15-minute run: settle stops/targets, follow the profile, read new signals, learn.
async function hourly({ manual = false, now = new Date(), slotMin = 15 } = {}) {
  const closed = await settle();
  if (!manual) {
    // one scan per slot: 15 minutes for the schedule; 2 minutes for the TradingView webhook (14 Dec), which has its own
    // gap too (api/tv-hook.js). The two use separate slot keys, so the backup schedule never blocks the webhook.
    const m = slotMin === 15 ? 15 : Math.max(1, Math.min(15, slotMin));
    const slot = m === 15 ? `${now.toISOString().slice(0, 13)}:${Math.floor(now.getUTCMinutes() / 15)}`
      : `${now.toISOString().slice(0, 13)}:m${m}:${Math.floor(now.getUTCMinutes() / m)}`;
    const fresh = await db().set(K.scanLock(slot), 1, { nx: true, ex: 7200 });
    if (!fresh) return { skipped: `already ran in this ${m}-minute slot`, closed: closed.length };
  }
  const summary = { at: now.toISOString(), manual, closed: closed.length, proposed: null, symbol: null, skipped: [] };
  // the slow jobs (profile sync ~70 KB, learning upkeep) at most every ~15 minutes, even with the 2-5 minute webhook (Upstash
  // bandwidth, 15 Dec); a press of Check now still syncs the profile
  const slow = manual || !!(await db().set('trade:slow15', 1, { nx: true, ex: 840 }));
  if (tradepedia.configured() && slow) {
    try { const p = await tradepedia.syncProfile(); summary.profile = p.name; } catch (e) { summary.profile_error = e.message.slice(0, 120); }
  }
  if (await db().get(K.kill)) {
    summary.note = 'Trading is stopped, so no new signal was proposed';
    await db().set(K.scan, summary);
    return summary;
  }
  if (tradepedia.configured()) {                 // real signals replace the stand-in trend rule
    const st = await settings.get();
    const tp = await tradepedia.poll(module.exports, { target: st.target, onDetail: (d) => learn.recordDetail(d),
      onEvents: onEventsWith(40000) });
    try { summary.swept = await sweepPending(); } catch (e) { /* next run */ }
    Object.assign(summary, { source: 'tradepedia', created: tp.created, notes: tp.notes, error: tp.error,
      symbol: tp.created.length ? tp.created.join(', ') : null,
      note: tp.error ? `Tradepedia check failed: ${tp.error}` : tp.created.length ? null : 'No newly activated Tradepedia signal' });
    await db().set(K.scan, summary);
    if (!manual && slow) summary.learn = await upkeep();
    return summary;
  }
  const [open, items, account] = await Promise.all([paper.positions(), recentItems(40), paper.snapshot()]);
  const busy = new Set([...open.map((p) => p.symbol),
    ...items.filter((i) => i.status === 'pending').map((i) => i.broker_symbol)]);
  const setups = (await Promise.all(Object.keys(INSTRUMENTS).filter((s) => INSTRUMENTS[s].yahoo).map(async (sym) => {
    try { return strategy.setup(sym, (await market.hourly(sym)).candles, INSTRUMENTS[sym].digits, now.getTime()); }
    catch (e) { return null; }
  }))).filter(Boolean).filter((s) => !busy.has(s.symbol)).sort((a, b) => b.score - a.score);
  summary.setups = setups.length;

  for (const s of setups) {
    const item = { id: newId(now), source: 'strategy', created_at: now.toISOString(), status: 'received',
      signal: { symbol: s.symbol, direction: s.direction, entry: s.entry, sl: s.sl, tp: s.tp, note: s.reason } };
    const { ctx } = await context(item, { account });
    const dry = evaluate(ctx);
    if (dry.action === 'REJECT' || dry.action === 'SUSPEND') {
      summary.skipped.push(`${s.symbol}: ${[...dry.suspends, ...dry.rejects][0]}`);
      continue;
    }
    const done = await assess(item);
    summary.proposed = done.id;
    summary.symbol = s.symbol;
    break;
  }
  if (!summary.proposed) {
    summary.note = setups.length ? 'No setup passed the risk rules this hour' : 'No trend setup on any instrument this hour';
  }
  summary.skipped = summary.skipped.slice(0, 6);
  await db().set(K.scan, summary);
  return summary;
}

module.exports = { assess, approve, closePosition, setView, priceNow, cancelSignals, sweepPending, manageThrottled, quickPoll, mirrorCloses, settle, hourly, upkeep, refreshShadows, fingerprint, toSignal, uidOf,
  tpState, activationFill, reopenPlan: async (id, t) => { const p = await reopenPlan(id, t); return p.error ? p : publicPlan(p); }, reopen };
