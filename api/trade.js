// /api/trade — backend for epical.art/trade (approve/deny desk).
// Runs fully in the cloud: signals are sized against the 1-2% rule book and
// approvals fill on the internal $1,000 paper account. The hourly scan lives
// in api/trade-hourly.mjs. The agent ops (sync/report) are kept for the later
// XM/MT5 stage and are unused in paper mode.
//   TRADE_APPROVER_KEY  phone: state, decide, signal, close, scan, kill
//   TRADE_AGENT_TOKEN   PC agent (MT5 stage): sync, report
const crypto = require('crypto');
const { metric } = require('@vercel/functions');
const { K, db, getItem, putItem, newId, expireIfLate, recentItems, validId } = require('./_lib/store');
const engine = require('./_lib/engine');
const paper = require('./_lib/paper');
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

// ---- approver ---------------------------------------------------------------
async function state(res) {
  await engine.manageThrottled();
  const [items, account, closed, kill, lastscan, agent] = await Promise.all([
    recentItems(40), paper.snapshot(), db().lrange(K.closed, 0, 19), db().get(K.kill), db().get(K.scan), db().get(K.agent)]);
  res.status(200).json({ now: new Date().toISOString(), mode: 'paper', kill: !!kill, lastscan: lastscan || null,
    rules: { min: RULES.minPct, max: RULES.maxPct, window: RULES.approvalWindowMinutes },
    account, closed: closed || [], items, agent: agent || null });
}

async function decide(res, b) {
  const decision = b.decision === 'approve' ? 'approved' : b.decision === 'deny' ? 'denied' : null;
  if (!decision) return res.status(400).json({ error: 'decision must be approve or deny' });
  const item = await getItem(b.id);
  if (!item) return res.status(404).json({ error: 'no such signal' });
  if (expireIfLate(item, Date.now())) {
    await putItem(item);
    return res.status(409).json({ error: 'the approval window has closed', item });
  }
  if (item.status !== 'pending') return res.status(409).json({ error: `already ${item.status}`, item });
  if (decision === 'denied') {
    Object.assign(item, { status: 'denied', status_at: new Date().toISOString(), decided_at: new Date().toISOString() });
    await putItem(item);
    metric('trade.decisions', 1, { outcome: 'denied' });
    return res.status(200).json({ ok: true, item });
  }
  const out = await engine.approve(item);
  if (out.conflict) return res.status(409).json({ error: out.conflict });
  metric('trade.decisions', 1, { outcome: out.item.status });
  res.status(200).json({ ok: true, item: out.item });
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
  res.status(200).json({ ok: true, item: done });
}

async function closeTrade(res, b) {
  if (!validId(b.id)) return res.status(400).json({ error: 'bad id' });
  const rec = await engine.closePosition(b.id);
  if (!rec) return res.status(404).json({ error: 'position is not open' });
  res.status(200).json({ ok: true, closed: rec });
}

async function scanNow(res) {
  const lock = await db().set('trade:manualscan', 1, { nx: true, ex: 120 });
  if (!lock) return res.status(429).json({ error: 'a scan ran less than 2 minutes ago' });
  const summary = await engine.hourly({ manual: true });
  res.status(200).json({ ok: true, summary });
}

async function setKill(res, b) {
  if (b.on) await db().set(K.kill, new Date().toISOString());
  else await db().del(K.kill);
  metric('trade.kill_switch', 1, { outcome: b.on ? 'on' : 'off' });
  res.status(200).json({ ok: true, kill: !!b.on });
}

// ---- PC agent (MT5 stage) ---------------------------------------------------------
const AGENT_MOVES = { none: ['pending', 'rejected', 'suspended', 'executed', 'failed'],
  received: ['pending', 'rejected', 'suspended', 'executed', 'failed'], pending: ['expired'],
  approved: ['executed', 'failed', 'blocked'] };
const AGENT_FIELDS = ['broker_symbol', 'volume', 'risk_amount', 'risk_pct', 'entry_used', 'currency',
  'reviews', 'rejects', 'suspends', 'expires_at', 'result', 'source', 'signal'];

async function sync(res, b) {
  await db().set(K.agent, { ...(b.status || {}), seen_at: new Date().toISOString() }, { ex: 90 });
  const ids = await db().zrange(K.todo, 0, 19);
  const items = (await Promise.all(ids.map((id) => db().get(K.item(id))))).filter(Boolean);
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

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const who = role(req);
  if (!who) return res.status(401).json({ error: 'not authorised' });
  const op = String(req.query.op || '');
  const b = req.method === 'POST' ? body(req) : {};
  const started = Date.now();
  try {
    if (who === 'approver') {
      if (op === 'state' && req.method === 'GET') return await state(res);
      if (op === 'decide' && req.method === 'POST') return await decide(res, b);
      if (op === 'signal' && req.method === 'POST') return await newSignal(res, b);
      if (op === 'close' && req.method === 'POST') return await closeTrade(res, b);
      if (op === 'scan' && req.method === 'POST') return await scanNow(res);
      if (op === 'kill' && req.method === 'POST') return await setKill(res, b);
    } else {
      if (op === 'sync' && req.method === 'POST') return await sync(res, b);
      if (op === 'report' && req.method === 'POST') return await report(res, b);
    }
    return res.status(404).json({ error: 'unknown operation' });
  } catch (err) {
    console.error('[trade]', op, err);
    return res.status(500).json({ error: String(err && err.message || 'server error').slice(0, 200) });
  } finally {
    metric('trade.api.duration_ms', Date.now() - started, { op: op || 'none' });
  }
};
