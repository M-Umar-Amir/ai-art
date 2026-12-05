// Cloud trading engine: assesses signals, executes approvals on the paper
// account, runs the 15-minute job. No PC needed. When the MT5 bridge is on,
// every paper fill is also queued for the MT5 Expert Advisor (demo account).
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
    : r > 0 ? `reached ${target.toUpperCase()}` : 'ended the signal';
  return { act, ended: true, at, how };
}
const endedNote = (ts, when) => `Tradepedia ${ts.how}${ts.at ? ` at ${hhmm(ts.at)} UTC` : ''}, before ${when}, so it was not traded (no trades after the fact)`;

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

const uidOf = (item) => (item.source === 'tradepedia' && item.signal && item.signal.provider_id) || null;
const rulesFor = (st) => ({ ...RULES, targetPct: st.riskPct, maxOpenRiskPct: st.maxOpenRisk });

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
    isDuplicate: !!isDuplicate, connected, now: new Date(), killSwitch: !!kill, fillAt: af ? af.price : null };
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
async function assess(item) {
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
  if (d.action === 'EXECUTE' || d.action === 'NEEDS_APPROVAL') await db().set(K.fp(fp), item.id, { ex: 3 * DAY });
  if (d.action === 'EXECUTE') await fill(item, d, ctx, st);
  else if (d.action === 'NEEDS_APPROVAL') {
    const onlyAutoOff = d.reviews.every((r) => /switched off/.test(r));
    // Autopilot follows the model, or the rulebook (Settings), once that one has passed its check.
    const ml = item.ml, rb = item.rb;
    const sign = (v) => (v > 0 ? '+' : '');
    const judge = st.autoBy === 'rulebook'
      ? (rb && rb.ready ? { by: 'rulebook', ok: rb.ev >= st.minEV, why: `rulebook: expected ${sign(rb.ev)}${rb.ev}R` } : null)
      : (ml && ml.ready && ml.ev != null ? { by: 'model', ok: ml.p >= st.minProb && ml.ev >= st.minEV,
        why: `model: ${Math.round(ml.p * 100)}% chance of the target, expected ${sign(ml.ev)}${ml.ev}R` } : null);
    if (st.autopilot && onlyAutoOff && judge) {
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

async function closePosition(id) {
  const p = (await paper.positions()).find((x) => x.id === id);
  if (!p) return null;
  const q = await market.quote(p.symbol, p.uid ? { uid: p.uid } : {});
  const rec = await paper.close(p, p.direction === 'BUY' ? q.bid : q.ask, 'closed manually');
  if (rec) await mirrorCloses([rec]);
  return rec;
}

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
let lastQuick = 0, lastScanWrite = 0;
async function quickPoll() {
  if (!tradepedia.configured() || Date.now() - lastQuick < (QUICK_S - 10) * 1000) return null;
  lastQuick = Date.now();
  if (!(await db().set(K.quickLock, 1, { nx: true, ex: QUICK_S - 5 }))) return null;
  const closed = await manageThrottled();
  if (await db().get(K.kill)) return { closed: closed.length };
  const st = await settings.get();
  const tp = await tradepedia.poll(module.exports, { target: st.target, onDetail: (d) => learn.recordDetail(d), quiet: true });
  const out = { at: new Date().toISOString(), quick: true, source: 'tradepedia', closed: closed.length, created: tp.created,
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
  try { out.open = await learn.refreshOpen({ limit: 30, budgetMs: 30000 }); } catch (e) { out.open_error = e.message; }
  const left = budgetMs - (Date.now() - started);
  if (left > 20000) {
    try {
      const h = (await db().get(K.mlHarvest)) || {};
      if (!h.done || (h.queue && h.queue.length)) out.harvest = await learn.harvest({ budgetMs: left - 10000 });
    } catch (e) { out.harvest_error = e.message; }
  }
  const st = await settings.get();
  try {
    const m = await learn.loadModel();
    if (!m || Date.now() - Date.parse(m.trained_at) > 20 * 3600000 || m.target !== st.target) out.retrain = await learn.retrain(st.target);
  } catch (e) { out.retrain_error = e.message; }
  // The rulebook takes its 0.01 steps from the signals that finished since it was last built.
  try {
    const book = await rulebook.load();
    const age = book ? Date.now() - Date.parse(book.built_at) : Infinity;
    const fresh = out.open && out.open.finished > 0;
    if (!book || !book.track || book.target !== st.target || age > 3 * 3600000 || (fresh && age > 25 * 60000)) {
      const rows = await learn.allRows();
      out.pruned = await learn.pruneRows(rows);
      const b = await rulebook.rebuild({ target: st.target, minEV: st.minEV, rows });
      out.rulebook = { steps: b.steps, ready: b.track.ready };
    }
  } catch (e) { out.rulebook_error = e.message; }
  return out;
}

// The 15-minute run: settle stops/targets, follow the profile, read new signals, learn.
async function hourly({ manual = false, now = new Date() } = {}) {
  const closed = await settle();
  if (!manual) {
    const slot = `${now.toISOString().slice(0, 13)}:${Math.floor(now.getUTCMinutes() / 15)}`;
    const fresh = await db().set(K.scanLock(slot), 1, { nx: true, ex: 7200 });
    if (!fresh) return { skipped: 'already ran in this 15-minute slot', closed: closed.length };
  }
  const summary = { at: now.toISOString(), manual, closed: closed.length, proposed: null, symbol: null, skipped: [] };
  if (tradepedia.configured()) {
    try { const p = await tradepedia.syncProfile(); summary.profile = p.name; } catch (e) { summary.profile_error = e.message.slice(0, 120); }
  }
  if (await db().get(K.kill)) {
    summary.note = 'Trading is stopped, so no new signal was proposed';
    await db().set(K.scan, summary);
    return summary;
  }
  if (tradepedia.configured()) {                 // real signals replace the stand-in trend rule
    const st = await settings.get();
    const tp = await tradepedia.poll(module.exports, { target: st.target, onDetail: (d) => learn.recordDetail(d) });
    Object.assign(summary, { source: 'tradepedia', created: tp.created, notes: tp.notes, error: tp.error,
      symbol: tp.created.length ? tp.created.join(', ') : null,
      note: tp.error ? `Tradepedia check failed: ${tp.error}` : tp.created.length ? null : 'No newly activated Tradepedia signal' });
    await db().set(K.scan, summary);
    if (!manual) summary.learn = await upkeep();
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

module.exports = { assess, approve, closePosition, manageThrottled, quickPoll, mirrorCloses, settle, hourly, upkeep, refreshShadows, fingerprint, toSignal, uidOf,
  tpState, activationFill };
