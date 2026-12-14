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
const READ_ONLY = new Set(['getUserNoteDets', 'getProfileList', 'profileDets', 'getUserProfile', 'getUserSignalStatus',
  'autoProfileDetsDefault', 'autoProfileDets']);
async function call(path, body) {
  if (!READ_ONLY.has(path)) throw new Error(`Tradepedia ${path} is not on the read-only list`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const session = (attempt === 0 && (await db().get(SESSION_KEY))) || (await login());
    const res = await fetch(API + path, { method: 'POST', headers: baseHeaders(session),
      body: JSON.stringify({ userID: session.userId, ...(typeof body === 'function' ? body(session) : body) }), signal: AbortSignal.timeout(20000) });
    if (res.status === 401 || res.status === 403) { await db().del(SESSION_KEY); continue; }
    if (!res.ok) throw new Error(`Tradepedia ${path} HTTP ${res.status}`);
    return res.json();
  }
  throw new Error('Tradepedia session could not be renewed');
}

// ---- time ---------------------------------------------------------------------
// Tradepedia writes dates as "2026.12.05 09:49:00" in server time: GMT+2, or GMT+3 from the
// last Sunday of March to the last Sunday of October (01:00 UTC). This is the rule Tradepedia's
// own web app uses to show those dates, so the desk shows the same times.
const lastSunday = (y, m) => { const e = new Date(Date.UTC(y, m + 1, 0)); return Date.UTC(y, m, e.getUTCDate() - e.getUTCDay(), 1); };
const serverOffsetHours = (ms) => { const y = new Date(ms).getUTCFullYear(); return ms >= lastSunday(y, 2) && ms < lastSunday(y, 9) ? 3 : 2; };
function serverToUtc(s) {
  const m = /^(\d{4})[.-](\d{2})[.-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, se || 0);
  return asUtc - serverOffsetHours(asUtc - 2 * 3600000) * 3600000;
}
// The other way: a UTC moment written as Tradepedia writes its dates ("2026.12.05 09:49:00").
function utcToServer(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + serverOffsetHours(ms) * 3600000);
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getUTCFullYear()}.${p(d.getUTCMonth() + 1)}.${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

// BUY or SELL exactly as Tradepedia's app decides it: a stop above the entry is a sell.
// (dir "UD"/"DU" is the trend change, not the side: a "Bull Trap" is UD and a sell.)
function dirOf(s) {
  const en = Number(s && s.en), st = Number(s && s.s2);
  if (Number.isFinite(en) && Number.isFinite(st) && en !== st) return en < st ? 'SELL' : 'BUY';
  return /bear/i.test((s && s.signalDir) || '') ? 'SELL' : 'BUY';
}

// The price at a moment, from candles [t, o, h, l, c]: the open or the close of the candle it
// falls in, whichever is nearer in time.
function priceAt(candles, t, tfSec) {
  if (!t || !Array.isArray(candles) || !candles.length) return null;
  const tf = (tfSec || 3600) * 1000;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (c[0] <= t) {
      if (t >= c[0] + tf && i < candles.length - 1) return candles[i + 1][1];
      return t - c[0] < tf / 2 ? c[1] : c[4];
    }
  }
  return null;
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
  const raw = compactRaw(s);
  // Tradepedia closes some signals early ("forced us to close our position earlier"): keep the price then.
  const xp = priceAt(candles, serverToUtc(s.reachedEarlyExitDate), tfSec);
  if (xp != null) raw.xp = xp;
  return { uid, symbol: s.symbol, tf: s.timeframe, tfSec, at: Date.now(), candles, raw,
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
  const direction = dirOf(s);
  const tp = s[target] != null ? s[target] : s.t1;
  const act = serverToUtc(s.activationDate), inc = Date.parse(s.signalInceptionDate || '');
  return { symbol: s.symbol, direction, entry: s.en, sl: s.s2, tp, provider_id: s.uid, target,
    note: `${s.name} on the ${s.timeframe} chart · Tradepedia, ${s.score}/10 score`,
    tradepedia: { uid: s.uid, timeframe: s.timeframe, t1: s.t1, t2: s.t2, t3: s.t3, s1: s.s1, status: s.currentStatus,
      activated_at: act ? new Date(act).toISOString() : null, inception_at: inc ? new Date(inc).toISOString() : null,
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
  // The main profile's filters, so /trade/signals can ask Tradepedia for the same list its app shows.
  const m = detailed[0];
  const main = { id: pid(m), name: String(m.profile_name ?? m.name ?? 'Profile').trim(), symbols: split(m.profile_symbols),
    timeframes: split(m.profile_timeframe), strategies: split(m.profile_strategies), stateT: split(m.profile_stateT),
    stateW: split(m.profile_stateW), score: split(m.profile_score) };
  const profile = {
    id, name: detailed.map((d) => String(d.profile_name ?? d.name ?? 'Profile').trim()).join(' + '),
    symbols, timeframes, main,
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

// Tradepedia's later notices about a signal ("Target 1 …", "Stop …", "Closed …", "Cancelled …"):
// what happened and when. The learner records each signal's result from them. Before 6 Dec it only
// re-read the 30 oldest unfinished signals every 15 minutes, so most of a busy day's results, and
// most of all its stops, never reached the model or the rulebook.
function eventOf(n) {
  const m = String((n && n.notelog_message) || '').trim();
  const t = /^Target\s*([123])\b/i.exec(m);
  const kind = t ? `t${t[1]}` : /^Stop/i.test(m) ? 'stop' : /^(Closed|Early\s*exit|Exit)\b/i.test(m) ? 'closed'
    : /^Cancel/i.test(m) ? 'cancelled' : null;
  if (!kind || !n.notelog_uid) return null;
  const at = Date.parse(String(n.notelog_on || '') + 'Z');            // notelog_on is UTC
  return { uid: n.notelog_uid, kind, at: Number.isFinite(at) ? at : null, id: Number(n.notelog_id) || 0 };
}
const firstWord = (n) => String((n && n.notelog_message) || '').trim().split(/\s+/)[0] || '?';

// Called by the 15-minute schedule and the page's "Check now" button.
// engine.assess(item) decides; hooks.onDetail(detail) lets the learner record the signal, and
// hooks.onEvents(events) its later results (target, stop, closed), from the same notices.
// quiet: skip the summary write when nothing arrived (the between-runs check, to spare Redis).
async function poll(engine, { target = 't1', onDetail, onEvents, quiet = false } = {}) {
  const summary = { at: new Date().toISOString(), notes: 0, activated: 0, created: [], skipped: [], error: null };
  if (!configured()) { summary.error = 'Tradepedia login is not configured'; await db().set(POLL_KEY, summary); return summary; }
  try {
    const highWater = Number((await db().get(HIGH_WATER)) || 0);
    const cutoff = Date.now() - 60 * 60000;
    const notes = await pageNotes({ untilId: highWater, cutoffMs: cutoff });
    summary.notes = notes.length;
    // The first word of each new notice, so a kind of notice the desk does not read yet shows up here.
    const kinds = {};
    for (const n of notes) if (Number(n.notelog_id) > highWater) kinds[firstWord(n)] = (kinds[firstWord(n)] || 0) + 1;
    if (Object.keys(kinds).length) summary.kinds = kinds;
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
    // Results of signals already recorded: reading one again is harmless, so a notice the bookmark
    // did not pass yet may be handled twice.
    const events = onEvents ? notes.filter((n) => Number(n.notelog_id) > highWater).map(eventOf).filter(Boolean) : [];
    if (events.length) {
      try { summary.results = await onEvents(events); } catch (e) { summary.results_error = String(e.message || e).slice(0, 120); }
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
  if (!quiet || summary.notes || summary.error) await db().set(POLL_KEY, summary);
  return summary;
}

// ---- the signal page (/trade/signals) ------------------------------------------------------
// Same lists and the same request Tradepedia's own Signals page sends for a profile (pending =
// waiting, active, cancelled), read-only, cached for a minute in memory.
const LISTS = { pending: 'swing/signalswaiting', active: 'swing/signalsactive', cancelled: 'swing/signalscancelled' };
const LIST_FIELDS = ['uid', 'symbol', 'timeframe', 'name', 'currentStatus', 'en', 's2', 't1', 't2', 't3', 'signalInceptionDate',
  'activationDate', 'signalDir', 'dir', 'score', 'reachedT1Date', 'reachedT2Date', 'reachedT3Date', 'reachedStopDate', 'reachedEarlyExitDate'];
const memo = new Map();
async function remember(key, ms, load) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value;
  const value = await load();
  memo.set(key, { at: Date.now(), value });
  if (memo.size > 200) memo.delete(memo.keys().next().value);
  return value;
}

const scoreFilters = (score) => (score || []).map((a) => a.split(':')).filter((a) => a.length === 3)
  .map(([a, e, i]) => ({ strategies: [a], scoreFrom: e, scoreTo: i }));
function listBody(p, symbols, from) {
  return { forceLang: false, apiKey: null, getDebugMessages: false, getIncludeOriginal: false, includeSymbols: true,
    getIncludeCandles: false, getIncludeLnrArray: false, getIncludeOptimized: false, getIncludeSignals: true, lang: 'en',
    symbolList: symbols, timeframeList: p.timeframes,
    mainFilter: { patterns: [], quality: [], stateWave: p.stateW || [], stateTrend: p.stateT || [], Strategies: p.strategies || [] },
    filters: scoreFilters(p.score), signalFrom: from, signalCount: 50, onlySignals: true };
}

// "My Signals" lists come from Tradepedia's default signal profile (autoProfileDetsDefault), falling
// back to Top Signals (autoProfileDets for user 0): what its signals page does (filtersService.filters
// with source 'mine'). The profile's symbols, timeframes, strategies, states and score filters drive the lists.
const csv = (v) => String(v ?? '').split(',').filter((x) => x !== '');
function profileFilters(e, source) {
  if (!e || !e.profile_symbols) throw new Error('signal profile not available');
  return { source, id: String(e.profile_id ?? e.id ?? ''), name: String(e.profile_name ?? e.name ?? '').trim() || null,
    symbols: csv(e.profile_symbols), timeframes: csv(e.profile_timeframe), strategies: csv(e.profile_strategies),
    stateT: csv(e.profile_stateT), stateW: csv(e.profile_stateW), score: csv(e.profile_score) };
}
async function mySignalsProfile() {
  return remember('mine', 120000, async () => {
    try {
      const d = await call('autoProfileDetsDefault', (ss) => ({ logUserID: ss.userId }));
      return profileFilters(d && d.autoProfileDets, 'default');
    } catch (e) {
      const d = await call('autoProfileDets', (ss) => ({ userID: 0, logUserID: ss.userId }));
      return profileFilters(d && d.autoProfileDets, 'top');
    }
  });
}
function slimList(d) {
  if (!Array.isArray(d && d.signals)) throw new Error('Tradepedia returned no signal list');
  const signals = d.signals.map((x) => ({
    symbol: { digits: x.symbol && Number.isFinite(x.symbol.digits) ? x.symbol.digits : 2, category: x.symbol && x.symbol.category },
    signalActual: Object.fromEntries(LIST_FIELDS.map((k) => [k, x.signalActual ? x.signalActual[k] ?? null : null])),
  })).filter((x) => x.signalActual.uid);
  return { signals, hasNext: d.hasNext === true };
}
async function analyzerPost(path, body) {
  const res = await fetch(ANALYZER + path, { method: 'POST', headers: { ...analyzerHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`Tradepedia signal list HTTP ${res.status}`);
  return slimList(await res.json());
}
const headOf = (p) => ({ profile: { id: p.id, name: p.name, source: p.source, symbols: p.symbols.length, timeframes: p.timeframes } });

async function listSignals({ kind = 'pending', from = 0, cat = '' } = {}) {
  const path = LISTS[kind];
  if (!path) throw new Error('unknown list');
  const p = await mySignalsProfile();
  let symbols = p.symbols;
  if (/^[1-5]$/.test(String(cat))) {
    const c = await catalog();
    symbols = symbols.filter((x) => String((c.map[x] || [''])[0]).startsWith(`${cat}.`));
  }
  if (!symbols.length || !p.timeframes.length) return { ...headOf(p), signals: [], hasNext: false };
  const start = Math.max(0, Number(from) || 0);
  return remember(`${kind}|${start}|${cat}|${p.id}|${p.symbols.length}`, 20000,
    async () => ({ ...headOf(p), ...(await analyzerPost(path, listBody(p, symbols, start))) }));
}

// The Search tab: Tradepedia's own search body, one entry per symbol x timeframe.
async function searchSignals({ status = 'pending', symbols = [], timeframes = [], from = 0 } = {}) {
  const p = await mySignalsProfile();
  if (!symbols.length || !timeframes.length) return { ...headOf(p), signals: [], hasNext: false };
  const body = { apiKey: null, getDebugMessages: false, getIncludeOriginal: false, getIncludeCandles: false, getIncludeLnrArray: false,
    getIncludeOptimized: false, getIncludeSignals: true, includeSymbols: true, lang: 'en',
    symbols: symbols.flatMap((x) => timeframes.map((t) => ({ symbol: x, timeframe: t }))),
    mainFilter: { timeframes, patterns: [], quality: [], stateWave: p.stateW, stateTrend: p.stateT, strategies: p.strategies },
    filters: scoreFilters(p.score), signalFrom: Math.max(0, Number(from) || 0), signalCount: 50, onlySignals: false };
  return { ...headOf(p), ...(await analyzerPost(status === 'active' ? LISTS.active : LISTS.pending, body)) };
}

// Everything the signal detail panel draws: levels, dates, gauges, candles, indicator lines, the optimized path.
async function fullDetail(uid) {
  if (!/^[A-F0-9]{16,40}$/i.test(String(uid))) throw new Error('bad signal id');
  return remember(`full|${uid}`, 30000, async () => {
    const res = await fetch(`${ANALYZER}swing/signal?uid=${encodeURIComponent(uid)}&lang=en`,
      { headers: analyzerHeaders(), signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`signal detail HTTP ${res.status}`);
    const d = await res.json();
    const s = d && d.signal && d.signal.signalActual;
    if (!s || s.uid !== uid) throw new Error('signal detail missing');
    const { image, ...actual } = s;
    return { symbol: { digits: d.symbol && Number.isFinite(d.symbol.digits) ? d.symbol.digits : 2, name: s.symbol },
      signal: { signalActual: actual }, candles: Array.isArray(d.candles) ? d.candles : [],
      indicatorLines: Array.isArray(d.indicatorLines) ? d.indicatorLines : [], Optimized: Array.isArray(d.Optimized) ? d.Optimized : [] };
  });
}

// Several markets in one call (14 Dec, api/_lib/xmlive.js): { symbol: { bid, ask } }.
async function currentPrices(symbols) {
  const list = symbols.filter((s) => /^[A-Za-z0-9._#-]{2,30}$/.test(String(s)));
  if (!list.length) return {};
  const res = await fetch(`${ANALYZER}data/current`, { method: 'POST', headers: { ...analyzerHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(list), signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`current prices HTTP ${res.status}`);
  const got = await res.json(), out = {};
  for (const q of Array.isArray(got) ? got : []) if (q && list.includes(q.name)) out[q.name] = { bid: parseFloat(q.bid), ask: parseFloat(q.ask) };
  return out;
}

// Current bid/ask for the panel's "Current" level (Tradepedia's data/current, as its app polls every 3 s).
async function currentPrice(symbol) {
  if (!/^[A-Za-z0-9._#-]{2,30}$/.test(String(symbol))) throw new Error('bad symbol');
  return remember(`px|${symbol}`, 3000, async () => {
    const res = await fetch(`${ANALYZER}data/current`, { method: 'POST', headers: { ...analyzerHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify([symbol]), signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`current price HTTP ${res.status}`);
    const list = await res.json();
    const x = Array.isArray(list) ? list.find((q) => q && q.name === symbol) : null;
    return x ? { bid: parseFloat(x.bid), ask: parseFloat(x.ask) } : null;
  });
}

module.exports = { currentPrices, configured, poll, login, call, detail, fetchDetail, toSignal, catalog, catalogEntry, syncProfile, activeProfiles,
  pageNotes, isActivation, eventOf, serverToUtc, utcToServer, serverOffsetHours, dirOf, priceAt, compactRaw, listSignals, searchSignals, mySignalsProfile, fullDetail, currentPrice,
  POLL_KEY, PROFILE_KEY };
