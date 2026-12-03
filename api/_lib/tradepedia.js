// Reads the user's own Tradepedia signal notifications (app.tradepedia.io →
// Notifications → Signal), exactly as their web app does, and turns each newly
// ACTIVATED signal into an approve/deny card. Read-only: it never marks
// notifications as read and never changes anything in the Tradepedia account.
//
// Env (Vercel, sensitive): TRADEPEDIA_EMAIL, TRADEPEDIA_PASSWORD,
//   TP_ANALYZER_AUTH, TP_SWING_KEY (the signal-detail keys Tradepedia's web app uses).
const { K, db } = require('./store');

const API = 'https://api.tradepedia.io/admin/';
const DETAIL = 'https://apizip.analyzzerai.com/swing/signal';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_KEY = 'tp:session';
const SEEN = (uid) => `tp:seen:${uid}`;
const POLL_KEY = 'tp:lastpoll';
const HIGH_WATER = 'tp:highwater';   // newest notification id already read

const configured = () => !!(process.env.TRADEPEDIA_EMAIL && process.env.TRADEPEDIA_PASSWORD
  && process.env.TP_ANALYZER_AUTH && process.env.TP_SWING_KEY);

function baseHeaders(session) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*', 'User-Agent': UA,
    'X-Requested-With': 'tradepedia-web', Origin: 'https://app.tradepedia.io', Referer: 'https://app.tradepedia.io/' };
  if (session) { h.Cookie = session.cookie; h['X-CSRF-Token'] = session.csrf; }
  return h;
}

async function login() {
  const res = await fetch(API + 'auth/login', {
    method: 'POST', headers: baseHeaders(null), signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ email: process.env.TRADEPEDIA_EMAIL, password: process.env.TRADEPEDIA_PASSWORD,
      device: { platform: 'web', name: UA.slice(0, 120) } }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.csrf_token) throw new Error(`Tradepedia login failed (HTTP ${res.status})`);
  const cookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''])
    .map((c) => c.split(';')[0]).filter(Boolean).join('; ');
  const session = { cookie, csrf: data.csrf_token, userId: String(data.user_id) };
  await db().set(SESSION_KEY, session, { ex: 6 * 3600 });
  return session;
}

async function call(path, body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = (attempt === 0 && (await db().get(SESSION_KEY))) || (await login());
    const res = await fetch(API + path, { method: 'POST', headers: baseHeaders(session),
      body: JSON.stringify({ userID: session.userId, ...body }), signal: AbortSignal.timeout(20000) });
    if (res.status === 401 || res.status === 403) { await db().del(SESSION_KEY); continue; }
    if (!res.ok) throw new Error(`Tradepedia ${path} HTTP ${res.status}`);
    return res.json();
  }
  throw new Error('Tradepedia session could not be renewed');
}

async function signalDetail(uid) {
  const res = await fetch(`${DETAIL}?uid=${encodeURIComponent(uid)}&lang=en`, {
    headers: { Authorization: process.env.TP_ANALYZER_AUTH, SwingApiKey: process.env.TP_SWING_KEY,
      Accept: 'application/json, text/plain, */*', 'User-Agent': UA, Origin: 'https://app.tradepedia.io' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`signal detail HTTP ${res.status}`);
  const d = await res.json();
  const s = d && d.signal && d.signal.signalActual;
  if (!s || s.uid !== uid) throw new Error('signal detail missing');
  return s;
}

// Tradepedia's own chart treats s2 as the stop; t1 is the first target (the user chose target 1).
function toSignal(note, s) {
  const direction = /bull/i.test(s.signalDir || '') || /^U/.test(s.dir || '') ? 'BUY' : 'SELL';
  return { symbol: s.symbol, direction, entry: s.en, sl: s.s2, tp: s.t1, provider_id: s.uid,
    note: `${s.name} on the ${s.timeframe} chart · Tradepedia, ${s.score}/10 score`,
    tradepedia: { uid: s.uid, timeframe: s.timeframe, t2: s.t2, t3: s.t3, s1: s.s1, status: s.currentStatus,
      description: String(s.description || '').trim().slice(0, 300) } };
}

// Called by the 15-minute schedule and the page's "Check now" button.
async function poll(engine) {
  const summary = { at: new Date().toISOString(), notes: 0, activated: 0, created: [], skipped: [], error: null };
  if (!configured()) { summary.error = 'Tradepedia login is not configured'; await db().set(POLL_KEY, summary); return summary; }
  try {
    // The feed returns 15 notifications per page (newest first); `from` = the last id pages back.
    // Busy markets produce 15 in a few minutes, so page back to where we stopped last time,
    // or one hour, whichever comes first.
    const highWater = Number((await db().get(HIGH_WATER)) || 0);
    const cutoff = Date.now() - 60 * 60000;
    const notes = [];
    let from = '';
    for (let page = 0; page < 30; page++) {
      const data = await call('getUserNoteDets', { from, type: 'Signal' });
      const batch = Array.isArray(data.userNoteList) ? data.userNoteList : [];
      notes.push(...batch);
      const last = batch[batch.length - 1];
      if (batch.length < 15 || !last || Number(last.notelog_id) <= highWater
        || Date.parse(last.notelog_on + 'Z') < cutoff) break;               // notelog_on is UTC
      from = last.notelog_id;
    }
    summary.notes = notes.length;
    const fresh = notes.filter((n) => /^Activated\b/i.test(n.notelog_message || ''))
      .filter((n) => Date.parse(n.notelog_on + 'Z') >= cutoff);
    summary.activated = fresh.length;
    for (const n of fresh.reverse()) {                       // oldest first
      if (!(await db().set(SEEN(n.notelog_uid), n.notelog_id, { nx: true, ex: 14 * 86400 }))) continue;
      try {
        const s = await signalDetail(n.notelog_uid);
        // Tradepedia often sends the same trade on two timeframes with identical prices: one card only.
        const same = `tp:same:${s.symbol}|${s.signalDir}|${s.en}|${s.s2}`;
        if (!(await db().set(same, s.uid, { nx: true, ex: 86400 }))) { summary.skipped.push(`${s.symbol}: same trade as an earlier signal`); continue; }
        const created = new Date(Date.parse(n.notelog_on + 'Z'));
        const item = { id: `tp-${n.notelog_uid.slice(0, 20)}`, source: 'tradepedia', created_at: created.toISOString(),
          status: 'received', signal: toSignal(n, s) };
        const done = await engine.assess(item);
        summary.created.push(`${s.symbol} ${done.status}`);
      } catch (err) {
        await db().del(SEEN(n.notelog_uid));                 // retry next time
        summary.skipped.push(`${n.notelog_title}: ${err.message}`.slice(0, 120));
      }
    }
    // Only move the bookmark when every activation was handled, so failures are retried.
    if (notes.length && !summary.skipped.some((x) => !/same trade/.test(x))) {
      await db().set(HIGH_WATER, Math.max(highWater, ...notes.map((x) => Number(x.notelog_id))));
    }
  } catch (err) {
    summary.error = String(err.message || err).slice(0, 200);
  }
  await db().set(POLL_KEY, summary);
  return summary;
}

module.exports = { configured, poll, login, call, signalDetail, toSignal, POLL_KEY };
