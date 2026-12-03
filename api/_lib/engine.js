// Cloud trading engine: assesses signals, executes approvals on the paper
// account, runs the hourly scan. No PC or MT5 needed.
const crypto = require('crypto');
const { K, db, putItem, addItem, newId, recentItems } = require('./store');
const { INSTRUMENTS, resolve, spec, marginPerLot } = require('./instruments');
const { RULES, evaluate } = require('./risk');
const market = require('./market');
const paper = require('./paper');
const strategy = require('./strategy');
const tradepedia = require('./tradepedia');

const DAY = 86400;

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

async function context(sig, { isDuplicate, account } = {}) {
  const { symbol, confident } = resolve(sig.symbol);
  let quote = null, connected = true, sp = null, margin = null;
  if (symbol) {
    try { quote = await market.quote(symbol); } catch (e) { connected = false; }
    sp = spec(symbol, quote ? quote.mid : (sig.entry || sig.sl || 1));
    if (quote) margin = marginPerLot(symbol, sig.direction === 'BUY' ? quote.ask : quote.bid);
  }
  const [acct, kill, dailyLoss] = await Promise.all([account || paper.snapshot(), db().get(K.kill), paper.todaysLoss()]);
  const ctx = { signal: sig, spec: sp, mappingConfident: confident, quote, equity: acct.equity,
    freeMargin: acct.free_margin, marginPerLot: margin, openRisk: acct.open_risk, dailyLoss,
    isDuplicate: !!isDuplicate, connected, now: new Date(), killSwitch: !!kill };
  return { ctx, symbol };
}

function fields(d, symbol) {
  const s = d.sizing && d.sizing.ok ? d.sizing : null;
  return { broker_symbol: symbol, currency: 'USD', volume: s ? s.volume : null,
    risk_amount: s ? Number(s.riskAmount.toFixed(2)) : null, risk_pct: s ? Number(s.riskPct.toFixed(2)) : null,
    entry_used: d.entryUsed, reviews: d.reviews, rejects: d.rejects, suspends: d.suspends };
}

async function fill(item, d, ctx) {
  const price = item.signal.direction === 'BUY' ? ctx.quote.ask : ctx.quote.bid;
  const p = await paper.open({ item, volume: d.sizing.volume, fill: price, riskAmount: d.sizing.riskAmount });
  item.status = 'executed';
  item.result = { ticket: p.id, price: p.entry, volume: p.volume, message: 'filled on the paper account' };
}

// New signal (typed on the page, or from the hourly scan): size it and decide.
async function assess(item) {
  const sig = toSignal(item);
  const fp = fingerprint(item.signal);
  const { ctx, symbol } = await context(sig, { isDuplicate: !!(await db().get(K.fp(fp))) });
  const d = evaluate(ctx);
  Object.assign(item, fields(d, symbol));
  const now = new Date();
  if (d.action === 'EXECUTE' || d.action === 'NEEDS_APPROVAL') await db().set(K.fp(fp), item.id, { ex: 3 * DAY });
  if (d.action === 'EXECUTE') await fill(item, d, ctx);
  else if (d.action === 'NEEDS_APPROVAL') {
    let deadline = now.getTime() + RULES.approvalWindowMinutes * 60000;
    if (sig.expiresAt) deadline = Math.min(deadline, sig.expiresAt.getTime());
    item.status = 'pending';
    item.expires_at = new Date(deadline).toISOString();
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
    item.decided_at = new Date().toISOString();
    const { ctx, symbol } = await context(toSignal(item), { isDuplicate: false });
    const d = evaluate(ctx, { approved: true });
    Object.assign(item, fields(d, symbol));
    if (d.action === 'EXECUTE') await fill(item, d, ctx);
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
  const q = await market.quote(p.symbol);
  return paper.close(p, p.direction === 'BUY' ? q.bid : q.ask, 'closed manually');
}

// Stops/targets are checked at most once a minute, whoever asks (page poll or schedule).
async function manageThrottled() {
  if (await db().set(K.manageLock, 1, { nx: true, ex: 60 })) return paper.checkStops();
  return [];
}

// The hourly run: settle stops/targets, then propose the strongest eligible setup.
async function hourly({ manual = false, now = new Date() } = {}) {
  const closed = await paper.checkStops();
  if (!manual) {
    const slot = `${now.toISOString().slice(0, 13)}:${Math.floor(now.getUTCMinutes() / 15)}`;
    const fresh = await db().set(K.scanLock(slot), 1, { nx: true, ex: 7200 });
    if (!fresh) return { skipped: 'already ran in this 15-minute slot', closed: closed.length };
  }
  const summary = { at: now.toISOString(), manual, closed: closed.length, proposed: null, symbol: null, skipped: [] };
  if (await db().get(K.kill)) {
    summary.note = 'Trading is stopped, so no new signal was proposed';
    await db().set(K.scan, summary);
    return summary;
  }
  if (tradepedia.configured()) {                 // real signals replace the stand-in trend rule
    const tp = await tradepedia.poll(module.exports);
    Object.assign(summary, { source: 'tradepedia', created: tp.created, notes: tp.notes, error: tp.error,
      symbol: tp.created.length ? tp.created.join(', ') : null,
      note: tp.error ? `Tradepedia check failed: ${tp.error}` : tp.created.length ? null : 'No newly activated Tradepedia signal' });
    await db().set(K.scan, summary);
    return summary;
  }
  const [open, items, account] = await Promise.all([paper.positions(), recentItems(40), paper.snapshot()]);
  const busy = new Set([...open.map((p) => p.symbol),
    ...items.filter((i) => i.status === 'pending').map((i) => i.broker_symbol)]);
  const setups = (await Promise.all(Object.keys(INSTRUMENTS).map(async (sym) => {
    try { return strategy.setup(sym, (await market.hourly(sym)).candles, INSTRUMENTS[sym].digits, now.getTime()); }
    catch (e) { return null; }
  }))).filter(Boolean).filter((s) => !busy.has(s.symbol)).sort((a, b) => b.score - a.score);
  summary.setups = setups.length;

  for (const s of setups) {
    const item = { id: newId(now), source: 'strategy', created_at: now.toISOString(), status: 'received',
      signal: { symbol: s.symbol, direction: s.direction, entry: s.entry, sl: s.sl, tp: s.tp, note: s.reason } };
    const { ctx } = await context(toSignal(item), { account });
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

module.exports = { assess, approve, closePosition, manageThrottled, hourly, fingerprint, toSignal };
