// Paper-broker contract specs, modelled on a standard retail MT5 account (XM-like).
// Prices come from Yahoo Finance (mid). The spread is simulated: buys fill at
// mid + spread/2 and sells at mid - spread/2.
// Swap the watchlist for the 26 shortlisted instruments when we have them.
const FX = { digits: 5, tick: 0.00001, contract: 100000, min: 0.01, max: 50, step: 0.01, leverage: 100 };
const JPY = { digits: 3, tick: 0.001, contract: 100000, min: 0.01, max: 50, step: 0.01, leverage: 100 };

const INSTRUMENTS = {
  EURUSD: { ...FX, yahoo: 'EURUSD=X', quote: 'USD', spread: 0.00016 },
  GBPUSD: { ...FX, yahoo: 'GBPUSD=X', quote: 'USD', spread: 0.0002 },
  AUDUSD: { ...FX, yahoo: 'AUDUSD=X', quote: 'USD', spread: 0.00018 },
  NZDUSD: { ...FX, yahoo: 'NZDUSD=X', quote: 'USD', spread: 0.0002 },
  USDJPY: { ...JPY, yahoo: 'JPY=X', quote: 'JPY', spread: 0.018 },
  USDCAD: { ...FX, yahoo: 'CAD=X', quote: 'CAD', spread: 0.0002 },
  USDCHF: { ...FX, yahoo: 'CHF=X', quote: 'CHF', spread: 0.0002 },
  GOLD: { digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'GC=F', quote: 'USD', spread: 0.35 },
  SILVER: { digits: 3, tick: 0.001, contract: 5000, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'SI=F', quote: 'USD', spread: 0.035 },
  US30: { digits: 1, tick: 0.1, contract: 1, min: 0.1, max: 100, step: 0.1, leverage: 100, yahoo: '^DJI', quote: 'USD', spread: 3 },
  US500: { digits: 2, tick: 0.01, contract: 1, min: 0.1, max: 100, step: 0.1, leverage: 100, yahoo: '^GSPC', quote: 'USD', spread: 0.6 },
  BTCUSD: { digits: 2, tick: 0.01, contract: 1, min: 0.01, max: 10, step: 0.01, leverage: 5, yahoo: 'BTC-USD', quote: 'USD', spread: 40 },
  // Also in the user's Tradepedia profile "MAYA | TALAL |" (XM naming).
  ETHUSD: { digits: 2, tick: 0.01, contract: 1, min: 0.01, max: 50, step: 0.01, leverage: 5, yahoo: 'ETH-USD', quote: 'USD', spread: 3 },
  XRPUSD: { digits: 4, tick: 0.0001, contract: 1000, min: 0.01, max: 50, step: 0.01, leverage: 5, yahoo: 'XRP-USD', quote: 'USD', spread: 0.004 },
  BRENTCash: { digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'BZ=F', quote: 'USD', spread: 0.05 },
  OILCash: { digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'CL=F', quote: 'USD', spread: 0.05 },
};

// Tradepedia-style names -> paper symbols (compared after stripping / . - and spaces).
const ALIASES = { XAUUSD: 'GOLD', XAGUSD: 'SILVER', DJ30: 'US30', DOW: 'US30', WALLSTREET30: 'US30', US30CASH: 'US30',
  SPX500: 'US500', SP500: 'US500', US500CASH: 'US500', BTC: 'BTCUSD', BITCOIN: 'BTCUSD', ETH: 'ETHUSD',
  BRENT: 'BRENTCash', UKOIL: 'BRENTCash', WTI: 'OILCash', USOIL: 'OILCash', OIL: 'OILCash' };

const normalize = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const BY_NORMALIZED = Object.fromEntries(Object.keys(INSTRUMENTS).map((k) => [normalize(k), k]));

function resolve(name) {
  const key = normalize(name);
  if (BY_NORMALIZED[key]) return { symbol: BY_NORMALIZED[key], confident: true };
  if (ALIASES[key]) return { symbol: ALIASES[key], confident: true };
  return { symbol: null, confident: false };
}

// Money (USD) per 1 lot for one tick, at the given price.
function tickValue(symbol, price) {
  const i = INSTRUMENTS[symbol];
  const perTickQuote = i.tick * i.contract;
  return i.quote === 'USD' ? perTickQuote : perTickQuote / price;
}

// Profit in USD of moving from `open` to `close`.
function pnl(symbol, direction, volume, open, close) {
  const i = INSTRUMENTS[symbol];
  const sign = direction === 'BUY' ? 1 : -1;
  const inQuote = (close - open) * sign * i.contract * volume;
  return i.quote === 'USD' ? inQuote : inQuote / close;
}

function marginPerLot(symbol, price) {
  const i = INSTRUMENTS[symbol];
  const notionalUsd = i.quote === 'USD' ? i.contract * price : i.contract; // USD-base pairs: contract is in USD
  return notionalUsd / i.leverage;
}

function spec(symbol, price) {
  const i = INSTRUMENTS[symbol];
  return { name: symbol, digits: i.digits, tick_size: i.tick, tick_value_loss: tickValue(symbol, price),
    contract_size: i.contract, volume_min: i.min, volume_max: i.max, volume_step: i.step,
    commission_per_lot: 0, slippage_ticks: 0 };
}

const round = (v, digits) => Number(Number(v).toFixed(digits));

module.exports = { INSTRUMENTS, ALIASES, normalize, resolve, tickValue, pnl, marginPerLot, spec, round };
