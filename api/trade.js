// /api/trade — approval queue between the phone (epical.art/trade) and the
// trading agent on the home PC (D:/ai-art/trading-automation/scripts/agent.py).
//
// The PC never accepts inbound connections: it polls `sync` every few seconds.
// Two separate secrets:
//   TRADE_APPROVER_KEY  phone: list, approve/deny, enter a signal, kill switch
//   TRADE_AGENT_TOKEN   PC:    sync (heartbeat + work queue), report results
// The agent re-checks every hard risk limit on fresh prices before it sends an
// order, so an approval here can never push a trade past the rule book.
const crypto = require('crypto');
const { Redis } = require('@upstash/redis');
const { metric } = require('@vercel/functions');

const K = {
  item: (id) => `trade:item:${id}`,
  index: 'trade:index',  // zset of item ids by created time
  todo: 'trade:todo',    // zset of item ids the agent must act on
  agent: 'trade:agent',  // last heartbeat (expires)
  kill: 'trade:kill',
};
const ITEM_TTL = 60 * 60 * 24 * 30;   // keep history 30 days
const HEARTBEAT_TTL = 90;             // agent counts as offline after 90 s
const HISTORY = 40;

// Who may move an item from one status to the next.
const AGENT_MOVES = {
  none: ['pending', 'rejected', 'suspended', 'executed', 'failed'],
  received: ['pending', 'rejected', 'suspended', 'executed', 'failed'],
  pending: ['expired'],
  approved: ['executed', 'failed', 'blocked'],
};
const AGENT_FIELDS = ['broker_symbol', 'volume', 'risk_amount', 'risk_pct', 'entry_used',
  'currency', 'reviews', 'rejects', 'suspends', 'expires_at', 'result', 'source', 'signal'];

