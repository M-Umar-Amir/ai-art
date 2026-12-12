// The new versions (client email, 12 Dec 2026): epical.art/trade/experiment. Each version has its own paper account and only
// writes xv:* keys. The main bots (Tradepedia desk V1, Chart reader 5 V1 "ta", Chart reader A+ V1 "ta41", Scalper V1 "sc",
// Dollar V1 "usd") are untouched and are shown on epical.art/trade.
//   c5v2  Chart reader 5 V2: V1's entries, profit booked as the lab picked (half at the 2nd Fibonacci level, rest on Wilder's
//         volatility exit, stop to break-even after the take)
//   c5v3  Chart reader 5 V3 "manual driven": V1's entries with the rules the user sets on the page (risk, exit, markets, charts)
//   apv2  Chart reader A+ V2: A+'s entries, Wilder's volatility exit (as Chart reader 5 V1)
//   apv3  Chart reader A+ V3: A+'s entries, Wilder + half at the 2nd Fibonacci level, break-even after
//   sc2   Scalper V2: the Elliott rule on 15-minute candles with the 1-hour and 4-hour trends agreeing and RSI divergence or the
//         golden zone; half at the 1st Fibonacci level, rest Wilder (15-minute chart), break-even after. No spread (as Scalper V1).
//   usd2  Dollar V2: the dollar lean at each closed 4-hour candle, 2% risk, Wilder + half at the 1st Fibonacci level
//   usd3  Dollar V3: the same on 1-hour candles (user amendment, 12 Dec)
//   tp2   Tradepedia V2: the new profile (Gold, Silver, BTC, Oil, US30, US100, US500, EURUSD, GBPUSD, USDJPY; all timeframes;
//         strength 7-10)
//   tp3   Tradepedia V3: the 5 best market + strategy + timeframe combinations of the last 5 trading days, picked again each day
//   tp4   Tradepedia V4: every market, timeframes M5 to H1
// The Tradepedia versions use the desk's rulebook (Activated only, target 1 at least 2x the stop, 2% risk) and close on
// Tradepedia's record, like the desk. Lab: trading-automation/ml-lab/scripts/versions_lab.js, tradepedia_versions.js.
const { K, db } = require('./store');
const { INSTRUMENTS, pnl, round } = require('./instruments');
const { RULES } = require('./risk');
const deskRules = require('./rules');
const registry = require('./registry');
const experiment = require('./experiment');
const own = require('./ownsignals');
const chartread = require('./chartread');
const dollar = require('./dollar');
const learn = require('./learn');
const tradepedia = require('./tradepedia');
const universe = require('./universe41');

