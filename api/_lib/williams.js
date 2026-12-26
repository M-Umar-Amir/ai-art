// The two Williams bots (user 26 Dec 2026), paper money only, Nasdaq 100, New York session (9:30-16:00). One trade a day each.
//   wlb  Williams breakout: buy when the price rises half of yesterday's range above today's 9:30 open, sell when it falls that far
//        below it. The day's first break only, and only when daily Williams %R (14 days, to yesterday's close) is on the same
//        side of -50. Stop half of yesterday's range from the entry, target the same distance, else out at 16:00.
//   wlm  Midpoint test: the second 15-minute candle of the day that touches yesterday's middle and closes back on the side it
//        came from; in at the next candle's open. Same stop; out when EMA 9 crosses EMA 21 against it (15-minute), or at 16:00.
// Lab (ml-lab out/audit/williams2/nq.py, 2020-26, 5-minute candles, after XM's spread + 1 point slippage, $2,000 at 1%):
//   wlb 676 trades, 59% won, profit factor 1.35, +$14 a month; wlm 395 trades, 41% won, profit factor 0.92: LOSES (kept to watch).
// Yesterday's range, %R and the EMAs use only the New York session, as in the lab; short holiday sessions are skipped.
// The checks run hourly, so each check replays the 5-minute candles since the last one: fills are at the level, plus slippage.
const { INSTRUMENTS, pnl, round } = require('./instruments');

const M5 = 300000, HOUR = 3600000, DAY = 86400000;
const SYM = 'US100Cash', YAHOO = 'NQ=F', MK = 'NASDAQ', START = 2000, RISK = 1, MAX_RISK = 2, MIN_LOT = 0.1, SLIP = 0.5, FULL = 60, SPREAD = 2.9;
const iso = (ms) => new Date(ms).toISOString();
const px = (v) => round(v, 2);

const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
const hours = new Map();   // the New York offset is the same for a whole hour
function ny(t) {
  const h = Math.floor(t / HOUR); let v = hours.get(h);
  if (!v) { const p = Object.fromEntries(fmt.formatToParts(h * HOUR).map((x) => [x.type, x.value])); v = { day: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute, wd: p.weekday }; hours.set(h, v); if (hours.size > 20000) hours.clear(); }
  return { day: v.day, min: v.min + Math.floor((t - h * HOUR) / 60000), wd: v.wd };
}
// closed 5-minute candles [t,o,h,l,c] -> New York sessions, oldest first, with the session's EMAs (9 and 21 on 15 minutes = 27 and 63 here)
function sessions(bars) {
  const out = []; let a = null, b = null, cur = null;
  for (const q of bars) {
    const n = ny(q[0]);
    if (n.wd === 'Sat' || n.wd === 'Sun' || n.min < 570 || n.min >= 960) continue;
    if (!cur || cur.day !== n.day) { cur = { day: n.day, open: q[0] - (n.min - 570) * 60000, k: [], e9: [], e21: [] }; cur.end = cur.open + 390 * 60000; out.push(cur); }
    a = a == null ? q[4] : a + (q[4] - a) * 2 / 28; b = b == null ? q[4] : b + (q[4] - b) * 2 / 64;
    cur.k.push(q); cur.e9.push(a); cur.e21.push(b);
  }
  for (const s of out) { s.h = Math.max(...s.k.map((q) => q[2])); s.l = Math.min(...s.k.map((q) => q[3])); s.c = s.k[s.k.length - 1][4]; }
  return out;
}
const full = (s) => s.k.length >= FULL && s.h > s.l;
// what yesterday says about session i: its range, middle and Williams %R(14); null when there is too little history
function before(all, i) {
  const past = all.slice(0, i).filter(full);
  if (past.length < 14) return null;
  const y = past[past.length - 1], w = past.slice(-14), hh = Math.max(...w.map((s) => s.h)), ll = Math.min(...w.map((s) => s.l));
  return { y, R: y.h - y.l, mid: (y.h + y.l) / 2, wr: -100 * (hh - y.c) / (hh - ll) };
}

