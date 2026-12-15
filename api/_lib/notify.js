// Signal alerts (user 13 Dec 2026: "add in notifications to show every signal notification, then send them to my phone like
// which are on website so i see if it works"; chose "everything, incl. skipped").
//
// After each 15-minute run, every NEW setup that appears on the Signals tab (api/_lib/signals.js: the user's own bots, not
// Tradepedia) is sent to the phones that turned alerts on (ask.sendAll), one alert per setup even when several bots saw it.
// Every alert is also kept in a list the page shows (Settings > Phone alerts > Signal alerts).
//
// Which setups: a level the page sets: all (taken, asked, held, skipped) | held (taken, asked, held) | taken | off.
// Flood guard: at most MAX_PER_RUN alerts a run; the rest go out as one "and N more" alert. The very first run only
// marks what is already there as seen (no burst of old signals).
//
// Upstash transfer (13 Dec): reads only the newest LOG_N entries of each bot's log a run (~0.5 MB), plus two small hashes.
// Keys: notif:cfg (level), notif:seen:<yyyy-mm-dd> (hash of setups already alerted, 3 days), notif:feed (last FEED_N alerts).
const { db } = require('./store');
const signals = require('./signals');
const ask = require('./ask');

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const LOG_N = 50, MAX_PER_RUN = 10, FEED_N = 200, WINDOW_MS = 24 * 3600e3;
const LEVELS = { all: 1, held: 2, taken: 3, off: 99 };   // the lowest decision rank that is sent (signals RANK: taken 4 asked 3 held 2 skipped 1)
const RANK = { taken: 4, asked: 3, held: 2, skipped: 1 };
const K = { cfg: 'notif:cfg', seen: (d) => `notif:seen:${d}`, feed: 'notif:feed', init: 'notif:init', heads: 'notif:heads' };
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const own = (e) => e && e.side && !/^tp-/.test(String(e.id || ''));
const fmt = (v) => (v == null ? '' : Number(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 2 : 5 }));
const WORD = { taken: 'taken', asked: 'asked you', held: 'held back', skipped: 'skipped' };

async function config() {
  const c = parse(await db().get(K.cfg)) || {};
  return { level: LEVELS[c.level] ? c.level : 'all' };
}
async function setConfig(b) {
  const level = String((b && b.level) || '');
  if (!LEVELS[level]) return { error: 'level must be all, held, taken or off' };
  await db().set(K.cfg, { level });
  return { ok: true, level };
}

// The newest setups of every bot, grouped like the Signals tab (one row per market + side + candle + timeframe).
async function fresh(nowMs) {
  const logs = await Promise.all(signals.BOTS.map(({ b, raw, X }) => db().lrange(X.log(raw || b), 0, LOG_N - 1)));
  const groups = new Map();
  signals.BOTS.forEach((bot, i) => {
    for (const e of (logs[i] || []).map(parse)) {
      const act = own(e) && signals.ACT[e.act];
      if (!act || !(nowMs - Date.parse(e.at) < WINDOW_MS)) continue;
      const key = `${e.market || e.sym}|${e.side}|${e.at}|${e.tf || ''}`;
      if (!groups.has(key)) groups.set(key, { key, at: e.at, market: e.market || e.sym, side: e.side, tf: e.tf || null, stop: null, bots: [] });
      const g = groups.get(key);
      if (g.stop == null && e.stop != null) g.stop = e.stop;
      if (g.entry == null && e.entry != null) g.entry = e.entry;
      const row = g.bots.find((x) => x.name === bot.name);
      const why = (e.why || '').replace(/^extra trade \(near miss[^)]*\): /, '');
      if (row) { if (RANK[act] > RANK[row.act]) Object.assign(row, { act, why, id: e.id, extra: !!e.extra }); continue; }
      g.bots.push({ b: bot.b, name: bot.name, act, why, id: e.id, extra: !!e.extra });
    }
  });
  return [...groups.values()].map((g) => ({ ...g, best: Math.max(...g.bots.map((x) => RANK[x.act])) }))
    .sort((x, y) => Date.parse(x.at) - Date.parse(y.at));   // oldest first, so the phone shows them in order
}

