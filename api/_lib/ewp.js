// Chart reader EWP Udemy: Sir Mudassir's EW Masterclass ONLY (user 17 Dec 2026: "for ewp only sir mudassir, no influence from
// other bots", "study full course", "do channeling", "remove kg influence"). Was (16 Dec): Chart reader 5 / A+ judge + Dollar check
// + KG levels + course rules. Now the rules are api/_lib/ewpcore.js alone (notes: trading-automation/docs/ew-masterclass-full-notes.md).
// Its own paper account (xv:ewp:*), its own trades only (no extras, no phone questions).
//   setups  wave 3 only (waves 1 and 2 in place, the three hard rules), on the 1-hour and 4-hour charts of the 41 markets.
//           2-year lab (ml-lab scripts/ewp_mudassir_lab.js, variant 'loose'): wave-5 trades and the daily chart lost on the months
//           the rules were picked on (and on the unseen months), so they are off (KINDS / TFS); RSI-must-confirm and higher-chart-
//           must-agree cut the result to a loss on the unseen months, so the count, channels and exits stand on their own.
//   entry   on the break of wave 1's end AND of the base channel (start of 1 -> end of 2, parallel through the end of 1), within
//           12 candles of its chart; cancelled if the price reaches the stop first (the count was wrong).
//   stop    beyond the end of wave 2; once wave 3 is over -> to wave 1's end; then under each finished wave-4 low.
//   risk    1% of equity a trade (2% until 23 Dec); no opening in the rollover hours (21:00-23:00 UTC) or within an hour of high-impact news for
//           the market's currency; XM's spread at most 10% of the stop distance. One trade (or order) per market. 200 candles max.
// The same step() runs live (versions.run, every check) and in the replay from 14 Dec 09:00 UTC (seed()).
const own = require('./ownsignals');
const core = require('./ewpcore');
const experiment = require('./experiment');
const registry = require('./registry');
const { INSTRUMENTS, pnl, round } = require('./instruments');

const M15 = 900000, HOUR = 3600000, DAY = 86400000;
const START_AT = '2026-12-14T09:00:00.000Z';   // Mon 14 Dec 2pm PKT, the Signals tab's start
const START = 2000, RISK = 1;   // 18 Dec (user): every bot $2,000; 23 Dec: 1% (client: 1% standard, 2% at most; was 2%)
const TFS = { H1: 60, H4: 240 };
const HI = { 60: 240, 240: 1440 };
const KINDS = ['w3'];
const OPT = { ...core.DEF, rsi: false, hi: false };
const SETTLE = 15 * 60000, FRESH = 45 * 60000, WAIT_CANDLES = OPT.wait, HOLD = OPT.hold;
const BRIEF = "Sir Mudassir's EW Masterclass only: wave-3 trades on the 1-hour and 4-hour charts of 41 markets, entered on the break of wave 1 and the base channel, stop beyond wave 2, then to wave 1's end and under each finished wave 4";

const iso = (ms) => new Date(ms).toISOString();
const dgOf = (sym) => (INSTRUMENTS[sym] || {}).digits ?? 5;
const spreadOf = (m, price) => (m.spread != null ? m.spread : (m.bp || 0) / 1e4 * price);

// chart candles of tfMin from base bars ([t,o,h,l,c], step stepMs); a candle counts once the base bar that ends it exists
function chart(base, stepMs, tfMin, off) {
  const cs = own.resample(base, tfMin, off), tfms = tfMin * 60000, ends = new Set(base.map((b) => b[0] + stepMs));
  return { cs, tfms, ok: (i) => ends.has(cs[i][0] + tfms) };
}
function latest(ch, nowMs) {
  let j = ch.cs.length - 1;
  while (j >= 0 && ch.cs[j][0] + ch.tfms > nowMs) j--;
  if (j < 0 || !ch.ok(j)) return null;
  return { t: ch.cs[j][0] + ch.tfms, j, window: j >= own.WIN - 1 ? ch.cs.slice(j - own.WIN + 1, j + 1) : null };
}
const offFor = (d, tf) => (tf === 1440 ? 22 * HOUR + d.off : tf >= 60 ? d.off : 0);
const baseFor = (d, tf) => (tf < 60 ? [d.q15, M15] : [d.hourly, HOUR]);

