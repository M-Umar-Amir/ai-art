// DOLLAR V1 vs DOLLAR V4, TWO YEARS, 2-MINUTE CHECKS (user 14 Dec 2026: "dollar v1 versus dollar v4, same rules as website,
// last 2 years, xm prices and 2 minute check"). XM keeps no price history, so prices are Dukascopy's 1-minute BID candles
// (another broker's full public history) with XM's measured spread added as the live code does (a buy fills one spread
// higher, a sell closes one spread higher). The dollar index is Yahoo's hourly DX-Y.NYB, as live.
// Live code from the clone: dollar.js (link, lean), experiment.sizeCore (sizing + risk limits), quota.js (20 a day),
// ownsignals.walk (V1's exit), versions.walkX + rulesFor + capUsd (V4's exit and $20 cap).
//   - every 2 minutes; an hourly candle is judged 2 minutes after it closes (live since 40922fc), entry at the price then
//   - V1: rule = link r30, r7 >= 0.2 same sign, dollar moved >= 0.1% in 24 h, no rule trade open on that market -> 1% risk
//   - V4: same rule but the dollar move >= 0.05% (versions USD_RULE, 14 Dec); stop may lose at most $20 (lot rounded down,
//     at least 80% of it)
//   - both: stop 1.5 ATR, break-even at +1R, trailing 1.5 ATR at hourly closes from +1R, 48 hours at most; daily target of
//     20 (Mon-Fri) with extras at 0.25% from the run's near misses; V4's extras skip a spread over 25% of the stop (live)
// Not replayed: V4's phone Yes/No close calls (need a person); Tradepedia signals.
// Exits are worked out once at open from the bars that follow (the path decides them; a 2-minute check closes at the same
// level). Open stops and prices are refreshed whenever a trade is sized, so open risk is as live.
// Usage: node dollar_2y.js <ml-lab dir> <clone> <fromISO> <toISO>   data: data/duka/<MK>_1m.f64 (else data/week1211 Yahoo 5m),
//        data/dxy_60m.json (Yahoo chart JSON). Out: out/<OUT or dollar_2y>.json + printed summary.
const fs = require('fs'), path = require('path');
const [base, clone, fromS, toS] = process.argv.slice(2);
const lib = (f) => require(path.join(clone, 'api/_lib', f));
const { INSTRUMENTS, register, pnl, round } = lib('instruments.js');
const exp = lib('experiment.js'), own = lib('ownsignals.js'), dollar = lib('dollar.js'), quota = lib('quota.js'), chartread = lib('chartread.js');
const ver = lib('versions.js'), deskRules = lib('rules.js'), { RULES } = lib('risk.js');
if (!INSTRUMENTS.US100Cash) register('US100Cash', { cls: 'index', digits: 2, tick: 0.01, contract: 1, min: 0.01, max: 100, step: 0.01, leverage: 50, quote: 'USD', spread: 5.45 });

const M1 = 60000, M5 = 300000, H = 3600000, DAY = 24 * H, LAG = 2 * M1;
const W0 = Date.parse(fromS + 'T00:00:00Z'), W1 = Date.parse(toS + 'T00:00:00Z');
const MK = ['GOLD', 'SILVER', 'NASDAQ', 'OIL', 'BTC'], KEY = { GOLD: 'gold', SILVER: 'silver', NASDAQ: 'nasdaq', OIL: 'oil', BTC: 'btc' };
const lo = (arr, t) => { let a = 0, b = arr.length; while (a < b) { const m = (a + b) >> 1; if (arr[m][0] < t) a = m + 1; else b = m; } return a; };

