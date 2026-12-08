// Version 2 of the chart reader (user, 8 Dec 2026: "2 versions, first version is to keep current 5, second version includes
// all"): the same upgraded rule on all 41 instruments of the user's ChatGPT watchlist that XM offers (grades A+ and A;
// ml-lab/data/universe45.json). Per instrument: Yahoo ticker (prices), XM symbol (paper account), group, and XM's typical
// spread as a share of the price in basis points (from the desk's signals and XM's live quotes, 8 Dec). The five of
// version 1 keep their own ticker and spread in price (ownsignals.MARKETS), so both versions trade them alike.
// Hourly bars of US stocks and the Hang Seng start at half past the hour; ownsignals reads them on that offset.
const LIST = [
  // key, name, group, XM symbol, Yahoo, spread (bp)
  ['SPX', 'S&P 500', 'index', 'US500Cash', 'ES=F', 0.83],
  ['DJI', 'Dow Jones', 'index', 'US30Cash', 'YM=F', 1.19],
  ['NASDAQ', 'Nasdaq 100', 'index', 'US100Cash', 'NQ=F', 2.04],
  ['GOLD', 'Gold', 'metal', 'GOLD', 'GC=F', 0.92],
  ['SILVER', 'Silver', 'metal', 'SILVER', 'SI=F', 7.62],
  ['BTC', 'Bitcoin', 'crypto', 'BTCUSD', 'BTC-USD', 8.4],
  ['DXY', 'US Dollar Index', 'index', 'USDX#', 'DX-Y.NYB', 4.78],
  ['EURUSD', 'Euro / US Dollar', 'fx', 'EURUSD', 'EURUSD=X', 1.47],
  ['USDJPY', 'US Dollar / Japanese Yen', 'fx', 'USDJPY', 'JPY=X', 1.12],
  ['GBPUSD', 'British Pound / US Dollar', 'fx', 'GBPUSD', 'GBPUSD=X', 1.54],
  ['OIL', 'WTI Crude Oil', 'energy', 'OILCash', 'CL=F', 6.11],
  ['COPPER', 'Copper', 'metal', 'HGCOP#', 'HG=F', 14.23],
  ['ETH', 'Ethereum', 'crypto', 'ETHUSD', 'ETH-USD', 20.65],
  ['NVDA', 'NVIDIA', 'stock', 'Nvidia', 'NVDA', 6.99],
  ['AAPL', 'Apple', 'stock', 'Apple', 'AAPL', 6.01],
  ['MSFT', 'Microsoft', 'stock', 'Microsoft', 'MSFT', 6.15],
  ['AMZN', 'Amazon', 'stock', 'Amazon', 'AMZN', 6.97],
  ['DAX', 'German DAX', 'index', 'GER40Cash', '^GDAXI', 1.87],
  ['NI225', 'Nikkei 225', 'index', 'JP225Cash', 'NIY=F', 1.5],
  ['AUDUSD', 'Australian Dollar / US Dollar', 'fx', 'AUDUSD', 'AUDUSD=X', 3.8],
  ['TSLA', 'Tesla', 'stock', 'Tesla', 'TSLA', 6.97],
  ['GOOGL', 'Alphabet', 'stock', 'Google', 'GOOGL', 6.97],
  ['META', 'Meta Platforms', 'stock', 'Facebook', 'META', 6.97],
  ['AVGO', 'Broadcom', 'stock', 'Broadcom', 'AVGO', 6.97],
  ['AMD', 'AMD', 'stock', 'AMD_turbo', 'AMD', 6.97],
  ['NFLX', 'Netflix', 'stock', 'Netflix', 'NFLX', 6.97],
  ['RUT', 'Russell 2000', 'index', 'US2000Cash', 'RTY=F', 3.66],
  ['UKX', 'FTSE 100', 'index', 'UK100Cash', '^FTSE', 2.27],
  ['SX5E', 'Euro Stoxx 50', 'index', 'EU50Cash', '^STOXX50E', 3.69],
  ['CAC', 'CAC 40', 'index', 'FRA40Cash', '^FCHI', 2.74],
  ['SMI', 'Swiss Market Index', 'index', 'SWI20Cash', '^SSMI', 3.42],
  ['ASX', 'Australian ASX 200', 'index', 'AUS200Cash', '^AXJO', 3.28],
  ['HSI', 'Hang Seng', 'index', 'HK50Cash', '^HSI', 4.87],
  ['BRENT', 'Brent Crude Oil', 'energy', 'BRENTCash', 'BZ=F', 5.45],
  ['PLAT', 'Platinum', 'metal', 'XPTUSD', 'PL=F', 42.98],
  ['USDCAD', 'US Dollar / Canadian Dollar', 'fx', 'USDCAD', 'CAD=X', 1.4],
  ['NZDUSD', 'New Zealand Dollar / US Dollar', 'fx', 'NZDUSD', 'NZDUSD=X', 5.55],
  ['USDCHF', 'US Dollar / Swiss Franc', 'fx', 'USDCHF', 'CHF=X', 2.34],
  ['EURJPY', 'Euro / Japanese Yen', 'fx', 'EURJPY', 'EURJPY=X', 1.83],
  ['GBPJPY', 'British Pound / Japanese Yen', 'fx', 'GBPJPY', 'GBPJPY=X', 1.68],
  ['SOL', 'Solana', 'crypto', 'SOLUSD', 'SOL-USD', 11.67],
];