const HOUR = 3600000, M5 = 300000, M15 = 900000, DAY = 86400000;
const P2 = ['GOLD', 'SILVER', 'BTCUSD', 'OILCash', 'US30Cash', 'US100Cash', 'US500Cash', 'EURUSD', 'GBPUSD', 'USDJPY'];
const TF_M5_H1 = ['M5', 'M10', 'M12', 'M15', 'M20', 'M30', 'H1'];
const C5 = Object.keys(own.MARKETS);
const EXIT_NAMES = {
  vol: "Wilder's volatility exit", trailbe: 'trailing stop + break-even', fibA: 'half at the 1st Fibonacci level, rest Wilder, break-even after',
  fibB: 'a third at the 1st and 2nd Fibonacci levels, rest Wilder, break-even after', fibC: 'half at the 2nd Fibonacci level, rest Wilder, break-even after',
};
// what the lab found (per $10 at risk after XM's spread; picked on 17 Jul 2024 - 31 May 2026, unseen 3 Jun - 4 Dec 2026, this week 7-11 Dec)
const TESTS = {
  c5v2: { pick: 2.47, pickN: 361, unseen: 4.19, se: 1.59, unseenN: 122, week: -132, weekN: 5, v1: { pick: 3.89, unseen: 3.98, week: -132 } },
  apv2: { pick: 1.00, pickN: 927, unseen: 1.35, se: 1.30, unseenN: 278, week: -194, weekN: 11, v1: { pick: 0.86, unseen: 2.16, week: -186 } },
  apv3: { pick: 0.58, pickN: 938, unseen: 1.54, se: 1.02, unseenN: 281, week: -194, weekN: 11, v1: { pick: 0.86, unseen: 2.16, week: -186 } },
  sc2: { nospread: true, pick: 0.31, pickN: 7247, unseen: 0.54, se: 0.41, unseenN: 2455, recent: 0.84, perDay: 15.4, week: -935, weekN: 120, withSpread: { pick: -0.24, unseen: 0.02 } },
  usd2: { pick: -0.01, pickN: 429, unseen: 0.32, se: 1.00, unseenN: 169, week: -92, weekN: 11, v1: { pick: 0.47, unseen: 0.67, week: -71 } },
  usd3: { pick: 0.26, pickN: 1289, unseen: -0.43, se: 0.57, unseenN: 528, week: -105, weekN: 19, v1: { pick: 0.47, unseen: 0.67, week: -71 } },
  tp2: { week: -935, weekN: 92, won: 23, v1: { week: -864, weekN: 146, won: 27 } },
  tp3: { week: -74, weekN: 7, won: 29, note: 'picked on Mon-Wed, tested on Thu-Fri; on the days it was picked on: +$390' },
  tp4: { week: -698, weekN: 137, won: 29, v1: { week: -864, weekN: 146, won: 27 } },
};
const V = {
  c5v2: { kind: 'chart', brief: "Chart reader 5's entries; half the profit taken at the 2nd Fibonacci level, the rest rides Wilder's exit", name: 'Chart reader 5 · V2', short: '5 V2', start: 5000, risk: 1, markets: C5, tfs: ['H1', 'H4'], exit: 'fibC',
    about: "Chart reader 5's entries (gold, silver, Nasdaq, oil, Bitcoin on 1-hour and 4-hour charts). Profit booking: half at the 2nd Fibonacci level, the rest on Wilder's volatility exit, the stop to break-even after the take." },
  c5v3: { kind: 'chart', brief: "Chart reader 5's entries with your own risk, exit, markets and charts", name: 'Chart reader 5 · V3 (your rules)', short: '5 V3', start: 5000, risk: 1, markets: C5, tfs: ['H1', 'H4'], exit: 'vol', manual: true,
    about: "Chart reader 5's entries with the rules you set below: risk per trade, exit, markets and charts. It starts as V1." },
  apv2: { kind: 'chart', brief: "Chart reader A+'s entries with Wilder's volatility exit instead of the trailing stop", name: 'Chart reader A+ · V2', short: 'A+ V2', start: 5000, risk: 1, markets: 'aplus', tfs: ['H1', 'H4'], exit: 'vol',
    about: "Chart reader A+'s entries (the A+ markets, currencies not traded) with Wilder's volatility exit, as Chart reader 5 V1." },
  apv3: { kind: 'chart', brief: "Chart reader A+'s entries; Wilder's exit plus half the profit at the 2nd Fibonacci level", name: 'Chart reader A+ · V3', short: 'A+ V3', start: 5000, risk: 1, markets: 'aplus', tfs: ['H1', 'H4'], exit: 'fibC',
    about: "Chart reader A+'s entries with Wilder's volatility exit plus profit taking: half at the 2nd Fibonacci level, the stop to break-even after." },
  sc2: { kind: 'm15', brief: "15-minute Elliott wave pullbacks when the 1-hour and 4-hour trends agree; half off at the 1st Fibonacci level", name: 'Scalper · V2', short: 'Scalper V2', start: 5000, risk: 0.5, exit: 'fibA', nospread: true,
    about: 'The Elliott wave rule on 15-minute candles of the 41 markets: the 1-hour and 4-hour trends agree, a wave 2 or 4 pullback with RSI divergence or in the golden zone. Half at the 1st Fibonacci level, the rest on Wilder\'s exit, break-even after. No spread, like Scalper V1.' },
  usd2: { kind: 'usd', brief: "Follows the US dollar's move on 4-hour candles of gold, silver, Nasdaq, oil, Bitcoin; 2% risk (up to 11% when the 0.01 lot needs it), Wilder + Fibonacci exit", name: 'Dollar · V2', short: 'Dollar V2', start: 1000, risk: 2, maxRisk: 11, tf: 240, exit: 'fibA',
    about: "The dollar's lean (its 24-hour move and its link with each market) at each closed 4-hour candle of gold, silver, Nasdaq, oil and Bitcoin. 2% risk, stop 1.5 average candles; half at the 1st Fibonacci level, the rest on Wilder's exit." },
  usd3: { kind: 'usd', brief: "Follows the US dollar's move on 1-hour candles; 2% risk, Wilder + Fibonacci exit", name: 'Dollar · V3', short: 'Dollar V3', start: 1000, risk: 2, tf: 60, exit: 'fibA',
    about: "The same as V2 on 1-hour candles: 2% risk, Wilder's exit with half at the 1st Fibonacci level." },
  tp2: { kind: 'tp', brief: "Tradepedia's new profile: 10 markets, strength 7-10, the desk's rulebook", name: 'Tradepedia · V2', short: 'Tradepedia V2', start: 1000, risk: 2,
    about: 'The new profile: Gold, Silver, BTC, Oil, US30, US100, US500, EURUSD, GBPUSD, USDJPY; every timeframe; strength 7-10. The desk\'s rulebook (target 1 at least 2x the stop, 2% risk); closes on Tradepedia\'s record.' },
  tp3: { kind: 'tp', brief: "Only Tradepedia's 5 best market + strategy + timeframe combinations of the last 5 trading days", name: 'Tradepedia · V3 (top 5)', short: 'Tradepedia V3', start: 1000, risk: 2,
    about: 'Only the 5 best market + strategy + timeframe combinations of the last 5 trading days (after XM\'s spread, at least 3 finished signals each), picked again every day. The desk\'s rulebook; closes on Tradepedia\'s record.' },
  tp4: { kind: 'tp', brief: "Every Tradepedia market, timeframes M5 to H1 only, the desk's rulebook", name: 'Tradepedia · V4 (M5-H1)', short: 'Tradepedia V4', start: 1000, risk: 2,
    about: 'Every market, timeframes M5 to H1 only. The desk\'s rulebook; closes on Tradepedia\'s record.' },
};
const BOTS = Object.keys(V);
// the main bots on epical.art/trade (user, 12 Dec: "for every bot write its one line brief explanation in brackets")
const MAIN_BRIEF = {
  desk: "Follows Tradepedia's Activated signals with the rulebook: target 1 at least 2x the stop, 2% risk",
  ta: 'Its own Elliott wave trades on gold, silver, Nasdaq, oil and Bitcoin (1-hour and 4-hour); Wilder\'s volatility exit',
  ta41: 'The same Elliott rule on the A+ markets (currencies not traded); trailing stop with a break-even lock',
  sc: '5-minute short-candle reversals and colour fades on 41 markets; pays no spread',
  usd: "Trades gold, silver, Nasdaq, oil and Bitcoin when the US dollar's move points the same way; trailing stop",
};
const MAX_OPEN_RISK = 20, KEEP_CLOSED = 500, KEEP_LOG = 200, LOOKBACK_MS = 6 * HOUR;
const X = {
  meta: 'xv:meta', lock: 'xv:lock', seen: 'xv:seen', done: 'xv:done', snap: 'xv:snap', pick: 'xv:tp3:pick', settings: 'xv:c5v3:settings',
  bal: (b) => `xv:${b}:balance`, pos: (b) => `xv:${b}:pos`, closed: (b) => `xv:${b}:closed`, log: (b) => `xv:${b}:log`,
};
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const isoOf = (ms) => new Date(ms).toISOString();
// maxRisk (user, 12 Dec: "Dollar bot v2, increase size limit"): the most one trade may risk when even the smallest lot is above
// the usual band (risk x 1.2). Only lets the 0.01 lot through on wide stops; normal trades keep their size.
const rulesFor = (riskPct, maxRisk) => { const r = { ...deskRules.riskRules(RULES, { riskPct, maxOpenRisk: MAX_OPEN_RISK }), maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
  if (maxRisk > r.maxPct) r.maxPct = maxRisk; return r; };

// ---- the user's rules for Chart reader 5 V3 ----
const MANUAL_DEFAULT = { risk: 1, exit: 'vol', markets: C5, tfs: ['H1', 'H4'] };
function cleanSettings(s) {
  const o = { ...MANUAL_DEFAULT, ...(s || {}) };
  const risk = Number(o.risk);
  return {
    risk: Number.isFinite(risk) ? Math.min(3, Math.max(0.25, Math.round(risk * 4) / 4)) : 1,
    exit: EXIT_NAMES[o.exit] ? o.exit : 'vol',
    markets: (Array.isArray(o.markets) ? o.markets : C5).filter((m) => C5.includes(m)),
    tfs: (Array.isArray(o.tfs) ? o.tfs : ['H1', 'H4']).filter((t) => own.TFS[t]),
  };
}
async function setSettings(body) {
  const s = cleanSettings(body);
  if (!s.markets.length) return { error: 'pick at least one market' };
  if (!s.tfs.length) return { error: 'pick at least one chart (1-hour or 4-hour)' };
  await db().set(X.settings, { ...s, at: new Date().toISOString() });
  return { ok: true, settings: s };
}

// ---- Fibonacci profit levels ----
// Elliott setups: wave 1 projected from the pullback's low (entering wave 3: 1.0, 1.618, 2.618 x wave 1; entering wave 5:
// 0.618, 1.0, 1.618 x wave 1), only levels beyond the entry price.
function fibElliott(w, J, price) {
  const side = J.side === 'BUY' ? 1 : -1, zz = chartread.zigzag(w, 1.5 * J.atr);
  const P = zz.pivots.map((p) => p.p * side), n = P.length - 1, pv = J.close * side;
  if (n < (J.wave === 4 ? 3 : 1)) return [];
  const low = Math.min(zz.open ? zz.open.p * side : pv, pv);
  const L1 = J.wave === 4 ? P[n - 2] - P[n - 3] : P[n] - P[n - 1];
  const ks = J.wave === 4 ? [0.618, 1.0, 1.618] : [1.0, 1.618, 2.618];
  return ks.map((k) => (low + k * L1) * side).filter((v) => side * (v - price) > 0);
}
// Any other trade: the last finished swing the trade's way, projected from the latest opposite turn (or the price) at 1.0, 1.618.
function fibSwing(w, side, atr, price) {
  const zz = chartread.zigzag(w, 1.5 * atr), P = zz.pivots.map((p) => ({ v: p.p * side, top: (p.type === 'H') === (side > 0) }));
  const pv = w[w.length - 1][4] * side;
  let leg = null;
  for (let i = P.length - 1; i >= 1; i--) if (P[i].top && !P[i - 1].top) { leg = P[i].v - P[i - 1].v; break; }
  const lastLow = [...P].reverse().find((p) => !p.top);
  const baseV = Math.min(lastLow ? lastLow.v : pv, pv);
  if (!(leg > 0)) return [];
  return [1.0, 1.618].map((k) => (baseV + k * leg) * side).filter((v) => side * (v - price) > 0);
}
// the take-profit plan: [[price, share of the first volume]] + runner + break-even
function planOf(exit, F) {
  const t = (arr) => arr.filter((x) => x[0] != null && Number.isFinite(x[0]));
  if (exit === 'fibA') return { runner: 'vol', be: 'first', takes: t([[F[0], 0.5]]) };
  if (exit === 'fibB') return { runner: 'vol', be: 'first', takes: t([[F[0], 1 / 3], [F[1], 1 / 3]]) };
  if (exit === 'fibC') return { runner: 'vol', be: 'first', takes: t([[F[1], 0.5]]) };
  if (exit === 'trailbe') return { runner: 'trail', be: '1R', takes: [] };
  return { runner: 'vol', be: null, takes: [] };
}

// ---- the exit of an open trade ----
// Replays the trade from its open on the bars (hourly, then 5-minute where there are some): the stop first, then the takes
// (each once), then the runner: Wilder's volatility exit at the closes of the trade's chart (best close -/+ 3 x ATR(7)), or the
// 1.5-ATR trail from +1R at hourly closes. 48 candles of the chart at most. Returns { events: [{ kind: 'take', k, price, at }],
// exit: { price, reason, at } | null, sl, vstop } with prices before the spread (a sell pays it in book()).
function walkX(p, bars, chart, nowMs) {
  const x = p.x, side = p.direction === 'BUY' ? 1 : -1, sd = Math.abs(p.entry - x.sl0), sp = p.spread || 0;
  const beAt = side > 0 ? p.entry : p.entry - sp;   // not rounded: a touch of the exact level counts (lab parity)
  let stop = x.sl0, best = p.entry, bestC = p.entry, vstop = null, last = null, firstTake = false;
  const events = [];
  for (const [t, h, l, c, len] of bars) {
    if (t < Date.parse(p.opened_at)) continue;
    if (t + len > x.deadline) break;
    if (side > 0 ? l <= stop : h >= stop) {
      const why = stop === x.sl0 ? 'stop-loss' : Math.abs(stop - beAt) < 1e-12 ? 'break-even' : 'trailing-stop';
      return { events, exit: { price: stop, reason: why, at: Math.min(t + len, nowMs) }, sl: stop, vstop };
    }
    (x.takes || []).forEach((tk, k) => {
      if (tk.hit != null) { if (!firstTake) firstTake = true; return; }
      if (side > 0 ? h >= tk.px : l <= tk.px) { tk.hit = t + len; events.push({ kind: 'take', k, price: tk.px, at: Math.min(t + len, nowMs) }); firstTake = true; }
    });
    if (x.be === 'first' && firstTake) stop = side > 0 ? Math.max(stop, beAt) : Math.min(stop, beAt);
    last = c; best = side > 0 ? Math.max(best, h) : Math.min(best, l);
    const up1R = side * (best - p.entry) >= sd;
    if (x.be === '1R' && up1R) stop = side > 0 ? Math.max(stop, beAt) : Math.min(stop, beAt);
    if (x.runner === 'trail' && (t + len - (x.off || 0)) % HOUR === 0 && up1R) {
      const ts = Number((best - side * 1.5 * x.atr).toPrecision(8));
      stop = side > 0 ? Math.max(stop, ts) : Math.min(stop, ts);
    }
    if (x.runner === 'vol' && chart) {
      const q = chart.idx.get(t + len);
      if (q != null && chart.a[q] != null) {
        const C = chart.cs[q][4];
        bestC = side > 0 ? Math.max(bestC, C) : Math.min(bestC, C);
        if (vstop != null && side * (C - vstop) < 0) return { events, exit: { price: C, reason: 'volatility-stop', at: Math.min(t + len, nowMs) }, sl: stop, vstop };
        const v = Number((bestC - side * 3 * chart.a[q]).toPrecision(8));
        vstop = vstop == null ? v : side > 0 ? Math.max(vstop, v) : Math.min(vstop, v);
      }
    }
  }
  if (x.deadline <= nowMs) return { events, exit: { price: last != null ? last : p.entry, reason: 'time-limit', at: x.deadline }, sl: stop, vstop };
  return { events, exit: null, sl: stop, vstop };
}
// The chart of the trade for Wilder's exit: candles of its timeframe built from the bars, ATR(7), indexed by closing time
// (only when the bar that ends the candle exists).
function chartOf(base, tfMin, off = 0) {
  const tfms = tfMin * 60000, cs = own.resample(base, tfMin, off), step = base.length > 1 ? base[1][0] - base[0][0] : HOUR;
  const ends = new Set(base.map((b) => b[0] + Math.min(step, HOUR)));
  return { tfms, cs, a: own.atrWilder(cs, 7), idx: new Map(cs.map((c, i) => [c[0] + tfms, i]).filter(([e]) => ends.has(e))) };
}
// bars for the walk: hourly before the 5-minute bars start, then 5-minute ([t, h, l, c, len])
function barsOf(hourly, five, from) {
  const fineFrom = five && five.length ? five[0][0] : Infinity;
  return [...(hourly || []).filter((b) => b[0] >= from && b[0] + HOUR <= fineFrom).map((b) => [b[0], b[2], b[3], b[4], HOUR]),
    ...(five || []).filter((b) => b[0] >= from).map((b) => [b[0], b[2], b[3], b[4], M5])];
}

// ---- money ----
function lotSplit(sym, v0, share, have) {
  const inst = INSTRUMENTS[sym] || {}, step = inst.step || 0.01, min = inst.min || step;
  let v = Math.floor((v0 * share + 1e-9) / step) * step;
  v = Number(v.toFixed(6));
  if (v < min) return 0;
  if (have - v < min - 1e-9) return Number(have.toFixed(6));       // what would be left is too small: close it all
  return v;
}
function book(p, volume, level, reason, at, acct) {
  const inst = INSTRUMENTS[p.symbol] || {};
  const price = p.direction === 'SELL' && p.spread ? Number((level + p.spread).toFixed(inst.digits ?? 5)) : level;
  let profit = 0;
  try { profit = round(pnl(p.symbol, p.direction, volume, p.entry, price), 2); } catch (e) { return null; }
  acct.balance = round(acct.balance + profit, 2);
  const riskPart = p.risk0 > 0 ? p.risk0 * volume / p.vol0 : null;
  return { profit, rec: { ...p, volume, exit: price, pnl: profit, reason, r: riskPart ? round(profit / riskPart, 2) : null, closed_at: isoOf(at), balance_after: acct.balance, part: volume < p.vol0 - 1e-9 } };
}

// ---- prices (one memo per run, shared with experiment.run when the poll passes the same fetchChart) ----
function memoChart(fc) {
  const m = new Map();
  return (sym, iv, range) => { const k = `${sym}|${iv}|${range}`; if (!m.has(k)) m.set(k, fc(sym, iv, range).catch((e) => { m.delete(k); throw e; })); return m.get(k); };
}

async function loadAccounts() {
  await Promise.all(BOTS.map((b) => db().set(X.bal(b), V[b].start, { nx: true })));
  const vals = await Promise.all(BOTS.flatMap((b) => [db().get(X.bal(b)), db().hgetall(X.pos(b))]));
  const out = {};
  BOTS.forEach((b, i) => { const h = vals[2 * i + 1]; out[b] = { balance: Number(vals[2 * i]), positions: h ? Object.values(h).map(parse) : [] }; });
  await registry.ready(BOTS.flatMap((b) => out[b].positions.map((p) => p.symbol)));
  return out;
}

// ---- Tradepedia V3: the top 5 combinations of the last 5 trading days, once a day ----
async function topPick(nowMs) {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const old = await db().get(X.pick);
  if (old && old.day === day) return old;
  const flat = (await db().hgetall(K.mlRows)) || {};
  const rows = Object.values(flat).map(parse).filter((r) => r && r.raw);
  let spreadOf = () => 0;
  try { spreadOf = await learn.costs(rows); } catch (e) { /* gross */ }
  // the last 5 weekdays before today
  const days = [];
  for (let d = Date.parse(day) - DAY; days.length < 5; d -= DAY) { const wd = new Date(d).getUTCDay(); if (wd !== 0 && wd !== 6) days.push(d); }
  const from = Math.min(...days), to = Date.parse(day);
  const g = {};
  for (const row of rows) {
    const raw = row.raw, o = learn.outcome(raw);
    if (!o || !o.final || o.r.t1 == null || !(o.act >= from && o.act < to)) continue;
    const en = Number(raw.en), s2 = Number(raw.s2), t1 = Number(raw.t1), risk = Math.abs(en - s2);
    if (!(risk > 0) || Math.abs(t1 - en) / risk < 2) continue;                    // the rulebook's 1:2
    const k = `${raw.symbol}|${raw.fullStrategy || ''}|${raw.timeframe}`;
    (g[k] = g[k] || []).push(learn.netR(o.r.t1, risk, spreadOf(row) || 0));
  }
  const list = Object.entries(g).filter(([, v]) => v.length >= 3).map(([k, v]) => { const [symbol, strategy, tf] = k.split('|'); return { symbol, strategy, tf, n: v.length, r: round(v.reduce((a, b) => a + b, 0), 2) }; })
    .sort((a, b) => b.r - a.r).slice(0, 5).filter((x) => x.r > 0);
  const pick = { day, from: isoOf(from), to: isoOf(to), list };
  await db().set(X.pick, pick);
  return pick;
}

// ---- one run ----
async function run(opts = {}) {
  const now = opts.now || new Date(), nowMs = now.getTime();
  if (!(await db().set(X.lock, 1, { nx: true, ex: 280 }))) return { skipped: 'another run is in progress' };
  const fc = opts.fetchChart || memoChart(require('./market').fetchChart);
  try {
    let meta = (await db().get(X.meta)) || { started_at: isoOf(nowMs), bots_started: {} };
    const fresh = BOTS.filter((b) => !(meta.bots_started || {})[b]);
    if (fresh.length) { meta = { ...meta, bots_started: { ...(meta.bots_started || {}), ...Object.fromEntries(fresh.map((b) => [b, isoOf(nowMs)])) } }; await db().set(X.meta, meta); }
    const accts = await loadAccounts();
    const manual = cleanSettings(await db().get(X.settings));
    const seen = (await db().hgetall(X.seen)) || {}, seenW = {};
    const writes = { closes: [], opens: [], moves: [], logs: Object.fromEntries(BOTS.map((b) => [b, []])) };
    const marks = {};
    const riskOf = (b) => (b === 'c5v3' ? manual.risk : V[b].risk);
    const exitFor = (b) => (b === 'c5v3' ? manual.exit : V[b].exit);

    // prices: hourly (6 months) of the A+ markets + the 5, 5-minute of markets with an open trade
    const openChart = BOTS.filter((b) => V[b].kind === 'chart' || V[b].kind === 'usd').flatMap((b) => accts[b].positions.map((p) => p.x.mk));
    const chartMkts = { ...own.V2, ...own.MARKETS, ...Object.fromEntries(openChart.map((mk) => [mk, own.ALL[mk]]).filter(([, m]) => m)) };
    let px = {};
    try { px = await own.load({ fetchChart: fc, nowMs, markets: chartMkts, fine: [...new Set(openChart)] }); } catch (e) { px = {}; }
    // the scalper's 15-minute world: 5-minute bars (5 days) and hourly (1 month) of the 41
    let five = {}, hour1 = {};
    const scMkts = Object.keys(own.ALL);
    await Promise.all(Array.from({ length: 8 }, async (_, w) => {
      for (let i = w; i < scMkts.length; i += 8) {
        const mk = scMkts[i], m = own.ALL[mk];
        try { const r = await fc(m.yahoo, '5m', '5d'); five[mk] = { k: r.candles.filter((b) => b.t % M5 === 0 && b.t + M5 <= nowMs && b.h >= b.l).map((b) => [b.t, b.o, b.h, b.l, b.c]), price: r.price }; } catch (e) { five[mk] = null; }
        try { const r = await fc(m.yahoo, '60m', '1mo'); hour1[mk] = r.candles.filter((b) => b.t + HOUR <= nowMs).map((b) => [b.t, b.o, b.h, b.l, b.c]); } catch (e) { hour1[mk] = null; }
      }
    }));
    let usdSnap = null;
    try { usdSnap = await (opts.dollarLoad || dollar.load)(); } catch (e) { usdSnap = null; }

    // 1. open trades: takes and exits
    const det = await (async () => {
      const uids = BOTS.filter((b) => V[b].kind === 'tp').flatMap((b) => accts[b].positions.map((p) => p.uid));
      return uids.length ? experiment.details(uids, { fetchDetail: opts.fetchDetail }) : new Map();
    })();
    for (const b of BOTS) {
      const acct = accts[b];
      for (const p of [...acct.positions]) {
        if (V[b].kind === 'tp') {
          const d = det.get(p.uid);
          if (!d) continue;
          const lastC = (d.candles || [])[d.candles.length - 1];
          if (lastC) marks[p.id] = lastC[4];
          const ex = experiment.exitOf(p, d, nowMs);
          if (ex) { const r = closeAll(b, acct, p, ex.price, ex.reason, ex.at, true); if (r) writes.closes.push(r); }
          continue;
        }
        let d, chart, bars;
        if (V[b].kind === 'm15') {
          const f = five[p.x.mk]; if (!f) continue;
          marks[p.id] = f.price ?? f.k[f.k.length - 1][4];
          bars = f.k.map((q) => [q[0], q[2], q[3], q[4], M5]);
          chart = chartOf(f.k, 15);
        } else {
          d = px[p.x.mk]; if (!d) continue;
          if (d.price != null) marks[p.id] = d.price;
          bars = barsOf(d.hourly, d.five, Date.parse(p.opened_at));
          chart = chartOf(d.hourly, p.x.tf, d.off || 0);
        }
        const w = walkX(p, bars, chart, nowMs);
        for (const e of w.events) {
          const tk = p.x.takes[e.k];
          if (tk.done) continue;
          tk.done = true;
          const v = lotSplit(p.symbol, p.vol0, tk.share, p.volume);
          if (!v) { tk.skipped = 'too small to split at this lot size'; writes.moves.push({ b, p }); continue; }
          const r = book(p, v, tk.px, `profit taken at Fibonacci level ${e.k + 1}`, e.at, acct);
          if (!r) continue;
          p.volume = Number((p.volume - v).toFixed(6));
          writes.closes.push({ b, id: `${p.id}~t${e.k + 1}`, part: true, ...r });
          if (p.volume <= 1e-9) { acct.positions.splice(acct.positions.indexOf(p), 1); writes.closes.push({ b, id: p.id, gone: true }); break; }
          writes.moves.push({ b, p });
        }
        if (!acct.positions.includes(p)) continue;
        if (w.exit) { const r = closeAll(b, acct, p, w.exit.price, w.exit.reason, w.exit.at, false); if (r) writes.closes.push(r); continue; }
        if (w.sl !== p.sl || (w.vstop ?? null) !== (p.x.vstop ?? null)) { p.sl = w.sl; p.x.vstop = w.vstop ?? null; writes.moves.push({ b, p }); }
      }
    }
    function closeAll(b, acct, p, level, reason, at, tpPrice) {
      const k = acct.positions.indexOf(p);
      if (k < 0) return null;
      acct.positions.splice(k, 1);
      // Tradepedia's exitOf already added a sell's spread
      const r = tpPrice ? bookAt(p, p.volume, level, reason, at, acct) : book(p, p.volume, level, reason, at, acct);
      delete marks[p.id];
      return r ? { b, id: p.id, ...r } : null;
    }
    function bookAt(p, volume, price, reason, at, acct) {
      let profit = 0;
      try { profit = round(pnl(p.symbol, p.direction, volume, p.entry, price), 2); } catch (e) { return null; }
      acct.balance = round(acct.balance + profit, 2);
      return { profit, rec: { ...p, exit: price, pnl: profit, reason, r: p.risk0 > 0 ? round(profit / p.risk0, 2) : null, closed_at: isoOf(at), balance_after: acct.balance } };
    }

    // 2. chart readers V2/V3 + A+ V2/V3: the newest closed 1-hour / 4-hour candle of each market, judged once (15-45 min after it closed)
    const open = (b, p, logEntry) => { accts[b].positions.push(p); marks[p.id] = p.entry; writes.opens.push({ b, p }); writes.logs[b].push({ ...logEntry, act: 'took', risk_usd: p.risk_amount, stop: p.sl }); };
    const pass = (b, e, why) => writes.logs[b].push({ ...e, act: 'passed', why });
    const sizeIt = (b, sym, label, side, en, sl, spread) => experiment.sizeCore(accts[b], marks, { sym, label, direction: side, en, sl, tp: null, spread, sellSpreadInRisk: false, rules: rulesFor(riskOf(b), V[b].maxRisk) }, now);
    const chartBots = BOTS.filter((b) => V[b].kind === 'chart');
    for (const mk of Object.keys(chartMkts)) {
      const d = px[mk], m = own.ALL[mk];
      if (!d || !m) continue;
      for (const [tfName, tf] of Object.entries(own.TFS)) {
        const cand = own.latestCandle(d.hourly, tf, nowMs, d.off || 0);
        if (!cand || nowMs - cand.t < own.SETTLE_MS) continue;
        const want = chartBots.filter((b) => {
          const mkts = b === 'c5v3' ? manual.markets : V[b].markets === 'aplus' ? Object.keys(own.V2) : V[b].markets;
          const tfs = b === 'c5v3' ? manual.tfs : V[b].tfs;
          return mkts.includes(mk) && tfs.includes(tfName) && Number(seen[`${b}:${mk}:${tfName}`] || 0) < cand.t;
        });
        if (!want.length) continue;
        want.forEach((b) => { seenW[`${b}:${mk}:${tfName}`] = cand.t; });
        if (nowMs - cand.t > own.FRESH_MS || cand.none) continue;
        const jd0 = own.judge(cand.window), jd = jd0.take ? own.topDown(jd0, cand.window, d.hourly, cand.t, d.off || 0) : jd0;
        for (const b of want) {
          const id = `${b}-${mk}-${tfName}-${cand.t}`;
          const e = { id, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: jd.side || null, tf: tfName };
          let why = jd.take ? null : jd.why;
          if (!why && V[b].markets === 'aplus') why = own.skip41(m.group);
          if (!why && accts[b].positions.some((p) => p.x.mk === mk && p.x.tf === tf)) why = `a trade on the ${m.name} ${tfName} chart is still open`;
          if (!why) why = own.recheck(jd, d.price);
          if (why) { pass(b, e, why); continue; }
          let sym = m.symbol;
          try { const r = await registry.ensure(m.symbol, { ref: d.price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeIt says so */ }
          const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
          const spread = m.spread != null ? m.spread : round(m.bp / 1e4 * d.price, dg);
          why = own.spreadCheck(jd, d.price, spread);
          if (why) { pass(b, e, why); continue; }
          const size = sizeIt(b, sym, m.name, jd.side, d.price, jd.stop, spread);
          if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); continue; }
          const ex = exitFor(b), F = fibElliott(cand.window, jd, d.price), pl = planOf(ex, F);
          const p = { id, symbol: sym, market: m.name, direction: jd.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(jd.stop, dg), tp: null,
            target: EXIT_NAMES[ex], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: tfName, spread,
            x: { mk, yahoo: m.yahoo, tf, off: d.off || 0, candle: isoOf(cand.t), exit: ex, runner: pl.runner, be: pl.be, sl0: round(jd.stop, dg), atr: Number(jd.atr.toPrecision(8)),
              takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nowMs + own.HOLD * tf * 60000, fib: F.map((v) => round(v, dg)) },
            ta: jd.info, why: jd.why, ...(jd.levels ? { levels: jd.levels } : {}) };
          open(b, p, { ...e, why: jd.why });
        }
      }
    }

    // 3. dollar V2 (4-hour) and V3 (1-hour)
    const USD = { GOLD: 'gold', SILVER: 'silver', NASDAQ: 'nasdaq', OIL: 'oil', BTC: 'btc' };
    for (const b of BOTS.filter((x) => V[x].kind === 'usd')) {
      const tf = V[b].tf, tfName = tf === 240 ? 'H4' : 'H1';
      for (const [mk, key] of Object.entries(USD)) {
        const d = px[mk], m = own.MARKETS[mk];
        if (!d || !m) continue;
        const cand = own.latestCandle(d.hourly, tf, nowMs, d.off || 0);
        if (!cand || nowMs - cand.t < own.SETTLE_MS || Number(seen[`${b}:${mk}`] || 0) >= cand.t) continue;
        seenW[`${b}:${mk}`] = cand.t;
        if (nowMs - cand.t > own.FRESH_MS || cand.none) continue;
        const L = usdSnap ? dollar.leanAt(usdSnap, key, cand.t) : null;
        const e = { id: `${b}-${mk}-${tfName}-${cand.t}`, at: isoOf(cand.t), sym: m.symbol, market: m.name, side: L && L.side, tf: tfName,
          ...(L ? { usd: { side: L.side, points: L.points, usd24: L.usd24, r30: L.r30 } } : {}) };
        if (!L) { writes.logs[b].push({ ...e, act: 'no-score', why: 'the dollar prices could not be read' }); continue; }
        if (!L.side) { pass(b, e, L.why); continue; }
        if (accts[b].positions.some((p) => p.x.mk === mk)) { pass(b, e, `a trade on ${m.name} is still open`); continue; }
        const atr = chartread.atr(cand.window);
        if (!(atr > 0)) { pass(b, e, 'the candles have no range'); continue; }
        const s = L.side === 'BUY' ? 1 : -1, stop = d.price - s * 1.5 * atr, dg = (INSTRUMENTS[m.symbol] || {}).digits ?? 5;
        const size = sizeIt(b, m.symbol, m.name, L.side, d.price, stop, m.spread);
        if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); continue; }
        const F = fibSwing(cand.window, s, atr, d.price), pl = planOf(V[b].exit, F);
        const why = `the dollar's 24-hour move (${L.usd24 > 0 ? '+' : ''}${L.usd24}%) points ${L.side === 'BUY' ? 'up' : 'down'} for ${m.name} (link ${L.r30})`;
        const p = { id: e.id, symbol: m.symbol, market: m.name, direction: L.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
          target: EXIT_NAMES[V[b].exit], risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nowMs), tf: tfName, spread: m.spread,
          x: { mk, yahoo: m.yahoo, tf, off: d.off || 0, candle: isoOf(cand.t), exit: V[b].exit, runner: pl.runner, be: pl.be, sl0: round(stop, dg), atr: Number(atr.toPrecision(8)),
            takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nowMs + 48 * tf * 60000, fib: F.map((v) => round(v, dg)) }, why };
        open(b, p, { ...e, why });
      }
    }

    // 4. scalper V2: 15-minute candles closed 10-40 minutes ago, entered at the next 5-minute open (no spread), then replayed
    let scChecked = 0;
    for (const mk of scMkts) {
      const f = five[mk], h = hour1[mk], m = own.ALL[mk];
      if (!f || !h || !m || f.k.length < 200) continue;
      const cs = own.resample(f.k, 15, 0), ends = new Set(f.k.map((q) => q[0] + M5));
      const last = Number(seen[`sc2:${mk}`] || 0);
      for (let j = own.WIN - 1; j < cs.length; j++) {
        const close = cs[j][0] + M15;
        if (close <= last || close > nowMs - 10 * 60000 || !ends.has(close)) continue;
        seenW[`sc2:${mk}`] = close;
        if (close < nowMs - 40 * 60000) continue;
        scChecked++;
        const w = cs.slice(j - own.WIN + 1, j + 1), J = own.judge(w);
        if (!J.take) continue;
        const side = J.side === 'BUY' ? 1 : -1;
        const t1 = own.trendAt(h, HOUR, 0, close), t4 = own.trendAt(h, 4 * HOUR, 0, close);
        const e = { id: `sc2-${mk}-${close}`, at: isoOf(close), sym: m.symbol, market: m.name, side: J.side, tf: 'M15' };
        if (!(t1 && t4 && t1.s * side >= 1 && t4.s * side >= 1)) { pass('sc2', e, `the 1-hour and 4-hour trends do not agree (1-hour ${t1 ? t1.word : '?'}, 4-hour ${t4 ? t4.word : '?'})`); continue; }
        const zz = chartread.zigzag(w, 1.5 * J.atr);
        if (!(chartread.divergenceOf(w, zz, side, J.atr).s === 1 || chartread.fibZoneOf(J.wave, J.info.fib).s === 1)) { pass('sc2', e, 'no RSI divergence and the pullback is outside the golden zone'); continue; }
        if (accts.sc2.positions.some((p) => p.x.mk === mk)) { pass('sc2', e, `a trade on ${m.name} is still open`); continue; }
        const nb = f.k.find((q) => q[0] >= close);
        if (!nb) continue;
        const en = nb[1];
        if (side * (en - J.stop) <= 0) { pass('sc2', e, 'the price opened beyond the stop'); continue; }
        let sym = m.symbol;
        try { const r = await registry.ensure(m.symbol, { ref: en }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizeIt says so */ }
        const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
        const size = sizeIt('sc2', sym, m.name, J.side, en, J.stop, 0);
        if (!size.ok) { writes.logs.sc2.push({ ...e, act: 'blocked', why: size.why }); continue; }
        const F = fibElliott(w, J, en), pl = planOf(V.sc2.exit, F);
        const p = { id: e.id, symbol: sym, market: m.name, direction: J.side, volume: size.volume, vol0: size.volume, entry: round(en, dg), sl: round(J.stop, dg), tp: null,
          target: EXIT_NAMES.fibA, risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(nb[0]), tf: 'M15', spread: 0,
          x: { mk, yahoo: m.yahoo, tf: 15, candle: isoOf(close), exit: 'fibA', runner: pl.runner, be: pl.be, sl0: round(J.stop, dg), atr: Number(J.atr.toPrecision(8)),
            takes: pl.takes.map(([lv, share]) => ({ px: round(lv, dg), share: round(share, 4) })), deadline: nb[0] + 48 * M15, fib: F.map((v) => round(v, dg)) },
          ta: J.info, why: `1-hour and 4-hour ${side > 0 ? 'up' : 'down'}trends, ${J.why}` };
        open('sc2', p, { ...e, why: p.why });
      }
    }

    // 5. Tradepedia V2-V4: the desk's new Activated cards
    const tpBots = BOTS.filter((b) => V[b].kind === 'tp');
    const { cards, skip } = await experiment.newCards(Date.parse(meta.started_at), nowMs, { done: X.done, lookbackMs: LOOKBACK_MS });
    let pick = null;
    if (cards.length) {
      try { pick = await topPick(nowMs); } catch (e) { pick = null; }
      try { await registry.ready(cards.map((it) => it.broker_symbol).filter(Boolean)); } catch (e) { /* sized without */ }
    }
    for (const it of cards.sort((a, b) => a._act - b._act)) {
      const raw = it.tp_raw, sym = it.broker_symbol, en = Number(raw.en), sl = Number(raw.s2), t1 = Number(raw.t1);
      const rr = Math.abs(t1 - en) / Math.abs(en - sl), score = Number(raw.score) || 0, tf = String(raw.timeframe || ''), strat = raw.fullStrategy || '';
      for (const b of tpBots) {
        const e = { id: it.id, at: isoOf(it._act), sym: sym || raw.symbol, side: it.signal.direction, tf, score, strategy: strat };
        let why = null;
        if (b === 'tp2' && !(P2.includes(raw.symbol) || P2.includes(sym))) continue;            // not its market: not logged
        if (b === 'tp2' && !(score >= 7 && score <= 10)) why = `strength ${score} (it takes 7-10)`;
        if (b === 'tp3') {
          if (!pick || !pick.list.some((x) => x.symbol === raw.symbol && x.strategy === strat && x.tf === tf)) continue;   // not in today's top 5: not logged
        }
        if (b === 'tp4' && !TF_M5_H1.includes(tf)) continue;
        if (!why && !(rr >= 2)) why = `target 1 is ${rr.toFixed(1)}x the stop (the rulebook needs 2x)`;
        if (!why && !sym) why = 'the desk has no XM market for it';
        if (why) { pass(b, e, why); continue; }
        const size = experiment.sizeCore(accts[b], marks, { sym, label: it.signal.symbol, direction: it.signal.direction, en, sl, tp: t1, rules: rulesFor(V[b].risk) }, now);
        if (!size.ok) { writes.logs[b].push({ ...e, act: 'blocked', why: size.why }); continue; }
        const dg = (INSTRUMENTS[sym] || {}).digits ?? 5;
        const p = { id: `${b}-${it.id}`, symbol: sym, direction: it.signal.direction, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl, tp: t1, target: 't1',
          risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: isoOf(it._act), uid: raw.uid, tf, score, strategy: strat };
        open(b, p, { ...e, why: `strength ${score}, ${strat || 'Tradepedia'} ${tf}, target 1 = ${rr.toFixed(1)}x the stop` });
      }
    }

    // 6. save
    let closed = 0;
    for (const c of writes.closes) {
      if (c.gone) { await db().hdel(X.pos(c.b), c.id); continue; }
      if (!c.part && !(await db().hdel(X.pos(c.b), c.id)) && !writes.opens.some((o) => o.p.id === c.id)) continue;
      await db().incrbyfloat(X.bal(c.b), c.profit);
      await db().lpush(X.closed(c.b), c.rec);
      closed++;
    }
    const closedIds = new Set(writes.closes.filter((c) => !c.part).map((c) => c.id));
    for (const b of BOTS) {
      const keep = [...writes.opens.filter((o) => o.b === b).map((o) => o.p), ...writes.moves.filter((o) => o.b === b).map((o) => o.p)]
        .filter((p) => !closedIds.has(p.id) && accts[b].positions.includes(p));
      if (keep.length) await db().hset(X.pos(b), Object.fromEntries(keep.map((p) => [p.id, p])));
      if (writes.closes.some((c) => c.b === b)) await db().ltrim(X.closed(b), 0, KEEP_CLOSED - 1);
      if (writes.logs[b].length) { await db().lpush(X.log(b), ...writes.logs[b]); await db().ltrim(X.log(b), 0, KEEP_LOG - 1); }
    }
    const judged = [...cards.map((c) => c.id), ...skip];
    if (judged.length) await db().zadd(X.done, ...judged.map((id) => ({ score: nowMs, member: id })));
    await db().zremrangebyscore(X.done, 0, nowMs - 3 * DAY);
    if (Object.keys(seenW).length) await db().hset(X.seen, seenW);
    const summary = { at: isoOf(nowMs), opened: writes.opens.length, closed, signals: cards.length, sc_checked: scChecked, prices: Object.values(px).filter(Boolean).length };
    await db().set(X.snap, { ...summary, marks });
    return summary;
  } finally {
    await db().del(X.lock);
  }
}

