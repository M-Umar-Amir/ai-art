// "Not sure? Ask me" (user, 13 Dec 2026: "add a feature for all bots where if they are not confident then give me a mobile
// notification with question and two buttons to which i click for an answer"; no answer = skip after 15 minutes).
//
// A bot is "not sure" about a CLOSE CALL: a setup that just missed its own rule (each engine decides what that means:
// closeCall below). Instead of skipping it, the bot asks the phone(s) that turned on alerts on epical.art/trade:
// "Gold · Sell at 3,812 · stop 3,840 · take it?" with two buttons. Yes = the bot takes it at its NORMAL risk, at the price
// when you answer (refused if the price has run too far or past the stop). No, or no answer in 15 minutes = skipped.
// The bot's own trades and its 20-a-day extras are unchanged.
//
// Limits: one question per bot per check, at most PER_BOT_DAY per bot and PER_DAY in all a day, never the same market and
// side twice a day for one bot. Scalpers never ask (their trades last minutes).
//
// Keys: ask:q:<id> (the question, 1 day), ask:day:<yyyy-mm-dd> (hash: counts and asked markets), push:subs (hash: phones).
// Phones: Web Push (VAPID keys in env VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY). Android shows the two buttons in the
// notification; iPhone (Home Screen web app) shows none, so a tap opens /trade/ask with two big buttons.
const crypto = require('crypto');
const { db } = require('./store');

const TTL_MS = 15 * 60000;
const PER_BOT_DAY = 3, PER_DAY = 12;
const K = { q: (id) => `ask:q:${id}`, day: (d) => `ask:day:${d}`, subs: 'push:subs', lastTest: 'ask:test:last' };
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Which near misses are close calls (score = the engine's near-miss score; see ownsignals.near and versions.js).
//   chart readers: the textbook Elliott setup that passed 2 of its 3 extra checks (score 14)
//   dollar bots: a clear dollar link, but the dollar moved 70-100% of the rule's minimum
//   Tradepedia versions: target 1 at least 2x the stop, strength one below the version's minimum (score 11)
function closeCall(c, kind) {
  if (!c) return false;
  if (kind === 'chart') return c.score >= 14 && c.score < 20;
  if (kind === 'usd') return c.closeUsd === true;
  if (kind === 'tp') return c.score === 11;
  return false;
}

// dollar bots: the link is clear but the dollar moved 70-100% of the rule's 0.1% minimum (dollar.js RULE.minMovePct)
const closeUsd = (L) => !!(L && !L.side && /hardly moved/.test(L.why || '') && L.usd24 != null && Math.abs(L.usd24) >= 0.07 && L.points);

// May this bot ask about this market and side now?
async function allowed(bot, market, side, nowMs) {
  const d = (await db().hgetall(K.day(dayOf(nowMs)))) || {};
  if (Number(d.total || 0) >= PER_DAY) return false;
  if (Number(d[`n:${bot}`] || 0) >= PER_BOT_DAY) return false;
  return !d[`m:${bot}:${market}:${side}`];
}

const fmt = (v) => (v == null ? '–' : Number(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 2 : 5 }));

