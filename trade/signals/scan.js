// Turns candles into the lists on screen. No page and no network code, so it can be tested.
import { STYLES, OFFER, STRATS, HOLD, GATE, context, signals, readings, outcome } from "./engine.js";
import { confidence, back, HIGH, PICKS } from "./score.js";
import { prepare, simulateZones } from "../flow/zonerule.js";
import { MARKETS, usOpen } from "../flow/markets.js"; import { closed } from "../flow/zones.js";
import { plan } from "../flow/plan.js";
export const MT5 = { BTC: "BTCUSD", ETH: "ETHUSD", Gold: "GOLD", Silver: "SILVER", Nvidia: "Nvidia", Tesla: "Tesla" }, mt5 = (m) => MARKETS[m].mt5?.name ?? MT5[m], factor = (m) => MARKETS[m].mt5?.x ?? 1;
export const NEAR = 0.25; // an entry is still good when price is within a quarter of the stop distance
/** Can the real market be traded now? Binance goes on around the clock; single US shares only trade in exchange hours, the rest rests at the weekend. */
export const shut = (market, now) => closed(MARKETS[market].symbol, now) || (["Nvidia", "Tesla"].includes(market) && !usOpen(now));
/** now = can be entered, run = already moving, shut = fresh but the real market is closed, done = finished. */
function stateOf(market, entry, dist, t, tf, price, now) { const fresh = now - t < tf && Math.abs(price - entry) <= NEAR * dist; return fresh ? (shut(market, now) ? "shut" : "now") : "run"; }
/** Live signals of one market. bars: { day: candles, ... }, scalp only gives the latest price, days: finished days or null while they load. */
export function scan(market, bars, days, now) {
  const M = MARKETS[market], out = [], price = (bars.scalp ?? Object.values(bars)[0])?.at(-1)?.close;
  for (const [style, S] of Object.entries(OFFER)) {
    const b = bars[style]; if (!b || b.length < 260) continue; const x = context(M.symbol, b, S.ms, now), all = signals(x, { days: days && S.ms <= 36e5 ? days : null, from: x.b[Math.max(0, x.b.length - 70)]?.openTime ?? 0 }), N = x.b.length;
    for (const s of all) {
      if (M.spread / s.dist > GATE || s.i < N - HOLD - 2) continue; const o = outcome(x, s, M.spread, M.night), age = N - 1 - s.i; if (o && N - 1 - o.j > 12) continue;
      const r = readings(x, s, M.spread, all);
      out.push({ id: `${market}-${style}-${s.strat}-${s.t}`, market, style, strat: s.strat, fam: STRATS[s.strat].fam, name: STRATS[s.strat].name, d: s.d, t: s.t, until: s.t + HOLD * S.ms, entry: s.entry, stop: s.stop, target: s.target, dist: s.dist, rr: STRATS[s.strat].rr, text: s.text, age, price, r,
        conf: confidence(market, s.strat, style, r), state: o ? "done" : stateOf(market, s.entry, s.dist, s.t, S.ms, price, now), result: o && { r: o.r, why: o.why, t: o.end, gross: (s.d * (o.exit - s.entry)) / s.dist }, open: o ? null : (s.d * (price - s.entry)) / s.dist });
    }
  }
  return out;
}
/** The tested order-flow rule on one market: its running trade with the stop where it is now, and the last finished ones. */
export function pick(market, bars, days, now) {
  const M = MARKETS[market], b = bars.day; if (!b || !days?.list.length) return null; const x = prepare(M.symbol, b.map((c) => ({ ...c, closeTime: c.openTime + 36e5 })), days, now), T = simulateZones(x, now, M.spread), last = T.at(-1), price = (bars.scalp ?? b).at(-1).close;
  // the same reading of the signal as in the list, with the backtest of this rule's own moving stop; agree 0 so the MT5 bot gets the same number
  const sure = () => { const c = context(M.symbol, b, 36e5, now), all = signals(c, { days, from: last.opened - 12 * 36e5 }), s = all.find((g) => g.strat === "zone" && c.b[g.i + 1]?.openTime === last.opened); return s ? confidence(market, "zone", "day", { ...readings(c, s, M.spread, all), agree: 0 }, true) : null; };
  const open = last && !last.closed ? { ...last, conf: sure(), now: (last.dir * (price - last.entry)) / last.first, state: stateOf(market, last.entry, last.first, last.opened, 36e5, price, now) } : null;
  return { market, price, open, done: T.filter((t) => t.closed).slice(-5).reverse(), best: Math.round((0.6 * back(market, "zone", "day", true) + 4) * 10) / 10 };
}
/** Order ticket in MetaTrader prices. Distances count from the price the user really gets, because the broker's price differs a little from ours. */
export function ticket({ market, d, price, dist, rr }, wallet, risk) {
  const M = MARKETS[market], f = factor(market), p = plan({ market, wallet, riskPct: risk, stop: dist, reward: rr || 2 }), dec = f > 1 ? 1 : M.dec, n = (v) => +(v * f).toFixed(dec);
  return { symbol: mt5(market), side: d > 0 ? "Buy" : "Sell", entry: n(price), stop: n(price - d * dist), target: rr ? n(price + d * dist * rr) : null, away: n(dist), goal: rr ? n(dist * rr) : null, dec, ...p };
}
export const order = (t) => [`${t.side} ${t.symbol}`, t.lots ? `Lots ${t.lots}` : "", `Entry about ${t.entry}`, `Stop ${t.stop}`, t.target ? `Target ${t.target}` : "No fixed target: follow the stop on this page"].filter(Boolean).join("\n");
/** Signals that pass the filters, newest first unless sorted by confidence. */
export const choose = (list, f) => list.filter((s) => (f.style === "all" || s.style === f.style) && (f.fam === "all" || s.fam === f.fam) && (f.group === "all" || MARKETS[s.market].group === f.group) && (f.state === "all" || s.state === f.state) && s.conf >= f.min).sort((a, b) => (f.sort === "conf" ? b.conf - a.conf || b.t - a.t : b.t - a.t || b.conf - a.conf));
export { HIGH, PICKS, STYLES, OFFER, STRATS, MARKETS };
