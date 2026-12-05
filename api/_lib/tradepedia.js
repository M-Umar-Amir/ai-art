// Reads the user's own Tradepedia signal notifications (app.tradepedia.io →
// Notifications → Signal), exactly as their web app does, and turns each newly
// ACTIVATED signal into an approve/deny card. Read-only: it never marks
// notifications as read and never changes anything in the Tradepedia account
// (no setLastNoteID, save*, set*, update* or del* endpoints).
//
// Also reads, read-only:
//  - the signal profiles (getProfileList / profileDets) so the desk follows a profile switch;
//  - Tradepedia's symbol catalogue (XM names, class, digits) so any symbol can be sized;
//  - each signal's detail: XM candles on the signal's timeframe, Tradepedia's scores and
//    indicators, and the dates T1/T2/T3/stop were reached (used for charts, paper fills,
//    outcomes and the learning model).
//
// Env (Vercel, sensitive): TRADEPEDIA_EMAIL, TRADEPEDIA_PASSWORD,
//   TP_ANALYZER_AUTH, TP_SWING_KEY (the signal-detail keys Tradepedia's web app uses).
const { db } = require('./store');

const API = 'https://api.tradepedia.io/admin/';
const ANALYZER = 'https://apizip.analyzzerai.com/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_KEY = 'tp:session';
const SEEN = (uid) => `tp:seen:${uid}`;
const POLL_KEY = 'tp:lastpoll';
const HIGH_WATER = 'tp:highwater';   // newest notification id already read
const PROFILE_KEY = 'tp:profile';
const CATALOG_KEY = 'tp:catalog';
const DETAIL_KEY = (uid) => `tp:det:${uid}`;

const configured = () => !!(process.env.TRADEPEDIA_EMAIL && process.env.TRADEPEDIA_PASSWORD
  && process.env.TP_ANALYZER_AUTH && process.env.TP_SWING_KEY);

function baseHeaders(session) {
  const h = { 'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*', 'User-Agent': UA,
    'X-Requested-With': 'tradepedia-web', Origin: 'https://app.tradepedia.io', Referer: 'https://app.tradepedia.io/' };
  if (session) { h.Cookie = session.cookie; h['X-CSRF-Token'] = session.csrf; }
  return h;
}
const analyzerHeaders = () => ({ Authorization: process.env.TP_ANALYZER_AUTH, SwingApiKey: process.env.TP_SWING_KEY,
  Accept: 'application/json, text/plain, */*', 'User-Agent': UA, Origin: 'https://app.tradepedia.io' });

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

