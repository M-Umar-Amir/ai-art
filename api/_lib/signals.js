// My bots' signals (user 13 Dec: "for signal panel replace it with my own signals"): every setup the user's own bots
// found lately, from their decision logs, grouped by setup (several bots often see the same candle), with what each bot
// did and how its trade is going. Tradepedia's cards and the Tradepedia versions are left out. Cached 5 minutes (the bots
// run every 15), so an open Signals tab costs a few small reads (Upstash transfer, 13 Dec).
const { db } = require('./store');
const experiment = require('./experiment');
const versions = require('./versions');

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const CACHE = 'sig:mine', TTL = 300, LOG_N = 150, CLOSED_N = 300, KEEP = 200, SKIPPED_N = 50;
// The profit on top of the Signals tab (user 15 Dec: "profits since 14 Dec 2pm"): every trade the bots OPENED since
// Mon 14 Dec 2:00 pm Pakistan time (09:00 UTC), from their full trade records (not only the setups in the list);
// open trades at the last check, a sell with XM's live spread. Each has its open (o) and close (c) time, so the Signals
// tab can show any period (19 Dec, user: "add day/time range").
const SINCE = '2026-12-14T09:00:00.000Z';
const BOTS = [
  ...experiment.BOTS.map((b) => ({ b, X: experiment.X, name: { ta: 'Chart reader 5', ta41: 'Chart reader A+', usd: 'Dollar bot' }[b], group: 'Main' })),   // the scalper removed 14 Dec
  ...versions.BOTS.filter((b) => !/^tp/.test(b) && !versions.V[b].hidden).map((b) => ({ b: `xv:${b}`, raw: b, X: versions.X, name: versions.V[b].short || versions.V[b].name, group: b === 'sb' || b === 'w500' || b === 'ewp' || versions.V[b].kind === 'wl' ? 'Main' : 'Experiment' })),   // the $500 test (14 Dec) and EWP Udemy (16 Dec) are main bots
];
// what the bot did, in four plain words
const ACT = { took: 'taken', 'took-extra': 'taken', asked: 'asked', blocked: 'held', 'extra-blocked': 'held', passed: 'skipped' };
const RANK = { taken: 4, asked: 3, held: 2, skipped: 1 };
const own = (e) => e && e.side && !/^tp-/.test(String(e.id || ''));
const r2 = (x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : null);
const baseId = (id) => String(id || '').replace(/-(x|a|m)$/, '');
// the market's Yahoo symbol, for the setup's chart on the Signals tab (13 Dec: "See why" on every row)
const ownsig = require('./ownsignals');
const MKTS = Object.values({ ...ownsig.ALL, ...ownsig.MARKETS });
const yahooOf = (e) => { const m = MKTS.find((x) => x.symbol === e.sym || x.name === e.market); return m ? m.yahoo : null; };