let redis;
function db() {
  if (!redis) {
    redis = new Redis({
      url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return redis;
}

function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function role(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  const token = m && m[1].trim();
  if (sameSecret(token, process.env.TRADE_AGENT_TOKEN)) return 'agent';
  if (sameSecret(token, process.env.TRADE_APPROVER_KEY)) return 'approver';
  return null;
}

function body(req) {
  let b = req.body;
  if (!b || typeof b === 'string') {
    try { b = JSON.parse(b || '{}'); } catch (e) { b = {}; }
  }
  return b;
}

const num = (v) => (v === null || v === undefined || v === '' ? null
  : Number.isFinite(Number(v)) ? Number(v) : NaN);

async function getItem(id) {
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(String(id || ''))) return null;
  return db().get(K.item(id));
}

async function putItem(item) {
  await db().set(K.item(item.id), item, { ex: ITEM_TTL });
}

function expireIfLate(item, now) {
  if (item && item.status === 'pending' && item.expires_at && Date.parse(item.expires_at) < now) {
    item.status = 'expired';
    item.status_at = new Date(now).toISOString();
    return true;
  }
  return false;
}

// ---- approver -----------------------------------------------------------
async function state(res) {
  const now = Date.now();
  const ids = await db().zrange(K.index, 0, HISTORY - 1, { rev: true });
  const [agent, kill, ...items] = await Promise.all([
    db().get(K.agent), db().get(K.kill), ...ids.map((id) => db().get(K.item(id))),
  ]);
  const list = items.filter(Boolean);
  await Promise.all(list.filter((it) => expireIfLate(it, now)).map(putItem));
  res.status(200).json({ now: new Date(now).toISOString(), agent: agent || null, kill: !!kill, items: list });
}

async function decide(res, b) {
  const decision = b.decision === 'approve' ? 'approved' : b.decision === 'deny' ? 'denied' : null;
  if (!decision) return res.status(400).json({ error: 'decision must be approve or deny' });
  const item = await getItem(b.id);
  if (!item) return res.status(404).json({ error: 'no such signal' });
  const now = Date.now();
  if (expireIfLate(item, now)) {
    await putItem(item);
    return res.status(409).json({ error: 'approval window has closed', item });
  }
  if (item.status !== 'pending') return res.status(409).json({ error: `already ${item.status}`, item });
  Object.assign(item, { status: decision, status_at: new Date(now).toISOString(),
    decided_at: new Date(now).toISOString() });
  await putItem(item);
  if (decision === 'approved') await db().zadd(K.todo, { score: now, member: item.id });
  metric('trade.decisions', 1, { outcome: decision });
  res.status(200).json({ ok: true, item });
}

async function newSignal(res, b) {
  const symbol = String(b.symbol || '').trim().toUpperCase();
  const direction = String(b.direction || '').toUpperCase();
  const [entry, sl, tp] = [num(b.entry), num(b.sl), num(b.tp)];
  if (!/^[A-Z0-9/._-]{3,20}$/.test(symbol)) return res.status(400).json({ error: 'symbol looks wrong' });
  if (!['BUY', 'SELL'].includes(direction)) return res.status(400).json({ error: 'direction must be BUY or SELL' });
  if ([entry, sl, tp].some((v) => Number.isNaN(v) || (v !== null && v <= 0))) {
    return res.status(400).json({ error: 'prices must be positive numbers' });
  }
  const now = new Date();
  const id = `${now.toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(4).toString('hex')}`;
  const item = {
    id, source: 'manual', created_at: now.toISOString(), status: 'received', status_at: now.toISOString(),
    signal: { symbol, direction, entry, sl, tp, note: String(b.note || '').slice(0, 200) },
  };
  await putItem(item);
  await Promise.all([
    db().zadd(K.index, { score: now.getTime(), member: id }),
    db().zadd(K.todo, { score: now.getTime(), member: id }),
  ]);
  await db().zremrangebyrank(K.index, 0, -201);
  res.status(200).json({ ok: true, item });
}

async function setKill(res, b) {
  if (b.on) await db().set(K.kill, new Date().toISOString());
  else await db().del(K.kill);
  metric('trade.kill_switch', 1, { outcome: b.on ? 'on' : 'off' });
  res.status(200).json({ ok: true, kill: !!b.on });
}

// ---- agent ----------------------------------------------------------------
async function sync(res, b) {
  const beat = { ...(b.status || {}), seen_at: new Date().toISOString() };
  await db().set(K.agent, beat, { ex: HEARTBEAT_TTL });
  const ids = await db().zrange(K.todo, 0, 19);
  const items = (await Promise.all(ids.map((id) => db().get(K.item(id))))).filter(Boolean);
  const stale = ids.filter((id) => !items.find((it) => it.id === id));
  if (stale.length) await db().zrem(K.todo, ...stale);
  const kill = await db().get(K.kill);
  res.status(200).json({ kill: !!kill, todo: items });
}

async function report(res, b) {
  const incoming = b.item || {};
  let item = await getItem(incoming.id);
  const from = item ? item.status : 'none';
  const to = incoming.status;
  if (!(AGENT_MOVES[from] || []).includes(to)) {
    return res.status(409).json({ error: `cannot move ${from} -> ${to}`, item });
  }
  const now = new Date().toISOString();
  if (!item) {
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(String(incoming.id || ''))) return res.status(400).json({ error: 'bad id' });
    item = { id: incoming.id, created_at: now, source: 'tradepedia' };
    await db().zadd(K.index, { score: Date.now(), member: item.id });
  }
  for (const f of AGENT_FIELDS) if (incoming[f] !== undefined) item[f] = incoming[f];
  Object.assign(item, { status: to, status_at: now });
  await putItem(item);
  await db().zrem(K.todo, item.id);
  metric('trade.agent_reports', 1, { outcome: to });
  res.status(200).json({ ok: true, item });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const who = role(req);
  if (!who) return res.status(401).json({ error: 'not authorised' });
  const op = String(req.query.op || '');
  const b = req.method === 'POST' ? body(req) : {};
  try {
    if (who === 'approver') {
      if (op === 'state' && req.method === 'GET') return await state(res);
      if (op === 'decide' && req.method === 'POST') return await decide(res, b);
      if (op === 'signal' && req.method === 'POST') return await newSignal(res, b);
      if (op === 'kill' && req.method === 'POST') return await setKill(res, b);
    } else {
      if (op === 'sync' && req.method === 'POST') return await sync(res, b);
      if (op === 'report' && req.method === 'POST') return await report(res, b);
    }
    return res.status(404).json({ error: 'unknown operation' });
  } catch (err) {
    console.error('[trade]', op, err);
    return res.status(500).json({ error: 'server error' });
  }
};