// ---- prices ----
function agg(rows, len) {   // rows [t,o,h,l,c] oldest first -> bars of `len` ms
  const out = [];
  for (const r of rows) {
    const t = Math.floor(r[0] / len) * len, b = out[out.length - 1];
    if (b && b[0] === t) { b[2] = Math.max(b[2], r[2]); b[3] = Math.min(b[3], r[3]); b[4] = r[4]; } else out.push([t, r[1], r[2], r[3], r[4]]);
  }
  return out;
}
const D = {};
let SRC = 'duka';
for (const m of MK) {
  const f = path.join(base, 'data', 'duka', `${m}_1m.f64`);
  let fine, fineLen;
  if (process.env.PRICES === 'yh1') {   // Yahoo hourly (local fallback, user 14 Dec: "show me previous 42 weeks here locally"): stops checked on hourly bars
    SRC = 'yahoo-1h';
    const j = JSON.parse(fs.readFileSync(path.join(base, 'data', 'yh1', `${m}.json`), 'utf8')).chart.result[0], q = j.indicators.quote[0];
    fine = j.timestamp.map((t, i) => [Math.floor(t * 1000 / H) * H, q.open[i], q.high[i], q.low[i], q.close[i]]).filter((b) => b.slice(1).every((v) => Number.isFinite(v) && v > 0) && b[2] >= b[3]);
    fineLen = H;
  } else if (fs.existsSync(f)) {
    const buf = fs.readFileSync(f), a = new Float64Array(buf.buffer, buf.byteOffset, buf.length / 8);
    fine = [];
    for (let i = 0; i + 5 < a.length; i += 6) if (a[i + 2] >= a[i + 3] && a[i + 4] > 0) fine.push([a[i], a[i + 1], a[i + 2], a[i + 3], a[i + 4]]);
    fineLen = M1;
  } else {
    SRC = 'yahoo-5m';
    fine = JSON.parse(fs.readFileSync(path.join(base, 'data', 'week1211', `${m}_5m.json`), 'utf8')).k.map((b) => b.slice(0, 5)).filter((b) => b.slice(1).every(Number.isFinite) && b[2] >= b[3]);
    fineLen = M5;
  }
  fine = fine.filter((b, i) => i === 0 || b[0] > fine[i - 1][0]);
  const f5 = fineLen >= M5 ? fine : agg(fine, M5), h = fineLen === H ? fine : agg(fine, H);
  D[m] = { fine, fineLen, f5, h, hEnds: new Set(h.map((b) => b[0] + H)) };
  console.log(m, fine.length, 'bars', new Date(fine[0][0]).toISOString().slice(0, 10), '->', new Date(fine[fine.length - 1][0]).toISOString().slice(0, 10));
}
{
  const j = JSON.parse(fs.readFileSync(path.join(base, 'data', 'dxy_60m.json'), 'utf8')).chart.result[0];
  const q = j.indicators.quote[0], hr = [];
  j.timestamp.forEach((t, i) => { if (q.close[i] > 0) hr.push([Math.floor(t * 1000 / H) * H, q.close[i]]); });
  const by = new Map(hr); D.DXY = [...by.entries()].sort((a, b) => a[0] - b[0]);
}
// the price at T: the last fine bar complete by T (within 3 hours)
const priceAt = (m, T) => { const d = D[m], i = lo(d.fine, T - d.fineLen + 1) - 1; return i >= 0 && T - d.fine[i][0] < 3 * H ? d.fine[i][4] : null; };
function seriesAt(m, T) {   // hourly closes known at T, plus the running hour at the latest price
  const h = D[m].h, j = lo(h, T - H + 1), out = h.slice(Math.max(0, lo(h, T - 40 * DAY)), j).map((b) => [b[0], b[4]]);
  const p = priceAt(m, T), cur = Math.floor(T / H) * H;
  if (p != null && (!out.length || out[out.length - 1][0] < cur)) out.push([cur, p]);
  return out;
}
const usdAt = (T) => { const s = D.DXY, j = lo(s, T - H + 1); return s.slice(Math.max(0, lo(s, T - 40 * DAY)), j); };   // Yahoo hourly bars that closed by T
function linkAt(mk, T, candT) {
  const usd = usdAt(T), s = seriesAt(mk, T);
  const c30 = dollar.corr(dollar.pairedReturns(s, usd, T - 30 * DAY, T)), c7 = dollar.corr(dollar.pairedReturns(s, usd, T - 7 * DAY, T));
  const r3 = (v) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(3)));
  return { link: { r30: r3(c30.r), r7: r3(c7.r), beta: r3(c30.beta) }, usd24: dollar.changePct(usd, candT, DAY) };
}
const bars5 = (mk, from, to) => { const f = D[mk].f5, len = Math.max(M5, D[mk].fineLen); return f.slice(lo(f, from), lo(f, to)).map((b) => [b[0], b[2], b[3], b[4], len]); };