// prices: 15-minute bars (1 month) and hourly bars (1 year) of the 41, closed by nowMs
async function load(fc, nowMs, keys = Object.keys(own.ALL)) {
  const out = {};
  let next = 0;
  const one = async (mk) => {
    const m = own.ALL[mk];
    try {
      const [a, b] = await Promise.all([fc(m.yahoo, '15m', '1mo'), fc(m.yahoo, '60m', '1y')]);
      const cut = (r, len) => r.candles.filter((q) => q.t + len <= nowMs && q.h >= q.l).map((q) => [q.t, q.o, q.h, q.l, q.c]);
      const q15 = cut(a, M15), hourly = cut(b, HOUR);
      out[mk] = { q15, hourly, off: own.offsetOf(hourly), price: q15.length ? q15[q15.length - 1][4] : hourly.length ? hourly[hourly.length - 1][4] : null };
    } catch (e) { out[mk] = null; }
  };
  await Promise.all(Array.from({ length: 8 }, async () => { while (next < keys.length) await one(keys[next++]); }));
  return out;
}
// the same data as it stood at T (the replay)
function at(px, T) {
  const out = {};
  for (const [mk, d] of Object.entries(px)) {
    if (!d) { out[mk] = null; continue; }
    const q15 = d.q15.filter((q) => q[0] + M15 <= T), hourly = d.hourly.filter((q) => q[0] + HOUR <= T);
    out[mk] = { q15, hourly, off: d.off, price: q15.length ? q15[q15.length - 1][4] : hourly.length ? hourly[hourly.length - 1][4] : null };
  }
  return out;
}

// bars to follow a trade: hourly before the 15-minute bars start, then 15-minute ([t, o, h, l, c, len])
function barsFrom(d, from) {
  const f0 = d.q15.length ? d.q15[0][0] : Infinity;
  return [...d.hourly.filter((b) => b[0] >= from && b[0] + HOUR <= f0).map((b) => [...b, HOUR]), ...d.q15.filter((b) => b[0] >= from).map((b) => [...b, M15])];
}

// ---- an open trade, replayed from its open: the stop first, then on every close of its chart the course's exits (ewpcore.onClose:
// stop to wave 1's end once wave 3 is over, under each finished wave-4 low; for a wave-5 trade the throw-over / 2-4 line) ----
function walk(p, d, nowMs) {
  const x = p.x, side = p.direction === 'BUY' ? 1 : -1;
  const [base, step] = baseFor(d, x.tf), ch = chart(base, step, x.tf, offFor(d, x.tf));
  const ends = new Map(ch.cs.map((c, i) => [c[0] + ch.tfms, i]));
  const tr = { side: p.direction, kind: x.kind || 'w3', entry: p.entry, stop: x.sl0, at: Date.parse(p.opened_at), w1: x.w1, tgt: x.tgt, cap: x.cap, l24: x.l24, atr: x.atr, over: false };
  let last = null;
  for (const [t, , h, l, c, len] of barsFrom(d, Date.parse(p.opened_at))) {
    if (t + len > x.deadline) break;
    if (x.hs) tr.stop = require('./hispread').floor(x.hs, t, tr.stop, side);   // 17 Dec: high-spread protection
    if (side > 0 ? l <= tr.stop : h >= tr.stop) {
      const why = tr.stop === x.sl0 ? 'stop-loss' : 'wave-stop';
      return { events: [], exit: { price: tr.stop, reason: why, at: Math.min(t + len, nowMs) }, sl: tr.stop };
    }
    last = c;
    const i = ends.get(t + len);
    if (i != null && ch.ok(i)) {
      const r = core.onClose(tr, ch.cs.slice(Math.max(0, i - own.WIN + 1), i + 1), ch.tfms, OPT);
      tr.stop = Number(r.stop.toPrecision(8));
      if (r.exit) return { events: [], exit: { price: r.exit.price, reason: r.exit.reason, at: Math.min(t + len, nowMs) }, sl: tr.stop };
    }
  }
  if (x.deadline <= nowMs) return { events: [], exit: { price: last != null ? last : p.entry, reason: 'time-limit', at: x.deadline }, sl: tr.stop };
  return { events: [], exit: null, sl: tr.stop };
}