// Create a question and send it. q: { engine: 'exp'|'xv'|'desk', bot, botName, market, side, entry, stop, why, p?, itemId? }
async function create(q, nowMs, { send = sendAll } = {}) {
  // the same setup asked by another bot in the last hour (the main Chart reader 5 and its versions see the same candle):
  // the bots join the open question, no second notification
  if (q.setup) {
    const prevId = await db().get(`ask:setup:${q.setup}`), prev = prevId && parse(await db().get(K.q(prevId)));
    if (prev && prev.status === 'open' && nowMs < Date.parse(prev.expires_at)) {
      const asList = (x) => x.ps || [{ name: x.botName, p: x.p, keys: x.keys }];
      const merged = { ...prev, ps: [...asList(prev), ...asList(q)], bots: [...(prev.bots || [prev.bot]), ...(q.bots || [q.bot])], botName: `${prev.botName} + ${q.botName}` };
      delete merged.p; delete merged.keys;
      await db().set(K.q(prev.id), merged, { ex: 86400 });
      const dk = K.day(dayOf(nowMs));
      for (const b of q.bots || [q.bot]) { await db().hincrby(dk, `n:${b}`, 1); await db().hset(dk, { [`m:${b}:${q.market}:${q.side}`]: prev.id }); }
      return { ...merged, sent: { joined: true, sent: 1 } };
    }
  }
  const id = `a${nowMs.toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const token = crypto.randomBytes(12).toString('hex');
  const rec = { ...q, id, token, status: 'open', asked_at: new Date(nowMs).toISOString(), expires_at: new Date(nowMs + TTL_MS).toISOString() };
  await db().set(K.q(id), rec, { ex: 86400 });
  if (q.setup) await db().set(`ask:setup:${q.setup}`, id, { ex: 3600 });
  const dk = K.day(dayOf(nowMs));
  await db().hincrby(dk, 'total', 1);
  for (const b of q.bots || [q.bot]) {   // one question for versions that share a setup (A+ V2 and V3): it counts for each
    await db().hincrby(dk, `n:${b}`, 1);
    await db().hset(dk, { [`m:${b}:${q.market}:${q.side}`]: id });
  }
  await db().expire(dk, 2 * 86400);
  const word = q.side === 'BUY' ? 'Buy' : 'Sell';
  const sent = await send({
    title: `${q.botName}: not sure, take it?`,
    body: `${q.market} · ${word} near ${fmt(q.entry)} · stop ${fmt(q.stop)}. ${q.why || ''}`.slice(0, 230),
    tag: id, data: { id, t: token, url: `/trade/ask?id=${id}&t=${token}` },
    actions: [{ action: 'yes', title: `Yes, ${word.toLowerCase()}` }, { action: 'no', title: 'No, skip' }],
  });
  return { ...rec, sent };
}

// A test question (user 13 Dec: "for notification test add a yes/no as well so we can check"): the same two buttons as a
// real question, but nothing is traded and no daily limit is used. Your answer comes back as a second notification
// ("Test worked: you tapped Yes") and shows on the page, so you know the buttons reach the desk.
async function createTest(nowMs = Date.now(), { send = sendAll } = {}) {
  const id = `a${nowMs.toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const token = crypto.randomBytes(12).toString('hex');
  const rec = { id, token, test: true, engine: 'test', bot: 'test', botName: 'Test', market: 'Test question', side: 'BUY', entry: null, stop: null,
    why: 'This is only a test of the Yes and No buttons. Nothing will be traded.', status: 'open',
    asked_at: new Date(nowMs).toISOString(), expires_at: new Date(nowMs + TTL_MS).toISOString() };
  await db().set(K.q(id), rec, { ex: 86400 });
  await db().set(K.lastTest, id, { ex: 86400 });
  const sent = await send({
    title: 'Test: do the Yes / No buttons work?',
    body: 'Tap Yes or No. Nothing is traded. A second alert will say which one reached the desk. (iPhone: tap here, then pick on the page.)',
    tag: id, data: { id, t: token, url: `/trade/ask?id=${id}&t=${token}` },
    actions: [{ action: 'yes', title: 'Yes' }, { action: 'no', title: 'No' }],
  });
  return { ...pub(rec), sent };
}
async function lastTest() { const id = await db().get(K.lastTest); return id ? pub(await get(id)) : null; }

async function get(id) { return /^a[a-z0-9]{6,30}$/.test(String(id || '')) ? parse(await db().get(K.q(id))) : null; }

function sameToken(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

// The person's answer. Returns the question with its new status; the caller opens the trade on yes (openers below).
async function answer(id, token, yes, nowMs = Date.now(), { opener } = {}) {
  const q = await get(id);
  if (!q || !sameToken(q.token, token)) return { error: 'This question was not found (it may be over a day old).', status: 404 };
  if (q.status !== 'open') return { q: pub(q), already: true };
  if (nowMs > Date.parse(q.expires_at)) {
    q.status = 'expired'; await db().set(K.q(id), q, { ex: 86400 });
    return { q: pub(q), late: true };
  }
  // one answer only, even with two phones tapping at once
  if (!(await db().set(`ask:lock:${id}`, 1, { nx: true, ex: 120 }))) return { q: pub(q), already: true };
  if (q.test) {
    q.status = yes ? 'yes' : 'no'; q.answered_at = new Date(nowMs).toISOString();
    q.result = `Test only: the desk got your ${yes ? 'Yes' : 'No'} ${Math.max(1, Math.round((nowMs - Date.parse(q.asked_at)) / 1000))} seconds after the alert. No trade was opened.`;
    await db().set(K.q(id), q, { ex: 86400 });
    return { q: pub(q) };
  }
  if (!yes) { q.status = 'no'; q.answered_at = new Date(nowMs).toISOString(); await db().set(K.q(id), q, { ex: 86400 }); return { q: pub(q) }; }
  let r;
  try { r = opener ? await opener(q) : { error: 'no opener' }; } catch (e) { r = { error: e.message }; }
  q.status = r && r.ok ? 'taken' : 'refused';
  q.result = r && r.ok ? r.note || 'opened' : (r && r.error) || 'could not open';
  q.answered_at = new Date(nowMs).toISOString();
  await db().set(K.q(id), q, { ex: 86400 });
  return { q: pub(q) };
}

// Yes on an experiment/version bot: open the position it prepared (sized at its normal risk) at today's price. Refused when the
// price is past the stop, or has run more than half the stop distance the trade's way since the question (too late).
async function openPrepared(q, deps = {}) {
  if (Array.isArray(q.ps)) {   // a shared setup: open it in each version that asked
    const rs = [];
    for (const x of q.ps) rs.push({ name: x.name, ...(await openOne({ ...q, p: x.p, keys: x.keys }, deps)) });
    const ok = rs.filter((r) => r.ok);
    if (!ok.length) return { error: rs.map((r) => `${r.name}: ${r.error}`).join('; ') };
    return { ok: true, note: rs.map((r) => `${r.name}: ${r.ok ? r.note : r.error}`).join('; ') };
  }
  return openOne(q, deps);
}
async function openOne(q, { fetchChart = require('./market').fetchChart, nowMs = Date.now() } = {}) {
  const p0 = q.p, keys = q.keys || {};
  if (!p0 || !keys.pos || !keys.lock) return { error: 'nothing prepared for this question' };
  const { INSTRUMENTS, pnl, round } = require('./instruments');
  for (let i = 0; i < 6; i++) {
    if (await db().set(keys.lock, 1, { nx: true, ex: 60 })) {
      try {
        if (await db().hget(keys.pos, p0.id)) return { error: 'already open' };
        await require('./registry').ready([p0.symbol]);
        const y = (p0.x && p0.x.yahoo) || (p0.own && p0.own.yahoo);
        const price = (await fetchChart(y, '5m', '1d')).price;
        if (!(price > 0)) return { error: 'no price right now' };
        const s = p0.direction === 'BUY' ? 1 : -1, sd = Math.abs(q.entry - p0.sl);
        if (s * (price - p0.sl) <= 0) return { error: 'the price is already past the stop' };
        if (s * (price - q.entry) > 0.5 * sd) return { error: `too late: the price ran ${Math.round(s * (price - q.entry) / sd * 100)}% of the stop distance since the question` };
        const dg = (INSTRUMENTS[p0.symbol] || {}).digits ?? 5;
        const entry = round(price + (s > 0 ? p0.spread || 0 : 0), dg);
        const risk = round(Math.abs(pnl(p0.symbol, p0.direction, p0.volume, entry, p0.sl + (s < 0 ? p0.spread || 0 : 0))), 2);
        const p = { ...p0, entry, risk_amount: risk, ...(p0.risk0 != null ? { risk0: risk } : {}), opened_at: new Date(nowMs).toISOString(), asked: q.id,
          why: `you said yes on your phone: ${p0.why || 'close call'}` };
        await db().hset(keys.pos, { [p.id]: p });
        if (keys.log) {
          await db().lpush(keys.log, { id: p.id, at: p.opened_at, sym: p.symbol, market: p.market, side: p.direction, tf: p.tf, act: 'took', risk_usd: risk, stop: p.sl, why: p.why });
          await db().ltrim(keys.log, 0, 399);
        }
        return { ok: true, note: `opened at ${entry}`, position: p };
      } finally { await db().del(keys.lock); }
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  return { error: 'the bot was busy checking the markets; it did not open (ask again next time)' };
}

// what the answer page may show (no token, no prepared position)
const pub = (q) => q && ({ id: q.id, test: !!q.test, bot: q.bot, botName: q.botName, market: q.market, side: q.side, entry: q.entry, stop: q.stop, why: q.why,
  status: q.status, result: q.result || null, asked_at: q.asked_at, expires_at: q.expires_at, answered_at: q.answered_at || null });

// ---- phones (Web Push) ----
function vapid() {
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  return pub && priv ? { pub, priv } : null;
}
const subKey = (s) => crypto.createHash('sha256').update(String(s && s.endpoint)).digest('hex').slice(0, 24);
async function subscribe(sub, label) {
  if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return { error: 'not a push subscription' };
  await db().hset(K.subs, { [subKey(sub)]: { sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, label: String(label || '').slice(0, 60), at: new Date().toISOString() } });
  return { ok: true, id: subKey(sub) };
}
async function unsubscribe(endpoint) { await db().hdel(K.subs, subKey({ endpoint })); return { ok: true }; }
async function phones() {
  const h = (await db().hgetall(K.subs)) || {};
  return Object.entries(h).map(([id, v]) => ({ id, ...parse(v) }));
}
async function sendAll(payload, ttl = TTL_MS) {
  const v = vapid();
  if (!v) return { sent: 0, why: 'phone alerts are not set up on the server (VAPID keys missing)' };
  // web-push 4 is an ES module: Vercel's Node can't require() it (the test button failed on 13 Dec), so import it
  const m = await import('web-push'), webpush = m.default || m;
  webpush.setVapidDetails('https://www.epical.art/trade', v.pub, v.priv);
  const list = await phones();
  if (!list.length) return { sent: 0, phones: 0, why: 'No phone has alerts on yet. Press Turn on first (on iPhone: from the Home Screen app).' };
  let sent = 0, fail = '';
  await Promise.all(list.map(async (ph) => {
    try { await webpush.sendNotification(ph.sub, JSON.stringify(payload), { TTL: Math.round(ttl / 1000), urgency: 'high' }); sent++; }
    catch (e) { fail = e.statusCode ? `the phone's push service said ${e.statusCode}` : e.message; if (e.statusCode === 404 || e.statusCode === 410) await db().hdel(K.subs, ph.id); }   // 404/410: phone turned alerts off
  }));
  return { sent, phones: list.length, ...(sent ? {} : { why: `Not sent: ${fail}` }) };
}

// Which signals of the Signals tab reach the phones (1 Jan 2027): all (default) | medium | high | off. Read by api/_lib/sigalert.mjs.
async function sigLevel(level) {
  if (level === undefined) return (parse(await db().get('sig:cfg')) || {}).level || 'all';
  if (!['all', 'medium', 'high', 'off'].includes(level)) return null;
  await db().set('sig:cfg', JSON.stringify({ level })); return level;
}

// Recent questions for the page (the last day), newest first.
async function recent(ids) {
  const list = (await Promise.all(ids.map((id) => get(id)))).filter(Boolean).map(pub);
  return list.sort((a, b) => Date.parse(b.asked_at) - Date.parse(a.asked_at));
}
async function today(nowMs = Date.now()) {
  const d = (await db().hgetall(K.day(dayOf(nowMs)))) || {};
  const ids = [...new Set(Object.entries(d).filter(([k]) => k.startsWith('m:')).map(([, v]) => v))];
  return { total: Number(d.total || 0), limit: PER_DAY, perBot: PER_BOT_DAY, questions: await recent(ids) };
}

module.exports = { sigLevel, createTest, lastTest, sameToken, openPrepared, closeUsd, TTL_MS, PER_BOT_DAY, PER_DAY, K, closeCall, allowed, create, get, answer, pub, subscribe, unsubscribe, phones, sendAll, today, vapid };