// ---- the two bots ----
const RULES_V1 = { ...deskRules.riskRules(RULES, { riskPct: 1, maxOpenRisk: 20 }), maxDailyLossPct: null, signalMaxAgeMinutes: 24 * 60 };
const EXTRA_V1 = { ...RULES_V1, targetPct: quota.EXTRA_RISK.riskPct, minPct: quota.EXTRA_RISK.minPct, maxPct: quota.EXTRA_RISK.maxPct, nearest: true };
const EXTRA_V4 = { ...ver.rulesFor(quota.EXTRA_RISK.riskPct), minPct: quota.EXTRA_RISK.minPct, maxPct: quota.EXTRA_RISK.maxPct };
const V4 = ver.V.usd4;
const BOTS = {
  v1: { name: 'Dollar V1', over: undefined, rules: () => RULES_V1, extra: EXTRA_V1, spreadCap: false },
  v4: { name: 'Dollar V4', over: { minMovePct: 0.05 }, rules: (a) => ver.capUsd(ver.rulesFor(V4.risk, V4.maxRisk), V4.maxUsd, a.balance), extra: EXTRA_V4, spreadCap: true },
};
const START = 1000;
for (const b of Object.values(BOTS)) Object.assign(b, { acct: { balance: START, positions: [] }, closed: [], Q: null, log: { rule: 0, extra: 0, ruleBlocked: 0, extraBlocked: 0, passed: 0 }, blockedWhy: {} });

// the exit of a trade from T on (nowMs = to: run to the end); also used to read the stop at T
function walkOf(bk, p, to) {
  const openMs = Date.parse(p.opened_at);
  if (bk === 'v1') {
    const px = { hourly: D[p.mk].h.slice(lo(D[p.mk].h, openMs - H), lo(D[p.mk].h, Math.min(to, openMs + 8 * DAY) - H + 1)),
      five: D[p.mk].fineLen === H ? [] : D[p.mk].f5.slice(lo(D[p.mk].f5, openMs), lo(D[p.mk].f5, Math.min(to, openMs + 8 * DAY) - M5 + 1)), price: priceAt(p.mk, to) };
    const w = own.walk(p, px, to);
    return w && w.exit ? { exit: w.exit } : { sl: w ? w.sl : p.sl };
  }
  const w = ver.walkX(p, bars5(p.mk, openMs, Math.min(to, p.x.deadline) - Math.max(M5, D[p.mk].fineLen) + 1), null, to);
  if (w.exit) return { exit: { ...w.exit, price: p.direction === 'SELL' ? round(w.exit.price + (p.spread || 0), 5) : w.exit.price } };   // book(): a sell pays the spread
  return { sl: w.sl };
}
function refresh(bk, T) {   // open stops + marks at T, as the live run sees them before sizing
  const b = BOTS[bk], marks = {};
  for (const p of b.acct.positions) { const w = walkOf(bk, p, T); if (w.sl != null) p.sl = w.sl; marks[p.id] = priceAt(p.mk, T) ?? p.entry; }
  return marks;
}
function open(bk, mk, price, side, atr, candT, extra, score, T, marksBox) {
  const b = BOTS[bk], m = own.MARKETS[mk], s = side === 'BUY' ? 1 : -1, stop = price - s * 1.5 * atr, dg = (INSTRUMENTS[m.symbol] || {}).digits ?? 5;
  const tag = (why) => { const k = (extra ? 'extra: ' : 'rule: ') + why.replace(/[\d.]+/g, '#'); b.blockedWhy[k] = (b.blockedWhy[k] || 0) + 1; return null; };
  if (b.locked) return tag('day locked');
  if (extra && b.spreadCap && m.spread > 0.25 * Math.abs(price - stop)) return tag("XM's spread over 25% of the stop");
  if (!marksBox.m) marksBox.m = refresh(bk, T);
  const size = exp.sizeCore(b.acct, marksBox.m, { sym: m.symbol, label: m.name, direction: side, en: price, sl: stop, tp: null, spread: m.spread, sellSpreadInRisk: false, rules: extra ? b.extra : b.rules(b.acct) }, new Date(T));
  if (!size.ok) return tag(size.why);
  const p = { id: `${bk}-${mk}-${candT}${extra ? '-x' : ''}`, mk, symbol: m.symbol, market: m.name, direction: side, volume: size.volume, entry: round(size.fill, dg), sl: round(stop, dg), tp: null,
    risk_amount: round(size.riskAmount, 2), opened_at: new Date(T).toISOString(), tf: 'H1', spread: m.spread, extra, score };
  if (bk === 'v1') p.own = { mk, tf: 60, candle: new Date(candT).toISOString(), trail: { ...own.TRAIL, atr: Number(atr.toPrecision(8)), sl0: round(stop, dg), be: true } };
  else p.x = { mk, tf: 60, off: 0, candle: new Date(candT).toISOString(), exit: 'trailbe', runner: 'trail', be: '1R', sl0: round(stop, dg), atr: Number(atr.toPrecision(8)), takes: [], deadline: T + 48 * H };
  const w = walkOf(bk, p, Math.min(W1 + 3 * DAY, T + 8 * DAY));
  p.exitAt = w.exit ? w.exit : null;
  b.acct.positions.push(p); marksBox.m[p.id] = price;
  return p;
}
function settle(bk, T) {
  const b = BOTS[bk];
  for (const p of [...b.acct.positions].sort((x, y) => (x.exitAt ? x.exitAt.at : Infinity) - (y.exitAt ? y.exitAt.at : Infinity))) {
    if (!p.exitAt || p.exitAt.at > T) continue;
    const profit = round(pnl(p.symbol, p.direction, p.volume, p.entry, p.exitAt.price), 2);
    b.acct.balance = round(b.acct.balance + profit, 2);
    b.acct.positions.splice(b.acct.positions.indexOf(p), 1);
    const { own: _o, x: _x, exitAt, ...rest } = p;
    b.closed.push({ ...rest, exit: exitAt.price, reason: exitAt.reason, closed_at: new Date(exitAt.at).toISOString(), pnl: profit, balance_after: b.acct.balance });
  }
}