// ---- the day's entry, or why there is none. { at, z (candle), side, level, sd, resting, why } | { none } | { wait } ----
function breakout(s, B, done) {
  const o = s.k[0][1], up = o + 0.5 * B.R, dn = o - 0.5 * B.R;
  for (let z = 0; z < s.k.length; z++) {
    const [t, op, h, l, c] = s.k[z], u = h >= up, v = l <= dn;
    if (!u && !v) continue;
    const side = u && !v ? 1 : v && !u ? -1 : c < op ? 1 : -1;
    if ((B.wr > -50) !== (side > 0)) return { none: `the price broke ${side > 0 ? 'up' : 'down'} first, but daily Williams %R (${B.wr.toFixed(0)}) points the other way`, side };
    return { at: t, z, side, level: side > 0 ? up : dn, sd: 0.5 * B.R, resting: true, why: `broke half of yesterday's range (${px(0.5 * B.R)} points) ${side > 0 ? 'above' : 'below'} today's open ${px(o)}; daily Williams %R ${B.wr.toFixed(0)} agrees` };
  }
  return done ? { none: `the price stayed inside ${px(dn)} to ${px(up)} all day` } : { wait: `buys above ${px(up)} or sells below ${px(dn)}; Williams %R is ${B.wr.toFixed(0)}, so only a ${B.wr > -50 ? 'buy' : 'sell'} counts` };
}
function midpoint(s, B, done) {
  let cnt = 0, side = 0;
  for (let x = 0; 3 * x + 2 < s.k.length; x++) {
    const q = s.k.slice(3 * x, 3 * x + 3), a = q[0][1], hi = Math.max(...q.map((b) => b[2])), lo = Math.min(...q.map((b) => b[3])), z = q[2][4];
    const t = a > B.mid && lo <= B.mid && z > B.mid ? 1 : a < B.mid && hi >= B.mid && z < B.mid ? -1 : 0;
    if (side && (z - B.mid) * side < 0) cnt = side = 0;
    if (!t) continue;
    if (t !== side) { side = t; cnt = 1; } else cnt++;
    if (cnt === 2) {
      const e = 3 * x + 3;
      if (e >= 75) return { none: "the second test came too late in the day" };   // the lab entered nothing in the last 15 minutes
      if (e >= s.k.length) return { wait: 'the second test is in; enters at the next candle' };
      return { at: s.k[e][0], z: e, side: t, level: s.k[e][1], sd: 0.5 * B.R, resting: false, why: `the second 15-minute candle that tested yesterday's middle (${px(B.mid)}) and closed back ${t > 0 ? 'above' : 'below'} it` };
    }
  }
  return done ? { none: `yesterday's middle (${px(B.mid)}) was not tested twice` } : { wait: `waits for two 15-minute tests of yesterday's middle, ${px(B.mid)}` };
}
// ---- an open trade followed from its entry candle: { price, reason, at } when it has ended, else null. Levels as on the chart (bid) ----
function walk(s, x, done) {
  const { z: j, side, level, sd, resting, tgt, ema } = x, stop0 = level - side * sd;
  for (let z = j; z < s.k.length; z++) {
    const [t, o, h, l, c] = s.k[z], first = z === j && resting;   // filled inside this candle: only its close can stop it
    const stop = x.hs ? require('./hispread').floor(x.hs, t, stop0, side) : stop0;
    if (first ? (c - stop) * side <= 0 : side > 0 ? l <= stop : h >= stop) return { price: (z === j ? stop : side > 0 ? Math.min(stop, o) : Math.max(stop, o)) - side * SLIP, reason: 'stop-loss', at: t + M5 };
    if (tgt && !first && (side > 0 ? h >= level + sd : l <= level - sd)) return { price: level + side * sd, reason: 'target', at: t + M5 };
    if (ema && z % 3 === 2 && z > j && (s.e9[z] - s.e21[z]) * side < 0) {
      if (z + 1 < s.k.length) return { price: s.k[z + 1][1] - side * SLIP, reason: 'EMA 9/21 cross', at: s.k[z + 1][0] };
      if (!done) return null;
    }
  }
  return done ? { price: s.c - side * SLIP, reason: 'end of the New York session', at: Math.min(s.end, s.k[s.k.length - 1][0] + M5) } : null;
}
const RULES = { wlb: { find: breakout, tgt: true, ema: false }, wlm: { find: midpoint, tgt: false, ema: true } };

// lots of 0.1 (XM's smallest for US100Cash); 1% of the balance, the smallest lot when 1% is less, never over 2%
function lots(balance, side, level, sd) {
  const one = Math.abs(pnl(SYM, side > 0 ? 'BUY' : 'SELL', 1, level, level - side * sd));
  const v = Math.max(MIN_LOT, Number((Math.floor(balance * RISK / 100 / one / MIN_LOT + 1e-9) * MIN_LOT).toFixed(2)));
  const risk = one * v;
  return risk > balance * MAX_RISK / 100 ? { why: `the smallest lot (${MIN_LOT}) would risk ${(100 * risk / balance).toFixed(1)}% of the wallet (${MAX_RISK}% at most)` } : { v, risk };
}