// One alert (13 Dec, user: "optimize heading and description, when clicked then opens specific trade"):
//   title  "Gold · Sell · taken by Chart reader 5"   (several bots: "taken by Chart reader 5 + 2 more")
//   body   "Sell at 3,812 · stop 3,840 · 1-hour chart. Why: lower highs, wave 2 pullback. Also: A+ V2 held back."
//   url    the trade itself (/trade?trade=<bot>:<id>) when a bot took it, else the setup on the Signals tab
const TF_WORD = { M5: '5-minute', M15: '15-minute', M30: '30-minute', H1: '1-hour', H4: '4-hour', D1: 'daily' };
const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length <= n ? t : `${t.slice(0, n).replace(/[\s,;:(]+\S*$/, '')}…`; };
// the bots' reasons, shorter and without jargon ("the textbook setup without the full check (…)" etc.)
const plainWhy = (w) => cut(String(w || '')
  .replace(/^close call, asked you on your phone \([^)]*\): /, '')
  .replace(/higher highs and lows/g, 'rising swings').replace(/lower highs and lows/g, 'falling swings')
  .replace(/\bATR\b/g, 'average candle').replace(/\(near miss, score \d+\)/g, '')
  .replace(/^./, (c) => c.toUpperCase()), 110);
function message(g) {
  const word = g.side === 'BUY' ? 'Buy' : 'Sell';
  const top = g.bots.filter((x) => RANK[x.act] === g.best);
  const lead = top[0] || g.bots[0];
  const act = WORD[lead.act];
  const by = lead.act === 'skipped' ? '' : ` by ${lead.name}${top.length > 1 ? ` + ${top.length - 1} more` : ''}`;
  const title = lead.act === 'skipped' ? `${g.market} · ${word} setup · skipped` : `${g.market} · ${word} · ${act}${by}`;
  const price = [g.entry != null ? `${word} at ${fmt(g.entry)}` : null, g.stop != null ? `${g.entry != null ? 'stop' : 'Stop'} ${fmt(g.stop)}` : null, g.tf ? `${TF_WORD[g.tf] || g.tf} chart` : null].filter(Boolean).join(' · ');
  const why = plainWhy(lead.why);
  const others = g.bots.filter((x) => x !== lead && !top.includes(x)).map((x) => `${x.name} ${WORD[x.act]}`);
  const body = [price && `${price}.`, why && `Why: ${why}${/[.…]$/.test(why) ? '' : '.'}`, others.length ? `Also: ${cut(others.join(', '), 70)}.` : null,
    lead.act === 'taken' ? 'Tap to open the trade.' : 'Tap to see the setup.'].filter(Boolean).join(' ');
  return { title: cut(title, 70), body: cut(body, 230) };
}
// where a tap goes: the taken trade (its bot and id), else the setup on the Signals tab
function linkOf(g) {
  const t = g.bots.find((x) => x.act === 'taken' && x.id);
  if (t) return `/trade?trade=${encodeURIComponent(`${t.b}:${t.id}`)}`;
  return `/trade?tab=signals&setup=${encodeURIComponent(g.key)}`;
}

