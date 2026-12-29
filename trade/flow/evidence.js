// Our test on 2025-26 prices: average result per $1 risked, after costs, leaving after 48 candles.
// Zones rule on 1h, same period: gold Dec 2025 - Nov 2026 (95 trades), Bitcoin 2025-26 (346 trades).
export const ZONE_EVIDENCE = { BTC: 0.012, Gold: 0.566 };
// Bubble at a zone, 1h: gold Dec 2025 - Dec 2026 (55 trades), silver Jan - Dec 2026 (30), Bitcoin 2025-26 (244).
export const BUBBLE_EVIDENCE = { BTC: 0.04, Gold: 0.232, Silver: 0.406 };
export const EVIDENCE = {"BTC:15m:control":-0.212,"BTC:15m:defense":-0.335,"BTC:15m:shift":-0.255,"BTC:15m:exhaustion":-0.209,"BTC:1h:control":-0.083,"BTC:1h:defense":-0.094,"BTC:1h:shift":-0.009,"BTC:1h:exhaustion":0.038,"Gold:15m:exhaustion":0,"Gold:15m:control":-0.079,"Gold:15m:shift":-0.045,"Gold:15m:defense":-0.027,"Gold:1h:exhaustion":0.025,"Gold:1h:control":0.06,"Gold:1h:shift":-0.227,"Gold:1h:defense":0.032};