// ---- for the page ----
async function state({ closedN = 200, logN = 80 } = {}) {
  const [meta, snap, pick, settings, ...rest] = await Promise.all([db().get(X.meta), db().get(X.snap), db().get(X.pick), db().get(X.settings),
    ...BOTS.flatMap((b) => [db().get(X.bal(b)), db().hgetall(X.pos(b)), db().lrange(X.closed(b), 0, closedN - 1), db().lrange(X.log(b), 0, logN - 1)])]);
  const marks = (snap && snap.marks) || {};
  const pos = BOTS.map((b, i) => { const h = rest[4 * i + 1]; return h ? Object.values(h).map(parse) : []; });
  await registry.ready(pos.flat().map((p) => p.symbol));
  const bots = {};
  BOTS.forEach((b, i) => {
    const balance = rest[4 * i] == null ? V[b].start : Number(rest[4 * i]);
    let floating = 0;
    const openList = pos[i].map((p) => {
      const mk = marks[p.id];
      let f = null;
      if (mk != null) { try { f = round(pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? mk : mk + (p.spread || 0)), 2); } catch (e) { f = null; } }
      if (f != null) floating += f;
      return { ...p, mark: mk ?? null, floating: f };
    }).sort((a, b) => Date.parse(b.opened_at) - Date.parse(a.opened_at));
    const { kind, name, short, brief, start, risk, about, exit, tf } = V[b];
    bots[b] = { kind, name, short, brief, start, risk: b === 'c5v3' ? cleanSettings(settings).risk : risk, about, exit: b === 'c5v3' ? cleanSettings(settings).exit : exit, tf,
      balance, equity: round(balance + floating, 2), floating: round(floating, 2), open: openList,
      closed: (rest[4 * i + 2] || []).map(parse), log: (rest[4 * i + 3] || []).map(parse), test: TESTS[b] || null,
      started_at: meta && meta.bots_started ? meta.bots_started[b] || null : null };
  });
  return { meta, snap: snap ? { ...snap, marks: undefined } : null, bots, order: BOTS, exits: EXIT_NAMES, markets5: C5.map((k) => ({ key: k, name: own.MARKETS[k].name })),
    settings: cleanSettings(settings), settings_at: settings && settings.at, pick, profile: P2, main_brief: MAIN_BRIEF };
}

module.exports = { V, BOTS, MAIN_BRIEF, X, TESTS, EXIT_NAMES, rulesFor, cleanSettings, setSettings, fibElliott, fibSwing, planOf, walkX, chartOf, barsOf, lotSplit, memoChart, topPick, run, state };
