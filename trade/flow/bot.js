// The practice bot, worked out in the browser. It has no server job: its rule is fixed and exchange candles do not change, so the
// same trades come out whenever the page is opened. Only the user's settings (with the time they were set) are stored.
// Rule: a chosen label on a closed candle -> enter at the next candle's open, stop 1.5 x the average range of 20 candles,
// leave after 48 candles, one trade per market. Simulated money only.
import { labelsFor } from "./core.js"; import { plan, SPECS } from "./plan.js";
export const MARKETS = { BTC: { symbol: "BTCUSDT", dec: 1, night: 0.0005 }, Gold: { symbol: "XAUUSDT", dec: 2, night: 0.0002 } }; // night: estimated overnight fee
export const TF = { "15m": 9e5, "1h": 36e5 }, KINDS = ["control", "defense", "exhaustion", "shift"], HOLD = 48;
// Chosen on 2020-24 BTC prices, best of the tested sets on 2025-26 too with these limits (28 Dec 2026); the edge is small and unproven.
export const DEFAULTS = { on: true, wallet: 1000, risk: 0.5, dayLimit: 3, maxFall: 10, tf: "1h", kinds: ["control", "shift"], markets: ["BTC"] };
const DAY = 864e5, usd = (n) => "$" + Math.abs(n).toFixed(2), dayOf = (t) => Math.floor((t + 5 * 36e5) / DAY); // a day is a day in Pakistan