// ---- daily stop / daily target (user 14 Dec: "daily $20 earning and max daily loss of $4") ----
// DAYWIN / DAYLOSS dollars: once today's result (equity now - equity at 00:00 UTC, open trades at the latest price) reaches
// +DAYWIN or -DAYLOSS, every open trade is closed at the price then (a sell pays the spread) and no new trade opens until 00:00 UTC.
const DAYWIN = Number(process.env.DAYWIN || 0), DAYLOSS = Number(process.env.DAYLOSS || 0);
const closeAt = (p, T) => { const px = priceAt(p.mk, T) ?? p.entry; return p.direction === 'SELL' ? px + (p.spread || 0) : px; };
const equityAt = (b, T) => b.acct.balance + b.acct.positions.reduce((a, p) => a + pnl(p.symbol, p.direction, p.volume, p.entry, closeAt(p, T)), 0);
function dayCheck(bk, T) {
  const b = BOTS[bk], day = new Date(T).toISOString().slice(0, 10);
  if (b.day !== day) { if (b.day) b.days.push({ day: b.day, pnl: round(equityAt(b, T) - b.dayEq, 2), hit: b.hit || null }); b.day = day; b.dayEq = equityAt(b, T); b.locked = false; b.hit = null; }
  if (b.locked || !(DAYWIN || DAYLOSS)) return;
  const d = equityAt(b, T) - b.dayEq, hit = DAYWIN && d >= DAYWIN ? 'target' : DAYLOSS && d <= -DAYLOSS ? 'stop' : null;
  if (!hit) return;
  for (const p of [...b.acct.positions]) p.exitAt = { price: closeAt(p, T), reason: hit === 'target' ? 'day-target' : 'day-stop', at: T };
  settle(bk, T); b.locked = true; b.hit = hit;
}
for (const b of Object.values(BOTS)) Object.assign(b, { days: [], day: null, dayEq: START, locked: false, hit: null });

// ---- the run: every 2 minutes ----
const t0 = Date.now();
let lastLog = 0;
for (let T = Math.floor(W0 / (2 * M1)) * 2 * M1; T < W1; T += 2 * M1) {
  for (const bk of Object.keys(BOTS)) { settle(bk, T); dayCheck(bk, T); }
  if (T % H !== LAG) continue;                      // hourly candles are judged 2 minutes after they close
  const t = T - LAG;
  const cands = { v1: [], v4: [] }, mb = { v1: {}, v4: {} };
  for (const bk of Object.keys(BOTS)) BOTS[bk].Q = quota.fresh(BOTS[bk].Q, T);
  for (const mk of MK) {
    if (!D[mk].hEnds.has(t)) continue;
    const h = D[mk].h, j = lo(h, t) - 1;
    if (j < own.WIN - 1) continue;
    const win = h.slice(j - own.WIN + 1, j + 1), price = priceAt(mk, T);
    if (price == null) continue;
    const { link, usd24 } = linkAt(mk, T, t), atr = chartread.atr(win);
    for (const bk of Object.keys(BOTS)) {
      const b = BOTS[bk], L = dollar.lean(link, usd24, b.over);
      const lean = L.points ? (L.points > 0 ? 'BUY' : 'SELL') : null;
      const cand = () => { if (lean && atr > 0) cands[bk].push({ mk, price, side: lean, atr, t, score: Math.abs(L.points) }); };
      let why = L.side ? null : L.why;
      if (!why && !(atr > 0)) why = 'no range';
      if (!why && b.acct.positions.some((p) => p.mk === mk && !p.extra)) why = 'open';
      if (why) { b.log.passed++; cand(); continue; }
      const p = open(bk, mk, price, L.side, atr, t, false, null, T, mb[bk]);
      if (!p) { b.log.ruleBlocked++; cand(); continue; }
      b.log.rule++; b.Q.own++;
    }
  }
  for (const bk of Object.keys(BOTS)) {
    const b = BOTS[bk];
    let want = quota.need(b.Q.own + b.Q.extra, T);
    for (const c of quota.rank(cands[bk])) {
      if (want <= 0) break;
      if (bk === 'v4' && b.acct.positions.some((p) => p.id === `v4-${c.mk}-${c.t}-x`)) continue;
      const p = open(bk, c.mk, c.price, c.side, c.atr, c.t, true, c.score, T, mb[bk]);
      if (!p) { b.log.extraBlocked++; continue; }
      b.Q.extra++; want--; b.log.extra++;
    }
  }
  if (T - lastLog > 30 * DAY) { lastLog = T; console.log(new Date(T).toISOString().slice(0, 10), Object.values(BOTS).map((b) => `${b.name} $${b.acct.balance} (${b.closed.length})`).join(' | '), `${((Date.now() - t0) / 1000).toFixed(0)}s`); }
}

