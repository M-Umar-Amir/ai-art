// Every market of the Order Flow tab in one place: chart, zones, size calculator and practice bot all read this list.
// Prices are Binance futures (free, live trades and order book). They are Binance's own trades, not the CME's.
// QQQ and SPY are the big Nasdaq 100 and S&P 500 funds; `mt5.x` turns a price into about the XM index price.
// lot = dollars per 1.00 price move for one XM lot; spread = usual XM spread in this price; night = estimated overnight fee.
export const MARKETS = {
  BTC: { symbol: "BTCUSDT", name: "Bitcoin", group: "Crypto", unit: "BTC", base: 5, rows: [5, 10, 25, 50], row: 10, dec: 1, half: 96, dom: [1, 5, 10], domRow: 5, big: [5, 10, 25, 50], bigUnit: 10, stopDec: 0, lotText: "1 BTC", lot: 1, min: 0.01, step: 0.01, spread: 40, night: 0.0005 },
  ETH: { symbol: "ETHUSDT", name: "Ethereum", group: "Crypto", unit: "ETH", base: 0.5, rows: [0.5, 1, 2, 5], row: 1, dec: 2, half: 48, dom: [0.1, 0.5, 1], domRow: 0.5, big: [100, 250, 500, 1000], bigUnit: 200, stopDec: 1, lotText: "1 ETH", lot: 1, min: 0.01, step: 0.01, spread: 3.2, night: 0.0005 },
  Gold: { symbol: "XAUUSDT", name: "Gold", group: "Metals and energy", unit: "oz", base: 0.5, rows: [0.5, 1, 2, 5], row: 0.5, dec: 2, half: 72, dom: [0.1, 0.5, 1], domRow: 0.5, big: [10, 25, 50, 100], bigUnit: 25, stopDec: 1, lotText: "100 oz", lot: 100, min: 0.01, step: 0.01, spread: 0.35, night: 0.0002, etf: "GLD" },
  Silver: { symbol: "XAGUSDT", name: "Silver", group: "Metals and energy", unit: "oz", base: 0.01, rows: [0.01, 0.02, 0.05, 0.1], row: 0.02, dec: 3, half: 72, dom: [0.01, 0.02, 0.05], domRow: 0.01, big: [500, 1000, 2500, 5000], bigUnit: 1500, stopDec: 2, lotText: "5,000 oz", lot: 5000, min: 0.01, step: 0.01, spread: 0.035, night: 0.0002, etf: "SLV" },
  Oil: { symbol: "CLUSDT", name: "US oil (WTI)", group: "Metals and energy", unit: "barrels", base: 0.01, rows: [0.01, 0.02, 0.05, 0.1], row: 0.02, dec: 2, half: 96, dom: [0.01, 0.02, 0.05], domRow: 0.01, big: [100, 250, 500, 1000], bigUnit: 150, stopDec: 2, lotText: "100 barrels", lot: 100, min: 0.01, step: 0.01, spread: 0.05, night: 0.0003, etf: "USO", mt5: { name: "OILCash", x: 1 } },
  Nasdaq: { symbol: "QQQUSDT", name: "Nasdaq 100", group: "US indices and stocks", unit: "shares", base: 0.1, rows: [0.1, 0.2, 0.5, 1], row: 0.2, dec: 2, half: 72, dom: [0.05, 0.1, 0.5], domRow: 0.1, big: [10, 25, 50, 100], bigUnit: 10, stopDec: 2, lotText: "1 index unit", lot: 41.15, min: 0.1, step: 0.1, spread: 0.14, night: 0.0002, etf: "QQQ", mt5: { name: "US100Cash", x: 41.15 } },
  SP500: { symbol: "SPYUSDT", name: "S&P 500", group: "US indices and stocks", unit: "shares", base: 0.1, rows: [0.1, 0.2, 0.5, 1], row: 0.2, dec: 2, half: 72, dom: [0.05, 0.1, 0.5], domRow: 0.1, big: [5, 10, 25, 50], bigUnit: 5, stopDec: 2, lotText: "1 index unit", lot: 10.1, min: 0.1, step: 0.1, spread: 0.06, night: 0.0002, etf: "SPY", mt5: { name: "US500Cash", x: 10.1 } },
  Nvidia: { symbol: "NVDAUSDT", name: "Nvidia", group: "US indices and stocks", unit: "shares", base: 0.05, rows: [0.05, 0.1, 0.25, 0.5], row: 0.1, dec: 2, half: 48, dom: [0.01, 0.05, 0.1], domRow: 0.05, big: [100, 250, 500, 1000], bigUnit: 200, stopDec: 2, lotText: "1 share", lot: 1, min: 1, step: 1, spread: 0.1, night: 0.0002, etf: "NVDA" },
  Tesla: { symbol: "TSLAUSDT", name: "Tesla", group: "US indices and stocks", unit: "shares", base: 0.1, rows: [0.1, 0.2, 0.5, 1], row: 0.2, dec: 2, half: 72, dom: [0.05, 0.1, 0.5], domRow: 0.1, big: [5, 10, 25, 50], bigUnit: 5, stopDec: 2, lotText: "1 share", lot: 1, min: 1, step: 1, spread: 0.27, night: 0.0002, etf: "TSLA" },
};
const COINS = new Set(["BTCUSDT", "ETHUSDT"]);
/** Markets that rest at the weekend. Binance trades them around the clock, but thinly while the real market is shut. */
export const rests = (symbol) => !COINS.has(symbol);
const sunday = (y, month, nth) => { const d = new Date(Date.UTC(y, month, 1)).getUTCDay(); return Date.UTC(y, month, 1 + ((7 - d) % 7) + (nth - 1) * 7, 7); };
/** Is the US stock market in its normal hours, 9:30 to 16:00 New York time? Holidays are not known here. */
export function usOpen(t) {
  const y = new Date(t).getUTCFullYear(), summer = t >= sunday(y, 2, 2) && t < sunday(y, 10, 1), d = new Date(t - (summer ? 4 : 5) * 36e5), m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return d.getUTCDay() > 0 && d.getUTCDay() < 6 && m >= 570 && m < 960;
}