function book(p, volume, level, reason, atMs, acct) {
  const price = p.direction === 'SELL' && p.spread ? round(level + p.spread, dgOf(p.symbol)) : round(level, dgOf(p.symbol));
  let profit = 0;
  try { profit = round(pnl(p.symbol, p.direction, volume, p.entry, price), 2); } catch (e) { return null; }
  acct.balance = round(acct.balance + profit, 2);
  const riskPart = p.risk0 > 0 ? p.risk0 * volume / p.vol0 : null;
  return { profit, rec: { ...p, volume, exit: price, pnl: profit, reason, r: riskPart ? round(profit / riskPart, 2) : null, closed_at: iso(atMs), balance_after: acct.balance, part: volume < p.vol0 - 1e-9 } };
}
function half(sym, v0, have) {
  const inst = INSTRUMENTS[sym] || {}, stepV = inst.step || 0.01, min = inst.min || stepV;
  const v = Number((Math.floor((v0 * 0.5 + 1e-9) / stepV) * stepV).toFixed(6));
  return v < min || have - v < min - 1e-9 ? 0 : v;
}

// ---- one check. acct { balance, positions }, S { pend: {id: order}, seen: {mk:tf: t} } are changed in place.
// ctx: { px (load/at), nowMs, spreadFor(sym, fallback), events (high-impact news) }.
// Returns { closes: [{ id, part, profit, rec } | { id, gone }], opens: [p], moves: [p], logs: [e], marks: {id: price} } ----
async function step(acct, S, ctx) {
  const { px, nowMs } = ctx, out = { closes: [], opens: [], moves: [], logs: [], marks: {} };
  const sprd = (sym, m, price) => { const f = round(spreadOf(m, price), dgOf(sym)); return ctx.spreadFor ? ctx.spreadFor(sym, f) : f; };
  const log = (e) => out.logs.push(e);

  // 1. open trades
  for (const p of [...acct.positions]) {
    const d = px[p.x.mk];
    if (!d) continue;
    if (d.price != null) out.marks[p.id] = d.price;
    const w = walk(p, d, nowMs);
    let gone = false;
    for (const e of w.events) {
      if (p.x.tookAt != null) break;
      p.x.tookAt = e.at;
      if (p.x.takes && p.x.takes[0]) p.x.takes[0].done = true;
      const v = half(p.symbol, p.vol0, p.volume);
      if (!v) { const r = book(p, p.volume, e.price, 'reached its Elliott target', e.at, acct); if (r) out.closes.push({ id: p.id, ...r }); gone = true; break; }
      const r = book(p, v, e.price, 'half taken at the Elliott target', e.at, acct);
      if (r) { p.volume = Number((p.volume - v).toFixed(6)); out.closes.push({ id: `${p.id}~t1`, part: true, ...r }); }
      out.moves.push(p);
    }
    if (gone) { acct.positions.splice(acct.positions.indexOf(p), 1); delete out.marks[p.id]; continue; }
    if (w.exit) {
      acct.positions.splice(acct.positions.indexOf(p), 1); delete out.marks[p.id];
      const r = book(p, p.volume, w.exit.price, w.exit.reason, w.exit.at, acct);
      if (r) out.closes.push({ id: p.id, ...r });
      continue;
    }
    if (w.sl !== p.sl) { p.sl = w.sl; out.moves.push(p); }
  }

  // 2. waiting orders: filled on the break of the trigger, cancelled when the stop is reached first or after 6 candles
  for (const o of Object.values(S.pend)) {
    const d = px[o.mk], m = own.ALL[o.mk], side = o.side === 'BUY' ? 1 : -1;
    if (!d || !m) continue;
    let fill = null, endWhy = null;
    for (const [t, op, h, l, , len] of barsFrom(d, o.from)) {
      if (t + len > o.until) { endWhy = `no break of wave 1 / the base channel within ${WAIT_CANDLES} candles`; break; }
      if (side > 0 ? l <= o.stop : h >= o.stop) { endWhy = 'the price reached the stop before the break: the count was wrong'; break; }
      const hb = new Date(t).getUTCHours(); if (hb >= 21 && hb < 23) continue;   // no opening in the rollover hours
      const tg = core.triggerAt(o, t, OPT);
      if (side > 0 ? h >= tg : l <= tg) { fill = { price: side > 0 ? Math.max(op, tg) : Math.min(op, tg), at: Math.min(t + len, nowMs), t }; break; }
    }
    if (!fill && !endWhy && o.until <= nowMs) endWhy = `no break of wave 1 / the base channel within ${WAIT_CANDLES} candles`;
    if (endWhy) { delete S.pend[o.id]; log({ ...o.e, act: 'passed', why: `order cancelled: ${endWhy}` }); continue; }
    if (!fill) continue;
    delete S.pend[o.id];
    const sym = o.sym, dg = dgOf(sym), spread = sprd(sym, m, fill.price);
    const sd = side * (fill.price - o.stop);
    if (!(sd >= 0.3 * o.atr)) { log({ ...o.e, act: 'passed', why: 'the break came too close to the stop' }); continue; }
    { const hw = require('./hispread').entryWhy(spread, o.atr); if (hw) { log({ ...o.e, act: 'passed', why: hw }); continue; } }   // 17 Dec: high-spread market
    if (spread > 0 && spread / sd > own.MAX_SPREAD_OF_STOP + 1e-9) { log({ ...o.e, act: 'passed', why: `XM's spread would be ${Math.round((spread / sd) * 100)}% of the stop distance (the limit is 10%)` }); continue; }
    const size = experiment.sizeCore(acct, out.marks, { sym, label: m.name, direction: o.side, en: fill.price, sl: o.stop, tp: null, spread, sellSpreadInRisk: false,
      rules: ctx.rules }, new Date(fill.at));
    if (!size.ok) { log({ ...o.e, act: 'blocked', why: size.why }); continue; }
    const p = { id: o.id, symbol: sym, market: m.name, direction: o.side, volume: size.volume, vol0: size.volume, entry: round(size.fill, dg), sl: round(o.stop, dg), tp: null,
      target: o.kind === 'w5' ? "wave 5: the 2-4 channel (throw-over), stop under wave 4" : "wave 3: stop to wave 1's end once wave 3 is over, then under each finished wave 4",
      risk_amount: round(size.riskAmount, 2), risk0: round(size.riskAmount, 2), opened_at: iso(fill.at), tf: o.tfName, spread,
      x: { mk: o.mk, yahoo: m.yahoo, tf: o.tf, kind: o.kind, sl0: round(o.stop, dg), atr: Number(o.atr.toPrecision(8)), w1: o.w1 ?? null, tgt: o.tgt || null, cap: o.cap ?? null, l24: o.l24 || null,
        deadline: fill.at + HOLD * o.tf * 60000, candle: o.e.at, waves: o.P, course: 'mudassir' },
      ta: o.info, why: o.why };
    acct.positions.push(p); out.marks[p.id] = d.price ?? p.entry; out.opens.push(p);
    log({ ...o.e, act: 'took', why: `broke wave 1 / the base channel at ${p.entry} (${o.why})`, risk_usd: p.risk_amount, stop: p.sl, entry: p.entry });
  }

  // 3. new setups: the newest closed candle of each market and chart, judged once
  const busy = new Set([...acct.positions.map((p) => p.x.mk), ...Object.values(S.pend).map((o) => o.mk)]);
  for (const [mk, d] of Object.entries(px)) {
    const m = own.ALL[mk];
    if (!d || !m || !d.hourly.length) continue;
    for (const [tfName, tf] of Object.entries(TFS)) {
      const [base, stepMs] = baseFor(d, tf);
      if (!base.length) continue;
      const c = latest(chart(base, stepMs, tf, offFor(d, tf)), nowMs);
      const sk = `${mk}:${tfName}`;
      if (!c || Number(S.seen[sk] || 0) >= c.t || nowMs - c.t < SETTLE) continue;
      S.seen[sk] = c.t;
      if (nowMs - c.t > FRESH || !c.window) continue;
      let hc = null;
      if (OPT.hi) { const H = chart(d.hourly, HOUR, HI[tf], offFor(d, HI[tf])); let k = H.cs.length - 1; while (k >= 0 && H.cs[k][0] + H.tfms > c.t) k--; hc = k >= 0 ? H.cs.slice(Math.max(0, k - own.WIN + 1), k + 1) : null; }
      const jd = core.setup(c.window, tf * 60000, hc, OPT);
      if (!jd.take || !KINDS.includes(jd.kind)) continue;   // only setups are logged (41 markets x 2 charts would flood the log)
      const id = `ewp-${mk}-${tfName}-${c.t}`, e = { id, at: iso(c.t), sym: m.symbol, market: m.name, side: jd.side, tf: tfName };
      const pass = (why) => log({ ...e, act: 'passed', why });
      if (busy.has(mk)) { pass(`a trade or order on ${m.name} is already open`); continue; }
      const news = (ctx.events || []).filter((ev) => newsCur(mk).includes(ev.cur) && Math.abs(ev.t - c.t) <= HOUR);
      if (news.length) { pass(`big news within an hour (${news[0].cur} ${news[0].title}): the course says wait it out`); continue; }
      let sym = m.symbol;
      try { const r = await registry.ensure(m.symbol, { ref: d.price }); if (r && r.symbol) sym = r.symbol; } catch (err) { /* sizing says so */ }
      const o = { id, mk, tf, tfName, sym, side: jd.side, kind: jd.kind, trig: jd.trig, stop: jd.stop, w1: jd.w1, tgt: jd.tgt, cap: jd.cap, l24: jd.l24, P: jd.P, atr: jd.atr,
        from: c.t, until: c.t + WAIT_CANDLES * tf * 60000, info: `Elliott ${jd.kind === 'w3' ? 'wave 3' : 'wave 5'} (${tfName})`, why: jd.why, e };
      S.pend[id] = o; busy.add(mk);
      log({ ...e, act: 'waiting', why: `${jd.why}; waits for the break (now ${round(core.triggerAt(o, nowMs, OPT), dgOf(sym))})`, stop: jd.stop });
    }
  }
  return out;
}
const CUR = { DAX: ['EUR'], NI225: ['JPY', 'USD'] };
function newsCur(mk) { const m = own.ALL[mk]; return m && m.group === 'fx' ? [m.symbol.slice(0, 3), m.symbol.slice(3, 6)] : CUR[mk] || ['USD']; }

