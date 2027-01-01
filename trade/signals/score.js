// Confidence 0-10 of a signal: 60% how this strategy did in our test on this market, 40% a model that reads the signal itself.
import { MODEL, BACK, BACK_MARKETS, RULE_TEST } from "./evidence.js";
const KEYS = ["now", "hour", "day", "trend", "side", "value", "volume", "agree", "cost"], one = (v) => Math.round(v * 10) / 10;
/** The model part, locked on Bitcoin and Ethereum 2020-2024. r: readings() from engine.js. */
export function model(strat, style, r) {
  const m = style === "scalp" || style === "intraday" ? MODEL.short : MODEL.long, q = MODEL.q; let p = m.c + (m.k[strat + ":" + style] ?? 0); KEYS.forEach((k, i) => (p += m.w[i] * r[k]));
  if (p <= q[0]) return 0; if (p >= q.at(-1)) return 10; let i = 1; while (q[i] < p) i++; return (i - 1 + (p - q[i - 1]) / (q[i] - q[i - 1] || 1)) / 10;
}
/** The backtest part. follow = the rule with its own moving stop (Order flow picks), else the fixed target in the order ticket. */
export const back = (market, strat, style, follow) => BACK[strat + (follow ? "M" : "")]?.[style]?.[BACK_MARKETS.indexOf(market)] ?? 0;
export const WEIGHT = 0.6, HIGH = 8; // HIGH was chosen on results up to Aug 2026 and then checked on Sep-Dec 2026. The MT5 bot uses the same numbers.
export const confidence = (market, strat, style, r, follow = false) => one(WEIGHT * back(market, strat, style, follow) + (1 - WEIGHT) * model(strat, style, r));
export const level = (c) => (c >= HIGH ? "High" : c >= 6 ? "Medium" : "Low");
export const ruleRecord = (rule, market, tf = "1h") => { const v = RULE_TEST[`${rule}:${market}:${tf}`]; return v && v[0] >= 20 ? { n: v[0], avg: v[1], won: v[2] } : null; };
/** The tested order-flow rule: yesterday's zones on one-hour candles, with its moving stop. */
export const PICKS = ["Gold", "Silver", "Oil"];
