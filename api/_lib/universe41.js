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

// The test (ml-lab/scripts/chartread_upgrade45.js, out/upgrade45.log), per $10 at risk after XM's spread: picked on the
// prices up to 31 May 2026 (from 2024; crypto from Dec 2024), then 3 Jun - 7 Dec 2026, six months it had never seen.
const BACKTEST41 = {
  at: '2026-12-08',
  from: '2026-06-03',
  to: '2026-12-07',
  trainTo: '2026-05-31',
  all: {
    per10: 0.47,
    se10: 0.5,
    trades: 1169,
    train: -0.11,
    trainTrades: 4203
  },
  newOnes: {
    per10: -0.16,
    se10: 0.52,
    trades: 985,
    train: -0.21,
    trainTrades: 3611
  },
  five: {
    per10: 3.88,
    se10: 1.39,
    trades: 184,
    train: 0.53,
    trainTrades: 592
  },
  groups: [
    {
      key: 'index',
      name: 'Indexes',
      n: 13,
      per10: 0.48,
      se10: 0.99,
      trades: 295,
      train: 0.16,
      trainTrades: 1087
    },
    {
      key: 'metal',
      name: 'Metals',
      n: 4,
      per10: 2.06,
      se10: 1.25,
      trades: 143,
      train: 0.16,
      trainTrades: 452
    },
    {
      key: 'energy',
      name: 'Oil',
      n: 2,
      per10: 4.27,
      se10: 1.68,
      trades: 60,
      train: -0.5,
      trainTrades: 206
    },
    {
      key: 'fx',
      name: 'Currencies',
      n: 9,
      per10: -1.27,
      se10: 0.75,
      trades: 364,
      train: -1.14,
      trainTrades: 1442
    },
    {
      key: 'crypto',
      name: 'Crypto',
      n: 3,
      per10: 2.09,
      se10: 1.67,
      trades: 196,
      train: 1.09,
      trainTrades: 448
    },
    {
      key: 'stock',
      name: 'US stocks',
      n: 10,
      per10: -0.79,
      se10: 1.38,
      trades: 111,
      train: 1,
      trainTrades: 568
    }
  ]
};

module.exports = { LIST, BACKTEST41 };
