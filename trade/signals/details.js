// The explanation of one trade: chart, numbered steps and a TradingView link. Used by the Signals tab and by the Bot tab.
import { back, model, WEIGHT } from "./score.js";
const NS = "http://www.w3.org/2000/svg", el = (t, s, c) => { const e = document.createElement(t); if (s != null) e.textContent = s; if (c) e.className = c; return e; };
// ---- TradingView ----
const TV = { BTC: "BITSTAMP:BTCUSD", ETH: "BITSTAMP:ETHUSD", Gold: "OANDA:XAUUSD", Silver: "OANDA:XAGUSD", Oil: "TVC:USOIL", Brent: "TVC:UKOIL", Gas: "OANDA:NATGASUSD", Copper: "COMEX:HG1!", Platinum: "OANDA:XPTUSD", Palladium: "OANDA:XPDUSD", Nasdaq: "OANDA:NAS100USD", SP500: "OANDA:SPX500USD", Nvidia: "NASDAQ:NVDA", Tesla: "NASDAQ:TSLA", DJI: "OANDA:US30USD", DAX: "XETR:DAX", NI225: "OANDA:JP225USD", UKX: "OANDA:UK100GBP" };
const IV = { "5m": ["5", "5-minute"], "15m": ["15", "15-minute"], "1h": ["60", "1-hour"], "4h": ["240", "4-hour"], "1d": ["D", "daily"] };
export const tvUrl = (market, tf) => (TV[market] && IV[tf] ? `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(TV[market])}&interval=${IV[tf][0]}` : null);
export function tvLink(market, tf) { const u = tvUrl(market, tf); if (!u) return null; const a = el("a", `Open on TradingView (${IV[tf][1]} chart)`, "tvlink"); a.href = u; a.target = "_blank"; a.rel = "noopener"; return a; }
// ---- chart ----
/** Candles to show: some before the signal and everything after it, at most 90. */
export function part(bars, t, until = Infinity) { let i = bars.findIndex((b) => b.openTime >= t); if (i < 0) i = bars.length; const to = Math.min(bars.length, i + 50, ...[bars.findIndex((b) => b.openTime >= until)].filter((j) => j > 0).map((j) => j + 4)); return { list: bars.slice(Math.max(0, i - 40), to), at: Math.min(i, 40) - 1 }; }
/** lines: [{ name, v, c }], at = index of the signal candle, exit = { t, v }. Prices as they are in bars. */
export function chart({ bars, t, until, lines, dir, exit, show, label }) {
  const { list, at } = part(bars, t, until), W = innerWidth < 600 ? 330 : 520, H = innerWidth < 600 ? 240 : 260, R = 78, X = W - R, n = list.length; if (n < 2) return null;
  const near = lines.filter((l) => l.v != null), all = [...list.flatMap((b) => [b.high, b.low]), ...near.map((l) => l.v)], hi = Math.max(...all), lo = Math.min(...all), y = (v) => 12 + ((hi - v) / (hi - lo || 1)) * (H - 24), w = X / n, x = (i) => (i + 0.5) * w;
  const s = document.createElementNS(NS, "svg"), put = (tag, a, text) => { const e = document.createElementNS(NS, tag); for (const k in a) e.setAttribute(k, a[k]); if (text != null) e.textContent = text; s.append(e); return e; };
  s.setAttribute("viewBox", `0 0 ${W} ${H}`); s.setAttribute("class", "tchart"); s.setAttribute("role", "img"); s.setAttribute("aria-label", label);
  if (at >= 0) put("rect", { x: x(at) - w / 2, y: 0, width: w, height: H, fill: "rgba(167,139,250,.28)" });
  list.forEach((b, i) => { const c = b.close >= b.open ? "#0ECB81" : "#F6465D"; put("line", { x1: x(i), x2: x(i), y1: y(b.high), y2: y(b.low), stroke: c }); put("rect", { x: x(i) - w * 0.35, width: w * 0.7, y: y(Math.max(b.open, b.close)), height: Math.max(1, Math.abs(y(b.open) - y(b.close))), fill: c }); });
  const from = at >= 0 ? x(at) : 0; let free = []; for (const l of near.sort((a, b) => b.v - a.v)) { const q = y(l.v); put("line", { x1: from, x2: X, y1: q, y2: q, stroke: l.c, "stroke-width": 1.5, "stroke-dasharray": l.dash ?? "5 4" });
    let p = Math.min(H - 20, Math.max(12, q)); const last = free.at(-1); if (last != null && p < last + 30) p = last + 30; free.push(p); l.p = p; }
  const over = free.length ? Math.max(0, free.at(-1) + 16 - H) : 0; // labels never leave the picture or cover each other
  for (const l of near) { const p = l.p - over; put("text", { x: X + 6, y: p, fill: l.c, "font-size": 12, "font-weight": 600 }, l.name); put("text", { x: X + 6, y: p + 14, fill: "#F1F1FA", "font-size": 12 }, show(l.v)); }
  if (at >= 0) { const b = list[at], q = dir > 0 ? Math.min(H - 4, y(b.low) + 16) : Math.max(12, y(b.high) - 6); put("text", { x: x(at), y: q, fill: "#fff", "font-size": 14, "text-anchor": "middle" }, dir > 0 ? "▲" : "▼"); }
  if (exit) { const j = list.findLastIndex((b) => b.openTime < exit.t); if (j >= 0) put("circle", { cx: x(j), cy: y(exit.v), r: 5, fill: "#15162A", stroke: "#F1F1FA", "stroke-width": 2 }); }
  return s;
}
export function steps(list) { const o = el("ol", null, "steps"); for (const [h, t] of list.filter(Boolean)) { const li = el("li"); li.append(el("b", h), el("br"), t); o.append(li); } return o; }
// ---- words for a signal ----
const lean = (v) => (v >= 0.35 ? "with the trade" : v <= -0.35 ? "against the trade" : "about even"), ten = (v) => v.toFixed(1);
/** The steps of one signal. s: from scan.js, why: what its strategy looks for, show: price to text. */
export function signalSteps(s, { why, tf, show, when, backWord }) {
  const r = s.r, B = back(s.market, s.strat, s.style), away = s.open;
  return [
    ["What the chart did", `${s.text ? s.text + ". " : ""}${why} The ${tf} candle closed at ${when(s.t)}.`],
    r && ["Who was pushing", `Orders on that candle were ${lean(r.now)}, over the last 5 candles ${lean(r.hour)}, over the last 20 ${lean(r.day)}. Volume was ${r.volume >= 0.35 ? "higher than usual" : r.volume <= -0.35 ? "lower than usual" : "normal"}.`],
    r && ["The bigger trend", `${r.trend > 0 ? "The trade goes with the trend" : r.trend < 0 ? "The trade goes against the trend" : "There is no clear trend"}, and price is on the ${r.side >= 0 ? "right" : "wrong"} side of its 200-candle average.`],
    ["The plan", `${s.d > 0 ? "Buy" : "Sell"} at ${show(s.entry)}. Wrong at ${show(s.stop)}, so the stop goes there. Target ${show(s.target)}, ${s.rr} times the risk.`],
    s.conf != null && r && ["Why this confidence", `This strategy scored ${ten(B)} of 10 in our test on this market (${Math.round(WEIGHT * 100)}% of the number). The signal itself reads ${ten(model(s.strat, s.style, r))} of 10 (${Math.round(100 - WEIGHT * 100)}%). Together ${ten(s.conf)}.`],
    ["What happened after", s.result ? `${{ target: "The target was hit", stop: "The stop was hit", time: "Time ran out after 48 candles" }[s.result.why]}: ${s.result.r < 0 ? "−" : "+"}${Math.abs(s.result.r).toFixed(1)} times the risk, after costs.` : away == null ? "It has just started." : `Still open. Price is ${Math.abs(away).toFixed(1)} times the risk ${away >= 0 ? "in profit" : "in loss"}.`],
  ].filter(Boolean);
}