async function build(nowMs = Date.now()) {
  const reads = await Promise.all(BOTS.flatMap(({ b, raw, X }) => {
    const k = raw || b;
    return [db().lrange(X.log(k), 0, LOG_N - 1), db().hgetall(X.pos(k)), db().lrange(X.closed(k), 0, CLOSED_N - 1)];
  }));
  const snaps = await Promise.all([db().get(experiment.X.snap), db().get(versions.X.snap)]);
  const marks = { ...((snaps[0] && snaps[0].marks) || {}) }, marksX = (snaps[1] && snaps[1].marks) || {};
  const spreads = { ...((snaps[0] && snaps[0].spreads) || {}), ...((snaps[1] && snaps[1].spreads) || {}) };
  const since = [], from = Date.parse(SINCE);
  // market details (contract sizes, currency rates) for every open trade, or their open profit can't be worked out
  try { await require('./registry').ready(reads.filter((_, i) => i % 3 === 1).flatMap((h) => Object.values(h || {}).map(parse).map((p) => p.symbol))); } catch (e) { /* shown without */ }
  const groups = new Map();
  BOTS.forEach((bot, i) => {
    const [log, pos, closed] = reads.slice(3 * i, 3 * i + 3);
    const open = Object.fromEntries(Object.values(pos || {}).map(parse).map((p) => [p.id, p]));
    const done = Object.fromEntries((closed || []).map(parse).map((c) => [c.id, c]));
    const mk = bot.raw ? marksX : marks;
    // every trade opened since SINCE (part closes count; their open rest shows as open)
    for (const c of (closed || []).map(parse)) if (Date.parse(c.opened_at) >= from && typeof c.pnl === 'number') since.push({ b: bot.b, market: c.market || c.symbol, status: 'closed', part: !!c.part, pnl: r2(c.pnl), o: c.opened_at, c: c.closed_at, id: c.id, side: c.direction, tf: c.tf || null, entry: c.entry, exit: c.exit ?? null, reason: c.reason || null, extra: !!c.extra });
    for (const p of Object.values(open)) if (Date.parse(p.opened_at) >= from) since.push({ b: bot.b, market: p.market || p.symbol, status: 'open', o: p.opened_at, id: p.id, side: p.direction, tf: p.tf || null, entry: p.entry, sl: p.sl ?? null, extra: !!p.extra, pnl: mk[p.id] != null ? r2(experiment.floatOrNull(p, mk[p.id], spreads)) : null });
    const seen = new Set();
    for (const e of (log || []).map(parse)) {
      if (!own(e) || !ACT[e.act]) continue;
      // a setup you activated by hand (id ...-<candle ms>-m) belongs to that setup's row, even if it was logged at the
      // time you pressed Activate (before the 13 Dec fix), so the one trade shows once
      const mm = /-(\d{12,})-m$/.exec(String(e.id || '')), at = mm ? new Date(Number(mm[1])).toISOString() : e.at;
      const act = ACT[e.act], key = `${e.market || e.sym}|${e.side}|${at}|${e.tf || ''}`;
      const me = `${bot.b}|${key}`;
      if (seen.has(me)) { // a later run on the same setup: keep the strongest decision (taken > asked > held > skipped)
        const g = groups.get(key), row = g && g.bots.find((x) => x.b === bot.b);
        if (row && RANK[act] > RANK[row.act]) Object.assign(row, { act, why: e.why || '', logId: e.id, rawAct: e.act });
        continue;
      }
      seen.add(me);
      if (!groups.has(key)) groups.set(key, { key, at, market: e.market || e.sym, side: e.side, tf: e.tf || null, y: yahooOf(e), entry: null, stop: null, ta: null, bots: [] });
      const g = groups.get(key);
      if (g.entry == null && e.entry != null) g.entry = e.entry;
      if (g.stop == null && e.stop != null) g.stop = e.stop;
      if (!g.ta && e.ta) g.ta = { trend: e.ta.trend, d1: e.ta.d1, h4: e.ta.h4, wave: e.ta.wave, rsi: e.ta.rsi, fibz: e.ta.fibz };
      if (!g.usd && e.usd) g.usd = { usd24: e.usd.usd24, agrees: e.usd.agrees };
      const byBase = act === 'taken' || act === 'asked';   // a skipped row never borrows a trade
      const p = open[e.id] || done[e.id] || (byBase && (Object.values(open).find((x) => baseId(x.id) === baseId(e.id)) || Object.values(done).find((x) => baseId(x.id) === baseId(e.id))));
      const t = p ? {
        id: p.id, entry: p.entry, sl: p.sl, volume: p.volume, risk: r2(p.risk_amount), opened_at: p.opened_at,
        ...(done[p.id] ? { status: 'closed', pnl: r2(p.pnl), closed_at: p.closed_at, reason: p.reason || p.exit || null }
          : { status: 'open', mark: mk[p.id] ?? null, pnl: r2(mk[p.id] != null ? experiment.floatOrNull(p, mk[p.id], spreads) : null) }),
      } : null;
      g.bots.push({ b: bot.b, logId: e.id, rawAct: e.act, name: bot.name, group: bot.group, act, why: (e.why || '').replace(/^extra trade \(near miss[^)]*\): /, ''), extra: !!e.extra, asked: /-a$/.test(e.id), trade: t });
    }
  });
  // every setup a bot took, asked about or was held back from; only the latest skipped ones (they are most of the log)
  const all = [...groups.values()].map((g) => ({ ...g, best: g.bots.reduce((a, x) => Math.max(a, RANK[x.act]), 0) }))
    .sort((x, y) => Date.parse(y.at) - Date.parse(x.at));
  let skipped = 0;
  const list = all.filter((g) => g.best > 1 || skipped++ < SKIPPED_N).slice(0, KEEP);
  const bots = BOTS.map(({ b, name, group }) => ({ b, name, group }));
  return { at: new Date(nowMs).toISOString(), bots, signals: list, since: { from: SINCE, trades: since } };
}

async function mine({ fresh = false } = {}) {
  if (!fresh) { const c = await db().get(CACHE); if (c) return parse(c); }
  const out = await build();
  await db().set(CACHE, out, { ex: TTL });
  return out;
}

module.exports = { mine, build, BOTS, ACT, SINCE };