// Version 2 on the A+ grade only (user, 8 Dec 2026 night: "make chart reader 41 reduced to a+ class from gpt conversation"):
// ChatGPT's EWP Top 100 ranks 1-20. It reads and trades only these; LIST stays whole so trades it opened earlier on the
// other markets can still be explained. Currencies among them are read, not traded (ownsignals.SKIP41).
const APLUS = ['SPX', 'DJI', 'NASDAQ', 'GOLD', 'SILVER', 'BTC', 'DXY', 'EURUSD', 'USDJPY', 'GBPUSD', 'OIL', 'COPPER', 'ETH', 'NVDA', 'AAPL', 'MSFT', 'AMZN',
  'DAX', 'NI225', 'AUDUSD'];

// The test, per $10 at risk after XM's spread: picked on the prices up to 31 May 2026 (from 2024; crypto from Dec 2024),
// then 3 Jun - 7 Dec 2026, six months it had never seen (ml-lab/scripts/chartread_fix.js section 6, out/fix.log). The rule
// as it runs since 8 Dec night: the A+ markets without currencies (16), no trade when XM's spread is over 10% of the stop.
// all = the 16 it trades, newOnes = the 11 of them that version 1 does not trade, five = version 1's markets, before = all
// 41 as version 2 started (8 Dec morning), live11w = the last 11 weeks replayed on 5-minute prices entering as late as live.
const BACKTEST41 = {
  at: '2026-12-08',
  from: '2026-06-03',
  to: '2026-12-07',
  trainTo: '2026-05-31',
  grade: 'A+',
  maxSpreadOfStop: 0.1,
  all: { per10: 2.08, se10: 0.89, trades: 321, train: 0.85, trainTrades: 1067, n: 16 },
  newOnes: { per10: 0.6, se10: 1.15, trades: 172, train: 0.47, trainTrades: 644, n: 11 },
  five: { per10: 3.79, se10: 1.36, trades: 149, train: 1.44, trainTrades: 423 },
  before: { per10: 0.47, se10: 0.5, trades: 1169, train: -0.11, trainTrades: 4203, n: 41 },
  live11w: { before: -0.33, after: 1.37, trades: 121 },
  groups: [
    { key: 'index', name: 'Indexes', n: 6, per10: 1.58, se10: 1.44, trades: 136, train: 0.47, trainTrades: 483 },
    { key: 'metal', name: 'Metals', n: 3, per10: 5.68, se10: 2.45, trades: 63, train: 3.55, trainTrades: 185 },
    { key: 'energy', name: 'Oil', n: 1, per10: 2.69, se10: 2.39, trades: 28, train: -1.11, trainTrades: 91 },
    { key: 'crypto', name: 'Crypto', n: 2, per10: 1.53, se10: 1.66, trades: 53, train: 0.73, trainTrades: 130 },
    { key: 'stock', name: 'US stocks', n: 4, per10: -1.46, se10: 1.95, trades: 41, train: 0.16, trainTrades: 178 },
    { key: 'fx', name: 'Currencies', n: 4, per10: -1.92, se10: 1.34, trades: 71, train: -0.08, trainTrades: 354, skipped: true,
      before: { per10: -2.69, train: -1.01, trainTrades: 640 } },
  ],
};

module.exports = { LIST, APLUS, BACKTEST41 };