async function load(fc, nowMs) {
  const r = await fc(YAHOO, '5m', '1mo');
  return r.candles.filter((q) => q.t % M5 === 0 && q.t + M5 <= nowMs && q.h >= q.l).map((q) => [q.t, q.o, q.h, q.l, q.c]);
}
// ---- one check of bot b. acct { balance, positions } is changed in place. seen: the last session day finished ('YYYY-MM-DD'),
// since: when the bot started (ms). Returns { closes, opens, logs, marks, seen } in the shape versions.run writes. ----
function step(b, acct, { bars, nowMs, seen = '', noted = '', since = 0, spread = SPREAD }) {
  const Rl = RULES[b], out = { closes: [], opens: [], logs: [], marks: {}, seen, noted }, all = sessions(bars), last = bars.length ? bars[bars.length - 1] : null;
  const done = (s) => nowMs >= s.end && (last[0] >= s.end - M5 || nowMs >= s.end + DAY);   // a stalled price feed: wait a day for its candles
  const finish = (p, s) => {
    const z = s.k.findIndex((q) => q[0] === p.x.at0);
    const w = z < 0 ? null : walk(s, { ...p.x, z }, done(s));
    if (!w) { if (last) out.marks[p.id] = last[4]; return; }
    const exit = px(p.direction === 'SELL' ? w.price + p.spread : w.price), profit = round(pnl(SYM, p.direction, p.volume, p.entry, exit), 2);
    acct.balance = round(acct.balance + profit, 2); acct.positions.splice(acct.positions.indexOf(p), 1); delete out.marks[p.id];
    out.closes.push({ id: p.id, profit, rec: { ...p, exit, pnl: profit, reason: w.reason, r: p.risk0 > 0 ? round(profit / p.risk0, 2) : null, closed_at: iso(Math.min(w.at, nowMs)), balance_after: acct.balance, part: false } });
  };
  for (const p of [...acct.positions]) { const s = all.find((q) => q.day === p.x.day); if (s) finish(p, s); else if (last) out.marks[p.id] = last[4]; }
  for (let i = 0; i < all.length; i++) {
    const s = all[i];
    if (s.day <= out.seen || s.open < since) continue;
    if (acct.positions.length) break;
    const id = `${b}-${MK}-${s.open}`, e = { id, at: iso(s.open), sym: SYM, market: 'Nasdaq 100', side: null, tf: b === 'wlb' ? 'M5' : 'M15' };
    if (s.k[0][0] !== s.open) { if (done(s)) { out.seen = s.day; out.logs.push({ ...e, act: 'passed', why: "the 9:30 candle is missing from the price feed: no trade today" }); } continue; }
    const B = before(all, i);
    if (!B) { out.seen = s.day; out.logs.push({ ...e, act: 'passed', why: 'fewer than 14 full sessions of history' }); continue; }
    const f = Rl.find(s, B, done(s));
    if (f.wait) { if (out.noted !== s.day) { out.noted = s.day; out.logs.push({ ...e, act: 'waiting', why: f.wait }); } continue; }
    out.seen = s.day;
    const side = f.side ? (f.side > 0 ? 'BUY' : 'SELL') : null;
    if (f.none) { out.logs.push({ ...e, side, act: 'passed', why: f.none }); continue; }
    const z = lots(acct.balance, f.side, f.level, f.sd);
    if (!z.v) { out.logs.push({ ...e, side, act: 'blocked', why: z.why }); continue; }
    const sp = px(spread), entry = px(f.level + (f.side > 0 ? sp + SLIP : -SLIP)), sl = px(f.level - f.side * f.sd);
    const p = { id, symbol: SYM, market: 'Nasdaq 100', direction: side, volume: z.v, vol0: z.v, entry, sl, tp: Rl.tgt ? px(f.level + f.side * f.sd) : null,
      target: Rl.tgt ? "the same distance as the stop, else out at New York's close" : "EMA 9/21 cross on 15 minutes, else out at New York's close", risk_amount: round(z.risk, 2), risk0: round(z.risk, 2),
      opened_at: iso(Math.min(f.at + (f.resting ? M5 : 0), nowMs)), tf: e.tf, spread: sp,
      x: { mk: MK, yahoo: YAHOO, tf: b === 'wlb' ? 5 : 15, day: s.day, at0: f.at, side: f.side, level: f.level, sd: f.sd, resting: f.resting, tgt: Rl.tgt, ema: Rl.ema, sl0: sl, candle: iso(f.at), wr: round(B.wr, 1) }, why: f.why };
    acct.positions.push(p); out.opens.push(p);
    out.logs.push({ ...e, side, act: 'took', why: f.why, risk_usd: p.risk_amount, stop: sl, entry });
    finish(p, s);
  }
  return out;
}
module.exports = { START, RISK, SYM, YAHOO, MK, RULES, walk, sessions, before, load, step, ny };