export function value(t, price, at) { // dollars after spread and overnight fee if closed at `price` at time `at`
  const nights = Math.max(0, Math.floor((at - 22 * 36e5) / DAY) - Math.floor((t.opened - 22 * 36e5) / DAY));
  return t.lots * SPECS[t.market].lot * (t.dir * (price - t.entry) - SPECS[t.market].spread - nights * MARKETS[t.market].night * t.entry);
}
/** Which candles the replay needs: [{ market, tf }], and the grid it walks on. */
export function needs(events) {
  const tfs = [...new Set(events.filter((e) => e.set).map((e) => e.set.tf))], grid = tfs.includes("15m") ? "15m" : "1h", out = new Set();
  for (const e of events) if (e.set) for (const m of e.set.markets) { out.add(m + "|" + e.set.tf); out.add(m + "|" + grid); }
  return { grid, list: [...out].map((x) => { const [market, tf] = x.split("|"); return { market, tf }; }) };
}
/** events: [{ t, set }] settings from time t (set.on = running) or [{ t, close: id, price }]. bars["BTC|1h"]: candles as in core.js, last one still open. */
export function replay(events, bars, now) {
  const { grid } = needs(events), G = TF[grid], trades = [], log = [], evs = [...events].sort((a, b) => a.t - b.t), labels = {}, at = {}, px = {};
  let set = { ...DEFAULTS, on: false }, cash = null, peak = 0, day = null, e = 0;
  const note = (t, text) => log.unshift({ t, text }), open = () => trades.filter((t) => !t.closed);
  const equity = (t) => cash + open().reduce((s, x) => s + value(x, px[x.market] ?? x.entry, t), 0);
  const end = (x, price, t, why) => { x.exit = price; x.closed = t; x.why = why; x.result = +value(x, price, t).toFixed(2); x.r = +(x.result / x.risk).toFixed(2); cash += x.result; note(t, `${x.market} ${x.dir > 0 ? "buy" : "sell"} closed: ${why}, ${x.result < 0 ? "−" : "+"}${usd(x.result)}`); };
  const gate = (t) => {
    const q = equity(t); if (day?.d !== dayOf(t)) day = { d: dayOf(t), start: q };
    peak = Math.max(peak, q);
    if (set.on && q <= peak * (1 - set.maxFall / 100)) { set = { ...set, on: false }; note(t, `Bot stopped itself: practice wallet fell ${set.maxFall}% from its best`); }
    return !set.on ? "the bot is off" : q <= day.start * (1 - set.dayLimit / 100) ? `today's loss limit of ${set.dayLimit}% is reached` : null;
  };
  const apply = (ev) => {
    if (ev.set) {
      const was = set.on; if (cash === null) cash = ev.set.wallet; else if (!trades.length && ev.set.wallet !== set.wallet) { cash = ev.set.wallet; peak = 0; day = null; }
      const wallet = trades.length ? set.wallet : ev.set.wallet, halted = !was && ev.set.on && ev.keep; // a settings save must not restart a bot that stopped itself
      set = { ...ev.set, wallet, on: halted ? false : ev.set.on, since: ev.set.on && !was && !halted ? ev.t : set.since };
      if (set.on !== was) { note(ev.t, set.on ? "Bot started" : "Bot stopped. Open trades keep their stop"); if (set.on) peak = equity(ev.t); }
    } else { const x = trades.find((y) => y.id === ev.close && !y.closed); if (x) end(x, ev.price, ev.t, "closed by hand"); }
  };
  for (const [k, l] of Object.entries(bars)) { at[k] = new Map(l.map((b, i) => [b.openTime, i])); labels[k] = new Map(labelsFor(l.filter((b) => b.closeTime <= now)).map((x) => [x.time, x])); }
  const times = [...new Set(Object.entries(bars).filter(([k]) => k.endsWith("|" + grid)).flatMap(([, l]) => l.map((b) => b.openTime)))].sort((a, b) => a - b);
  for (const g of times) {
    while (e < evs.length && evs[e].t <= g) apply(evs[e++]);
    if (cash === null) { if (e < evs.length && evs[e].t < g + G) while (e < evs.length && evs[e].t < g + G) apply(evs[e++]); continue; }
    const bar = (m) => { const i = at[m + "|" + grid]?.get(g); return i === undefined ? null : bars[m + "|" + grid][i]; };
    for (const m in MARKETS) { const b = bar(m); if (b) px[m] = b.open; }
    for (const x of open()) if (g >= x.until && bar(x.market)) end(x, px[x.market], g, "time limit");
    let why = gate(g); const tf = TF[set.tf];
    if (set.on && g % tf === 0 && g > set.since) for (const m of set.markets) {
      const k = m + "|" + set.tf, l = labels[k]?.get(g - tf), i = at[k]?.get(g - tf); if (!l || !set.kinds.includes(l.kind) || !bar(m) || i < 20) continue;
      const no = (w) => note(g, `${m} ${l.text} skipped: ${w}`); why = gate(g);
      if (open().some((x) => x.market === m)) { no("already in a trade"); continue; }
      if (why) { no(why); continue; }
      const last = bars[k].slice(0, i + 1).filter((b) => b.volume > 0).slice(-20), stop = 1.5 * last.reduce((s, b) => s + b.high - b.low, 0) / 20, p = plan({ market: m, wallet: equity(g), riskPct: set.risk, stop });
      if (p.error || p.skip) { no(p.skip ? `the smallest size would lose ${usd(p.least)}, limit is ${usd(p.budget)}` : p.error); continue; }
      if (p.share > 0.1) { no("the spread is too big for this stop"); continue; }
      trades.push({ id: `${m}-${g}`, by: "bot", market: m, dir: l.dir, entry: px[m], stop: px[m] - l.dir * stop, lots: p.lots, risk: p.loss, reason: l.text, opened: g, until: g + HOLD * tf, closed: null });
      note(g, `${m} ${l.dir > 0 ? "buy" : "sell"} opened on ${l.text}: ${p.lots} lot, at risk ${usd(p.loss)}`);
    }
    while (e < evs.length && evs[e].t < g + G) apply(evs[e++]); // things the user did during this candle
    for (const x of open()) { const b = bar(x.market); if (b && (x.dir > 0 ? b.low <= x.stop : b.high >= x.stop)) end(x, x.dir > 0 ? Math.min(x.stop, b.open) : Math.max(x.stop, b.open), Math.min(b.closeTime, now), "stop"); }
    for (const m in MARKETS) { const b = bar(m); if (b) px[m] = b.close; }
  }
  while (e < evs.length) apply(evs[e++]);
  if (cash === null) cash = set.wallet;
  gate(now); const q = equity(now);
  return { set, trades: trades.map((x) => (x.closed ? x : { ...x, open: value(x, px[x.market], now) })), events: log.slice(0, 12), balance: cash, equity: q, peak, today: q - day.start, price: px };
}
/** First minute an own trade touched its stop or target. `get(interval, startTime, limit)` returns raw exchange candles. */
export async function settle(t, get, now) {
  const hit = (b) => { const s = t.dir > 0 ? +b[3] <= t.stop : +b[2] >= t.stop, g = t.dir > 0 ? +b[2] >= t.target : +b[3] <= t.target; return s ? "stop" : g ? "target" : null; };
  const fine = async (from) => { for (const b of await get("1m", from, 60)) { if (b[0] < t.opened) continue; const w = hit(b); if (w) return { why: w, closed: Math.min(b[0] + 6e4, now), exit: w === "target" ? t.target : t.dir > 0 ? Math.min(t.stop, +b[1]) : Math.max(t.stop, +b[1]) }; } return null; };
  const first = Math.ceil(t.opened / 6e4) * 6e4, r = await fine(first); if (r) return r; // the first hour minute by minute: earlier prices must not count
  for (let from = Math.floor((first + 36e5) / 36e5) * 36e5; from <= now; ) { const l = await get("1h", from, 1000); for (const b of l) if (hit(b)) { const x = await fine(b[0]); if (x) return x; } if (l.length < 1000) break; from = l.at(-1)[0] + 36e5; }
  return null;
}