// Read-only admin calls. The allow-list makes a write impossible by accident.
const READ_ONLY = new Set(['getUserNoteDets', 'getProfileList', 'profileDets', 'getUserProfile', 'getUserSignalStatus']);
async function call(path, body) {
  if (!READ_ONLY.has(path)) throw new Error(`Tradepedia ${path} is not on the read-only list`);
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

// ---- time ---------------------------------------------------------------------
// Tradepedia/XM write dates as "2026.12.05 09:49:00" in XM server time:
// GMT+2, or GMT+3 while US daylight saving is on (2nd Sunday of March to 1st Sunday of November).
function usDst(y, m, d) {
  const nthSunday = (month, n) => { const first = new Date(Date.UTC(y, month, 1)).getUTCDay(); return 1 + ((7 - first) % 7) + 7 * (n - 1); };
  const start = nthSunday(2, 2), end = nthSunday(10, 1);
  if (m < 2 || m > 10) return false;
  if (m > 2 && m < 10) return true;
  return m === 2 ? d >= start : d < end;
}
function serverToUtc(s) {
  const m = /^(\d{4})[.-](\d{2})[.-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  const offset = usDst(y, mo - 1, d) ? 3 : 2;
  return Date.UTC(y, mo - 1, d, h - offset, mi, se || 0);
}

// ---- signal detail ----------------------------------------------------------------
const RAW = ['uid', 'symbol', 'timeframe', 'name', 'dir', 'signalDir', 'strategy', 'pattern', 'targetPattern', 'qualityTop',
  'qualityBottom', 'targetArea', 'score', 'trendQuality', 'iMACDDir', 'iEMA55Dir', 'iEMA20Dir', 'iLNRRDir', 'iMACDSmaDir',
  'iRSISmaDir', 'iIMISmaDir', 'iROCSmaDir', 'stateT', 'stateW', 's1', 's2', 'en', 't1', 't2', 't3', 'fullStrategy',
  'fullPattern', 'fullType', 'activationDate', 'reachedT1Date', 'reachedT2Date', 'reachedT3Date', 'reachedStopDate',
  'reachedEarlyExitDate', 'currentStatus', 'signalInceptionDate', 'image'];
const compactRaw = (s) => Object.fromEntries(RAW.filter((k) => s[k] !== undefined && s[k] !== null).map((k) => [k, s[k]]));

async function fetchDetail(uid) {
  const res = await fetch(`${ANALYZER}swing/signal?uid=${encodeURIComponent(uid)}&lang=en`,
    { headers: analyzerHeaders(), signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`signal detail HTTP ${res.status}`);
  const d = await res.json();
  const s = d && d.signal && d.signal.signalActual;
  if (!s || s.uid !== uid) throw new Error('signal detail missing');
  const tfSec = (d.timeframe && d.timeframe.period_seconds) || 3600;
  const candles = (Array.isArray(d.candles) ? d.candles : [])
    .map((c) => [serverToUtc(c.date), c.open, c.high, c.low, c.close])
    .filter((c) => c[0] && c.slice(1).every((v) => typeof v === 'number'));
  return { uid, symbol: s.symbol, tf: s.timeframe, tfSec, at: Date.now(), candles, raw: compactRaw(s),
    description: String(s.description || '').trim().slice(0, 400) };
}

// Cached for 45 s: fresh enough for quotes, cheap enough for page polling.
async function detail(uid, { maxAgeMs = 45000 } = {}) {
  const hit = await db().get(DETAIL_KEY(uid));
  if (hit && Date.now() - hit.at < maxAgeMs) return hit;
  try {
    const d = await fetchDetail(uid);
    await db().set(DETAIL_KEY(uid), d, { ex: 3600 });
    return d;
  } catch (err) {
    if (hit) return hit;                    // stale beats nothing
    throw err;
  }
}

// The user's chosen target (t1 by default; t2/t3 from Settings). Stop = s2, as Tradepedia's chart.
function toSignal(s, target = 't1') {
  const direction = /bull/i.test(s.signalDir || '') || /^U/.test(s.dir || '') ? 'BUY' : 'SELL';
  const tp = s[target] != null ? s[target] : s.t1;
  return { symbol: s.symbol, direction, entry: s.en, sl: s.s2, tp, provider_id: s.uid, target,
    note: `${s.name} on the ${s.timeframe} chart · Tradepedia, ${s.score}/10 score`,
    tradepedia: { uid: s.uid, timeframe: s.timeframe, t1: s.t1, t2: s.t2, t3: s.t3, s1: s.s1, status: s.currentStatus,
      description: String(s.description || '').trim().slice(0, 300) } };
}

// ---- catalogue -----------------------------------------------------------------------
let catalogMem = null;
async function catalog() {
  if (catalogMem && Date.now() - catalogMem.at < 6 * 3600000) return catalogMem;
  let c = await db().get(CATALOG_KEY);
  if (!c || Date.now() - c.at > 7 * 86400000) {
    const res = await fetch(`${ANALYZER}data/symbols`, { headers: analyzerHeaders(), signal: AbortSignal.timeout(20000) });
    if (!res.ok) { if (c) return (catalogMem = c); throw new Error(`symbol catalogue HTTP ${res.status}`); }
    const list = await res.json();
    const map = {};
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || !x.name || x.enabled === false) continue;
      const entry = [String(x.category || ''), Number.isFinite(x.digits) ? x.digits : null];
      map[x.name] = entry;
      for (const a of x.alliases || []) if (a && !map[a]) map[a] = entry;
    }
    c = { at: Date.now(), map };
    await db().set(CATALOG_KEY, c);
  }
  return (catalogMem = c);
}
async function catalogEntry(name) {
  const c = await catalog();
  const norm = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  let e = c.map[name];
  if (!e) { const k = Object.keys(c.map).find((n) => norm(n) === norm(name)); if (k) e = c.map[k]; }
  return e ? { category: e[0], digits: e[1] } : null;
}

// ---- signal profile -------------------------------------------------------------------
const split = (v) => String(v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
// Tradepedia's own web app: a profile sends signals when its notifications are on. Profile "1"
// (Top Signals, the automatic one) keeps that switch in autoProfileStatus instead.
// profile_default is the "Set default" choice; profile_user_id 0 marks Tradepedia's own profiles.
const AUTO_PROFILE = '1';
const pid = (p) => String(p.profile_id ?? p.profileID ?? p.id ?? '');
const notifyOn = (p, auto) => (pid(p) === AUTO_PROFILE ? String(auto ?? '0') === '1' : String(p.profile_notification ?? '0') === '1');
const isDefault = (p) => String(p.profile_default ?? '0') !== '0' && String(p.profile_default ?? '') !== '';

// The profiles whose signals arrive, the main one first (the default among them, else the first).
function activeProfiles(list, auto) {
  const on = list.filter((p) => notifyOn(p, auto));
  if (!on.length) return [list.find(isDefault) || list[0]];
  return [...on.filter(isDefault), ...on.filter((p) => !isDefault(p))];
}

// Reads which profiles are sending signals and their symbols. Records when that changes.
async function syncProfile() {
  const prev = await db().get(PROFILE_KEY);
  const lst = await call('getProfileList', {});
  const list = Array.isArray(lst.profileList) ? lst.profileList : [];
  if (!list.length) throw new Error('no signal profiles returned');
  const auto = lst.autoProfileStatus;
  const active = activeProfiles(list, auto);
  const detailed = [];
  for (const p of active.slice(0, 6)) {
    let d = p;
    if (!p.profile_symbols && pid(p)) d = { ...p, ...((await call('profileDets', { profileID: pid(p) })).profileDets || {}) };
    detailed.push(d);
  }
  const symbols = [...new Set(detailed.flatMap((d) => split(d.profile_symbols)))];
  const timeframes = [...new Set(detailed.flatMap((d) => split(d.profile_timeframe)))];
  const id = detailed.map(pid).join('+');
  const changed = !prev || prev.id !== id || String(prev.symbols) !== String(symbols);
  const profile = {
    id, name: detailed.map((d) => String(d.profile_name ?? d.name ?? 'Profile').trim()).join(' + '),
    symbols, timeframes,
    all: list.map((p) => ({ id: pid(p), name: String(p.profile_name ?? p.name ?? '').trim(), notify: notifyOn(p, auto),
      default: isDefault(p), own: String(p.profile_user_id ?? '0') !== '0', symbols: split(p.profile_symbols).length || null })),
    keys: Object.keys(list[0]).slice(0, 30), checked_at: new Date().toISOString(),
    changed_at: changed ? new Date().toISOString() : prev.changed_at,
    previous: changed ? (prev ? { id: prev.id, name: prev.name } : null) : prev.previous || null,
  };
  await db().set(PROFILE_KEY, profile);
  return profile;
}

// ---- polling for new activations ---------------------------------------------------------
async function pageNotes({ from = '', untilId = 0, cutoffMs = 0, maxPages = 30 } = {}) {
  const notes = [];
  for (let page = 0; page < maxPages; page++) {
    const data = await call('getUserNoteDets', { from, type: 'Signal' });
    const batch = Array.isArray(data.userNoteList) ? data.userNoteList : [];
    notes.push(...batch);
    const last = batch[batch.length - 1];
    if (batch.length < 15 || !last || Number(last.notelog_id) <= untilId
      || Date.parse(last.notelog_on + 'Z') < cutoffMs) break;                // notelog_on is UTC
    from = last.notelog_id;
  }
  return notes;
}
const isActivation = (n) => /^Activated\b/i.test(n.notelog_message || '');

// Called by the 15-minute schedule and the page's "Check now" button.
// engine.assess(item) decides; hooks.onDetail(detail) lets the learner record the signal.
async function poll(engine, { target = 't1', onDetail } = {}) {
  const summary = { at: new Date().toISOString(), notes: 0, activated: 0, created: [], skipped: [], error: null };
  if (!configured()) { summary.error = 'Tradepedia login is not configured'; await db().set(POLL_KEY, summary); return summary; }
  try {
    const highWater = Number((await db().get(HIGH_WATER)) || 0);
    const cutoff = Date.now() - 60 * 60000;
    const notes = await pageNotes({ untilId: highWater, cutoffMs: cutoff });
    summary.notes = notes.length;
    const fresh = notes.filter(isActivation).filter((n) => Date.parse(n.notelog_on + 'Z') >= cutoff);
    summary.activated = fresh.length;
    for (const n of fresh.reverse()) {                       // oldest first
      if (!(await db().set(SEEN(n.notelog_uid), n.notelog_id, { nx: true, ex: 14 * 86400 }))) continue;
      try {
        const d = await detail(n.notelog_uid, { maxAgeMs: 0 });
        const s = d.raw;
        if (onDetail) await onDetail(d).catch(() => {});
        // Tradepedia often sends the same trade on two timeframes with identical prices: one card only.
        const same = `tp:same:${s.symbol}|${s.signalDir}|${s.en}|${s.s2}`;
        if (!(await db().set(same, s.uid, { nx: true, ex: 86400 }))) { summary.skipped.push(`${s.symbol}: same trade as an earlier signal`); continue; }
        const created = new Date(Date.parse(n.notelog_on + 'Z'));
        const sig = toSignal({ ...s, description: d.description }, target);
        const item = { id: `tp-${n.notelog_uid.slice(0, 20)}`, source: 'tradepedia', created_at: created.toISOString(),
          status: 'received', signal: sig, tp_raw: s };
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
  summary.created = summary.created.slice(0, 40);
  summary.skipped = summary.skipped.slice(0, 20);
  await db().set(POLL_KEY, summary);
  return summary;
}

module.exports = { configured, poll, login, call, detail, fetchDetail, toSignal, catalog, catalogEntry, syncProfile, activeProfiles,
  pageNotes, isActivation, serverToUtc, compactRaw, POLL_KEY, PROFILE_KEY };
