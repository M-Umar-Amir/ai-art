// Insights tab on epical.art/trade (user 15 Dec: "a new panel named insights ... for each bot, the things i have asked you
// before ... only update it once we click the update button there so it doesnt overload website").
// One snapshot of every bot (the main bots and the experiment's versions, Tradepedia's left out), built only when Update is
// pressed and kept in one Redis key. Opening the tab reads that key once (and the page keeps a copy, so a reopen reads
// nothing). The page works out every figure from the compact trade rows below, for whatever period is picked.
//   row: [opened ms, closed ms, market, side 1 buy / -1 sell, pnl $, R, spread paid $, exit, chart, kind, balance after,
//         risk $, spread as a share of the first stop]
//   kind: o = the bot's own setup, x = an extra trade for the daily target, h = closed by you
const { db } = require('./store');
const experiment = require('./experiment');
const versions = require('./versions');
const signals = require('./signals');

const KEY = 'ins:snap', LOCK = 'ins:lock';
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const r2 = (x) => (typeof x === 'number' && isFinite(x) ? Math.round(x * 100) / 100 : null);
const ms = (iso) => { const t = Date.parse(iso); return isFinite(t) ? t : null; };

// the spread a trade paid, in dollars: the stop's dollar value per price unit (risk at the first stop / its distance) x spread
function spreadPaid(t) {
  const sl0 = (t.x && t.x.sl0) ?? (t.own && t.own.trail && t.own.trail.sl0) ?? t.sl;
  const dist = Math.abs(Number(t.entry) - Number(sl0));
  const risk0 = Number(t.risk0 ?? t.risk_amount), vol0 = Number(t.vol0 ?? t.volume), vol = Number(t.volume);
  const sp = Number(t.spread);
  if (!(dist > 0) || !(risk0 > 0) || !(vol0 > 0) || !(sp >= 0)) return null;
  return r2((risk0 / (dist * vol0)) * vol * sp);
}
// the spread as a share of the first stop's distance (what the chart readers' "skip if > 10%" rule looks at)
function spreadShare(t) {
  const sl0 = (t.x && t.x.sl0) ?? (t.own && t.own.trail && t.own.trail.sl0) ?? t.sl;
  const dist = Math.abs(Number(t.entry) - Number(sl0)), sp = Number(t.spread);
  return dist > 0 && sp >= 0 ? Math.round((sp / dist) * 1000) / 1000 : null;
}
const kindOf = (t) => (/by you/.test(String(t.reason || '')) ? 'h' : t.extra ? 'x' : 'o');
const EXIT = (s) => String(s || 'other').replace(/ \(opened before[^)]*\)/, '');

function row(t) {
  return [ms(t.opened_at), ms(t.closed_at), t.market || t.symbol, t.direction === 'SELL' ? -1 : 1, r2(t.pnl), r2(t.r),
    spreadPaid(t), EXIT(t.reason), t.tf || null, kindOf(t), r2(t.balance_after), r2(t.risk0 ?? t.risk_amount), spreadShare(t)];
}

// the snapshot from what was read (kept apart from Redis so the tests can feed records straight in)
function shape({ bots, nowMs = Date.now(), marks = {}, marksX = {}, spreads = {}, float = experiment.floatOrNull }) {
  const out = [];
  for (const bot of bots) {
    const raw = bot.raw;
    const V = raw ? versions.V[raw] : null;
    const closed = (bot.closed || []).map(parse).filter((c) => typeof c.pnl === 'number');
    const open = Object.values(bot.pos || {}).map(parse);
    const mk = raw ? marksX : marks;
    const start = raw ? (V && V.start) || 5000 : experiment.START[bot.b] || 1000;
    const rows = closed.map(row).sort((a, b) => (a[1] || 0) - (b[1] || 0));
    const first = Math.min(...[...closed, ...open].map((t) => ms(t.opened_at)).filter(Boolean), nowMs);
    out.push({
      b: bot.b, name: bot.name, group: bot.group,
      brief: raw ? (V && V.brief) || '' : versions.MAIN_BRIEF[bot.b] || '',
      risk: raw && V ? V.risk : null, start, balance: r2(Number(bot.bal ?? start)), since: first,
      open: open.map((p) => ({ m: p.market || p.symbol, s: p.direction === 'SELL' ? -1 : 1, o: ms(p.opened_at), tf: p.tf || null,
        pnl: mk[p.id] != null ? r2(float(p, mk[p.id], spreads)) : null, risk: r2(p.risk_amount), k: kindOf(p), sp: spreadShare(p) }))
        .sort((a, b) => b.o - a.o),
      t: rows,
    });
  }
  return { at: new Date(nowMs).toISOString(), v: 1, signalsSince: signals.SINCE, bots: out };
}

async function read() {
  const list = signals.BOTS;   // the same bots as the Signals tab: main bots + the experiment's versions, no Tradepedia
  const reads = await Promise.all(list.flatMap(({ b, raw, X }) => {
    const k = raw || b;
    return [db().lrange(X.closed(k), 0, -1), db().hgetall(X.pos(k)), db().get(X.bal(k))];
  }));
  const [s1, s2] = await Promise.all([db().get(experiment.X.snap), db().get(versions.X.snap)]);
  const bots = list.map((x, i) => ({ ...x, closed: reads[3 * i], pos: reads[3 * i + 1], bal: reads[3 * i + 2] }));
  // market details (contract sizes, currency rates) for the open trades' profit now
  try { await require('./registry').ready(bots.flatMap((x) => Object.values(x.pos || {}).map(parse).map((p) => p.symbol))); } catch (e) { /* shown without */ }
  return { bots, marks: (s1 && s1.marks) || {}, marksX: (s2 && s2.marks) || {}, spreads: { ...((s1 && s1.spreads) || {}), ...((s2 && s2.spreads) || {}) } };
}

// Update: one build at a time (two taps or two phones), then stored
async function update({ nowMs = Date.now() } = {}) {
  const got = await db().set(LOCK, '1', { nx: true, ex: 60 });
  if (!got) { const c = await db().get(KEY); return { ...(parse(c) || {}), busy: true }; }
  try {
    const snap = shape({ ...(await read()), nowMs });
    await db().set(KEY, snap);
    return snap;
  } finally { await db().del(LOCK); }
}
async function get() { const c = await db().get(KEY); return c ? parse(c) : { at: null, bots: [] }; }

module.exports = { KEY, shape, update, get, spreadPaid, spreadShare, row };