// ---- the replay: every 15 minutes from `from` to `to` on the candles as they stood then. Returns the account as the live bot
// would have it: { balance, positions, closed (newest first), log (newest first), S } ----
async function replay({ fc, from = Date.parse(START_AT), to = Date.now(), events = [], rules, spreadFor } = {}) {
  const all = await load(fc, to);
  const syms = Object.values(own.ALL).map((m) => m.symbol);
  for (const s of syms) { try { await registry.ensure(s, { ref: (all[Object.keys(own.ALL).find((k) => own.ALL[k].symbol === s)] || {}).price }); } catch (e) { /* skipped */ } }
  const acct = { balance: START, positions: [] }, S = { pend: {}, seen: {} }, closed = [], logs = [];
  // first look at 14 Dec 09:00: candles that closed before then count as seen (a bot started then would not trade them)
  let marks = {};
  for (let T = from; T <= to; T += M15) {
    const r = await step(acct, S, { px: at(all, T), nowMs: T, events, rules, spreadFor });
    if (T === from) { r.logs.length = 0; for (const k of Object.keys(S.pend)) delete S.pend[k]; }
    for (const c of r.closes) if (!c.gone) closed.unshift(c.rec);
    for (const e of r.logs) logs.unshift(e);
    marks = { ...marks, ...r.marks };
  }
  const last = at(all, to);
  const live = {};
  for (const p of acct.positions) { const d = last[p.x.mk]; if (d && d.price != null) live[p.id] = d.price; }
  return { balance: acct.balance, positions: acct.positions, closed, log: logs, S, marks: live };
}

module.exports = { START_AT, START, RISK, TFS, BRIEF, load, at, step, walk, replay, chart, latest };