// ---- report ----
const res = { from: fromS, to: toS, src: SRC, start: START, bots: {} };
for (const [bk, b] of Object.entries(BOTS)) {
  const c = b.closed.sort((x, y) => Date.parse(x.closed_at) - Date.parse(y.closed_at));
  let eq = START, pk = START, dd = 0, ddPct = 0, low = START;
  for (const x of c) { eq += x.pnl; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); ddPct = Math.max(ddPct, (pk - eq) / pk * 100); low = Math.min(low, eq); }
  const grp = (f) => { const o = {}; for (const x of c) { const k = f(x); o[k] = o[k] || { n: 0, won: 0, pnl: 0 }; o[k].n++; if (x.pnl > 0) o[k].won++; o[k].pnl = round(o[k].pnl + x.pnl, 2); } return o; };
  const openNow = b.acct.positions.map((p) => { const px = priceAt(p.mk, W1 - 1) ?? p.entry; return round(pnl(p.symbol, p.direction, p.volume, p.entry, p.direction === 'BUY' ? px : px + p.spread), 2); });
  res.bots[bk] = { name: b.name, balance: b.acct.balance, trades: c.length, won: c.filter((x) => x.pnl > 0).length, maxDrop: round(dd, 2), maxDropPct: round(ddPct, 1), low: round(low, 2),
    open: openNow.length, openFloat: round(openNow.reduce((a, v) => a + v, 0), 2), log: b.log, blockedWhy: b.blockedWhy,
    own: grp((x) => (x.extra ? 'extra' : 'own')), byMonth: grp((x) => x.closed_at.slice(0, 7)), byYear: grp((x) => x.closed_at.slice(0, 4)),
    days: (() => { const d = b.days.filter((x) => x.pnl !== 0 || x.hit); return { n: d.length, target: d.filter((x) => x.hit === 'target').length, stop: d.filter((x) => x.hit === 'stop').length,
      up: d.filter((x) => x.pnl > 0).length, down: d.filter((x) => x.pnl < 0).length, worst: d.reduce((a, x) => Math.min(a, x.pnl), 0), best: d.reduce((a, x) => Math.max(a, x.pnl), 0), list: d }; })(),
    byMarket: grp((x) => `${x.market} ${x.direction}${x.extra ? ' (extra)' : ''}`), byReason: grp((x) => x.reason), closed: c };
}
fs.mkdirSync(path.join(base, 'out'), { recursive: true });
fs.writeFileSync(path.join(base, 'out', (process.env.OUT || 'dollar_2y') + '.json'), JSON.stringify(res));
for (const r of Object.values(res.bots)) {
  console.log(`\n== ${r.name}: $${START} -> $${r.balance} (${((r.balance / START - 1) * 100).toFixed(1)}%), ${r.trades} trades, won ${(r.won / Math.max(1, r.trades) * 100).toFixed(0)}%, biggest drop $${r.maxDrop} (${r.maxDropPct}%), lowest $${r.low}, open ${r.open} (${r.openFloat})`);
  console.log('  own/extra', JSON.stringify(r.own));
  console.log('  by year', JSON.stringify(r.byYear));
  console.log('  by month', Object.entries(r.byMonth).map(([k, v]) => `${k} ${v.pnl > 0 ? '+' : ''}${v.pnl.toFixed(0)}`).join(', '));
  console.log('  blocked', JSON.stringify(r.blockedWhy));
}
console.log(`\nprices: ${SRC}; ${((Date.now() - t0) / 1000).toFixed(0)}s`);