// Called after each run (api/trade-exp-poll.mjs, and the page's Run now). send is ask.sendAll (tests pass a fake).
async function run(nowMs = Date.now(), { send = ask.sendAll } = {}) {
  const { level } = await config();
  if (level === 'off') return { level, sent: 0 };
  // Upstash bandwidth (15 Dec): read each bot's newest decision only; nothing new since the last run -> skip the 50-entry reads
  const heads = (await Promise.all(signals.BOTS.map(({ b, raw, X }) => db().lrange(X.log(raw || b), 0, 0))))
    .map((l) => { const e = parse((l || [])[0]); return e ? `${e.id}|${e.act}|${e.at}` : ''; }).join(';');
  if (heads && heads === (await db().get(K.heads))) return { level, sent: 0, new: 0, same: true };
  await db().set(K.heads, heads, { ex: 3 * 86400 });
  const list = await fresh(nowMs);
  const days = [...new Set([dayOf(nowMs), dayOf(nowMs - WINDOW_MS)])];
  const seenH = Object.assign({}, ...(await Promise.all(days.map((d) => db().hgetall(K.seen(d))))).map((h) => h || {}));
  const todo = list.filter((g) => !seenH[g.key]);
  if (!todo.length) return { level, sent: 0, new: 0 };
  // mark every new setup as seen (also the ones below the level, so raising the level later doesn't resend old ones)
  const dk = K.seen(dayOf(nowMs));
  await db().hset(dk, Object.fromEntries(todo.map((g) => [g.key, 1])));
  await db().expire(dk, 3 * 86400);
  if (!(await db().get(K.init))) { await db().set(K.init, new Date(nowMs).toISOString()); return { level, sent: 0, new: todo.length, first: true }; }
  const pick = todo.filter((g) => g.best >= LEVELS[level]);
  if (!pick.length) return { level, sent: 0, new: todo.length };
  const now = pick.slice(-MAX_PER_RUN), rest = pick.length - now.length;
  const feed = [];
  for (const g of now) {
    const m = message(g);
    const r = await send({ ...m, tag: `sig-${g.key}`.slice(0, 120), data: { url: linkOf(g) } });
    feed.push({ at: new Date(nowMs).toISOString(), setup_at: g.at, url: linkOf(g), ...m, act: Object.keys(RANK).find((a) => RANK[a] === g.best), sent: r.sent || 0, why: r.sent ? null : r.why || null });
  }
  if (rest > 0) {
    const m = { title: `${rest} more signal${rest > 1 ? 's' : ''}`, body: `The bots found ${pick.length} new setups in this check. Open Signals to see them all.` };
    const r = await send({ ...m, tag: `sig-more-${nowMs}`, data: { url: '/trade?tab=signals' } });
    feed.push({ at: new Date(nowMs).toISOString(), ...m, act: 'more', sent: r.sent || 0, why: r.sent ? null : r.why || null });
  }
  await db().lpush(K.feed, ...feed.reverse());   // newest on top
  await db().ltrim(K.feed, 0, FEED_N - 1);
  return { level, new: todo.length, sent: feed.filter((f) => f.sent).length, alerts: feed.length };
}

// "Send the latest now" (a test from the page): the newest n setups at the current level, sent again even if seen.
async function sendLatest(n = 5, nowMs = Date.now(), { send = ask.sendAll } = {}) {
  const { level } = await config();
  const min = LEVELS[level === 'off' ? 'all' : level];
  const pick = (await fresh(nowMs)).filter((g) => g.best >= min).slice(-n);
  if (!pick.length) return { sent: 0, why: 'No signals in the last 24 hours yet (markets may be closed).' };
  const feed = [];
  let res = {};
  for (const g of pick) {
    const m = message(g);
    res = await send({ ...m, tag: `sig-${g.key}`.slice(0, 120), data: { url: linkOf(g) } });
    feed.push({ at: new Date(nowMs).toISOString(), setup_at: g.at, url: linkOf(g), ...m, act: Object.keys(RANK).find((a) => RANK[a] === g.best), test: true, sent: res.sent || 0, why: res.sent ? null : res.why || null });
  }
  await db().lpush(K.feed, ...feed.reverse());
  await db().ltrim(K.feed, 0, FEED_N - 1);
  const ok = feed.filter((f) => f.sent).length;
  return { sent: ok, alerts: feed.length, phones: res.phones, ...(ok ? {} : { why: res.why }) };
}

async function feed(n = 50) {
  return ((await db().lrange(K.feed, 0, Math.min(FEED_N, n) - 1)) || []).map(parse);
}

module.exports = { run, sendLatest, feed, config, setConfig, message, linkOf, fresh, K, LEVELS, MAX_PER_RUN };
