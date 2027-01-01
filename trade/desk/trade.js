// "See why" for a trade of the MT5 bot: what its rule looks for, the numbers, and the chart around it. Read only.
import { RULES, ruleKey, money, sure } from "./view.js"; import { chart, steps, tvLink } from "../signals/details.js"; import { MARKETS } from "../flow/markets.js"; import { get } from "../flow/feed.js";
// Bot market names: key for TradingView, and the Binance market with the candles (the index dip also trades indices Binance does not have).
export const MK = { BTC: "BTC", ETH: "ETH", GOLD: "Gold", SILVER: "Silver", OIL: "Oil", NASDAQ: "Nasdaq", SPX: "SP500", DJI: "DJI", DAX: "DAX", NI225: "NI225", UKX: "UKX" };
const TF = { big: ["1h", 36e5], zone: ["1h", 36e5], dip: ["1d", 864e5], will: ["5m", 3e5], open: ["5m", 3e5] };
const WHY = {
  big: "One hourly candle was more than 2.5 times its usual size. The bot follows its direction. Not at weekends, and not when the market is already very wild.",
  dip: "The index closed the day under the lowest price of the 20 days before. The bot only buys these dips.",
  open: "Price broke out of the first 5 minutes after the US open, on the side of the overnight range and the 20-day trend.",
  will: "Price moved half of yesterday's range away from the US open, and daily Williams %R agreed.",
  zone: "Price reacted at one of yesterday's key prices on the hourly chart and order flow agreed.",
};
const OUT = { big: "The stop is twice the usual candle size away. It closes after 20 candles at the latest.", dip: "Stop and target are the same distance away. It closes after 20 days at the latest.", open: "It closes at the end of the US session.", will: "Stop and target are half of yesterday's range away. It closes at the end of the US session.", zone: "The stop moves closer behind the price. It closes after 48 hours at the latest." };
const HOW = { sl: "Its stop was hit", tp: "Its target was hit", ea: "The bot closed it on time", manual: "It was closed by hand", stopout: "The broker closed it: not enough margin" };
const el = (t, s, c) => { const e = document.createElement(t); if (s != null) e.textContent = s; if (c) e.className = c; return e; }, when = (t) => new Date(t).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const num = (v) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 5 });
/** Time of the signal: inside the bot's own trade number, eo-GOLD-zone-<seconds>-84. */
export const signalTime = (x) => { const k = Number(String(x.id ?? "").split("-")[3]) * 1000; return k > 1.5e12 ? k : Date.parse(x.opened_at ?? x.placed_at ?? x.at ?? x.closed_at) || null; };
export function tradeSteps(x) {
  const rule = ruleKey(x.rule), side = x.side === "BUY" ? "Buy" : "Sell", t = signalTime(x);
  return [
    ["What the bot saw", `${WHY[rule] ?? "This trade does not belong to a rule we know."}${t ? ` Signal: ${when(t)}.` : ""}`],
    x.conf != null && ["Confidence", `${sure(x.conf)} of 10. The bot only trades at 8 and up.`],
    x.kind !== "skip" && ["The plan", `${side} ${x.lots} lots at ${num(x.open)}${x.sl ? `, stop ${num(x.sl)}` : ""}. ${OUT[rule] ?? ""}`],
    ["What happened", x.kind === "skip" ? `No trade: ${x.why}.` : x.kind === "wait" ? "The order waits for its price." : x.kind === "open" ? `The trade is open. Result now ${money(x.pl)}.` : `${HOW[x.how] ?? "It was closed"} at ${num(x.close)} on ${when(Date.parse(x.closed_at))}. Result ${money(x.pl)}.`],
  ].filter(Boolean);
}
async function picture(x, key, tf, ms) {
  const M = MARKETS[key], t = signalTime(x); if (!M || !t) return null;
  const end = x.closed_at ? Date.parse(x.closed_at) : Date.now(), got = await get("klines", { symbol: M.symbol, interval: tf, startTime: t - 42 * ms, endTime: Math.min(Date.now(), Math.max(end, t) + 6 * ms, t + 52 * ms), limit: 120 }, 1);
  let bars = got.map((k) => ({ openTime: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4] })); if (bars.length < 2) return null;
  // the broker's price differs from Binance's: candles are moved to the bot's own entry price, so entry, stop and exit sit where they belong
  const at = Date.parse(x.opened_at) || t, b = bars.find((c) => c.openTime + ms > at) ?? bars.at(-1), f = x.open ? x.open / Math.min(b.high * (M.mt5?.x ?? 1), Math.max(b.low * (M.mt5?.x ?? 1), x.open)) : 1, k = (M.mt5?.x ?? 1) * f; bars = bars.map((c) => ({ ...c, open: c.open * k, high: c.high * k, low: c.low * k, close: c.close * k }));
  return chart({ bars, t, until: x.closed_at ? end : undefined, dir: x.side === "SELL" ? -1 : 1, show: num, exit: x.close && end < t + 50 * ms ? { t: end, v: x.close } : null, label: `${M.name} ${tf} chart around this trade`, lines: x.open ? [{ name: "Entry", v: x.open, c: "#A78BFA" }, { name: "Stop", v: x.sl || null, c: "#FF8496" }, { name: "Closed", v: x.close || null, c: "#F0A83A" }] : [] });
}
let box;
export function explain(x) {
  if (!box) { box = el("dialog"); box.setAttribute("aria-label", "Trade details"); box.onclick = (e) => e.target === box && box.close(); document.body.append(box); }
  const key = MK[x.mk], rule = ruleKey(x.rule), [tf, ms] = TF[rule] ?? ["1h", 36e5], d = el("div", null, "tk"), head = el("div", null, "head"), shut = el("button", "Close", "alt"), h = el("h2", `${MARKETS[key]?.name ?? x.symbol ?? x.mk} `); shut.type = "button"; shut.onclick = () => box.close();
  if (x.side) h.append(el("span", x.side === "BUY" ? "▲ Buy" : "▼ Sell", "side " + (x.side === "BUY" ? "buy" : "sell"))); head.append(h, shut);
  const note = el("p", MARKETS[key] ? "Loading the chart" : "No chart here for this market. Use the TradingView link.", "dim"), slot = el("div"); d.append(head, el("p", RULES[rule]?.[0] ?? "Other", "dim"), slot, note, steps(tradeSteps(x))); const tv = tvLink(key, tf); if (tv) d.append(tv);
  box.replaceChildren(d); box.showModal(); if (MARKETS[key]) picture(x, key, tf, ms).then((c) => { if (c) slot.append(c); note.textContent = c ? "The purple band is the signal candle. Candles are from Binance, moved to your broker's price." : "No candles for this trade."; }, () => (note.textContent = "The chart did not load. Close this and try again."));
}
