// Upstash Redis access and the signal ("item") records shown on epical.art/trade.

const K = {
  item: (id) => `trade:item:${id}`,
  index: 'trade:index',        // zset of item ids by created time
  todo: 'trade:todo',          // zset: items an MT5 agent must act on (unused in paper mode)
  agent: 'trade:agent',        // last PC-agent heartbeat
  kill: 'trade:kill',
  fp: (f) => `trade:fp:${f}`,  // duplicate protection
  scan: 'trade:lastscan',
  scanLock: (hour) => `trade:scanlock:${hour}`,
  manageLock: 'trade:managelock',
  quickLock: 'trade:quicklock', // between-runs Tradepedia check, at most once a minute
  balance: 'paper:balance',
  meta: 'paper:meta',
  positions: 'paper:positions', // hash id -> position
  closed: 'paper:closed',       // list of closed trades, newest first
  px: (sym, kind) => `px:${kind}:${sym}`,
  settings: 'trade:settings',
  inbox: 'ea:inbox',            // orders/closes waiting for the MT5 Expert Advisor
  eaStatus: 'ea:status',        // last account/positions report from the EA
  mlRows: 'ml:rows',            // hash uid -> signal features + outcome (learning data)
  mlOpen: 'ml:open',            // zset of uids whose outcome is not final yet
  mlModel: 'ml:model',
  mlHarvest: 'ml:harvest',
  insights: 'ml:insights',
  rulebook: 'ml:rulebook',      // learned rule weights (api/_lib/rulebook.js)
  rulebookBrief: 'ml:rulebook:brief',
};
const ITEM_TTL = 60 * 60 * 24 * 30;

let redis;
function db() {
  if (!redis) {
    const { Redis } = require('@upstash/redis');   // loaded lazily so unit tests need no network client
    redis = new Redis({
      url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return redis;
}

const validId = (id) => /^[A-Za-z0-9_-]{6,40}$/.test(String(id || ''));
async function getItem(id) { return validId(id) ? db().get(K.item(id)) : null; }
async function putItem(item) { await db().set(K.item(item.id), item, { ex: ITEM_TTL }); }

async function addItem(item) {
  await putItem(item);
  await db().zadd(K.index, { score: Date.parse(item.created_at), member: item.id });
  await db().zremrangebyrank(K.index, 0, -501);
}

function newId(now = new Date()) {
  const rand = require('crypto').randomBytes(4).toString('hex');
  return `${now.toISOString().slice(0, 13).replace(/[-T]/g, '')}-${rand}`;
}

function expireIfLate(item, nowMs) {
  if (item && item.status === 'pending' && item.expires_at && Date.parse(item.expires_at) < nowMs) {
    item.status = 'expired';
    item.status_at = new Date(nowMs).toISOString();
    return true;
  }
  return false;
}

async function recentItems(limit = 40) {
  const ids = await db().zrange(K.index, 0, limit - 1, { rev: true });
  const items = ids.length ? ((await db().mget(...ids.map((id) => K.item(id)))) || []).filter(Boolean) : [];
  const now = Date.now();
  await Promise.all(items.filter((it) => expireIfLate(it, now)).map(putItem));
  return items;
}

module.exports = { K, db, getItem, putItem, addItem, newId, expireIfLate, recentItems, validId };
