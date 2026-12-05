// Paper-broker contract specs, modelled on a retail MT5 account (XM naming).
//
// Two kinds of instrument:
//  - STATIC: the hand-checked list below (also used for typed-in signals).
//  - DYNAMIC: anything else Tradepedia sends. Its class and digits come from
//    Tradepedia's own symbol catalogue (XM names), so a new signal profile
//    works without code changes. Dynamic specs are cached in Redis (inst:dyn).
//
// Prices: Tradepedia signals use XM's own candles (feed 'tp', see market.js);
// typed-in signals use Yahoo Finance. The spread is simulated around the mid.
const FX = { cls: 'fx', digits: 5, tick: 0.00001, contract: 100000, min: 0.01, max: 50, step: 0.01, leverage: 100 };
const JPY = { ...FX, digits: 3, tick: 0.001 };
const CRYPTO = { cls: 'crypto', min: 0.01, max: 1000, step: 0.01, leverage: 5, quote: 'USD' };

const STATIC = {
  EURUSD: { ...FX, yahoo: 'EURUSD=X', base: 'EUR', quote: 'USD', spread: 0.00016 },
  GBPUSD: { ...FX, yahoo: 'GBPUSD=X', base: 'GBP', quote: 'USD', spread: 0.0002 },
  AUDUSD: { ...FX, yahoo: 'AUDUSD=X', base: 'AUD', quote: 'USD', spread: 0.00018 },
  NZDUSD: { ...FX, yahoo: 'NZDUSD=X', base: 'NZD', quote: 'USD', spread: 0.0002 },
  USDJPY: { ...JPY, yahoo: 'JPY=X', base: 'USD', quote: 'JPY', spread: 0.018 },
  USDCAD: { ...FX, yahoo: 'CAD=X', base: 'USD', quote: 'CAD', spread: 0.0002 },
  USDCHF: { ...FX, yahoo: 'CHF=X', base: 'USD', quote: 'CHF', spread: 0.0002 },
  GOLD: { cls: 'metal', digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'GC=F', quote: 'USD', spread: 0.35 },
  SILVER: { cls: 'metal', digits: 3, tick: 0.001, contract: 5000, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'SI=F', quote: 'USD', spread: 0.035 },
  US30: { cls: 'index', digits: 1, tick: 0.1, contract: 1, min: 0.1, max: 100, step: 0.1, leverage: 100, yahoo: '^DJI', quote: 'USD', spread: 3 },
  US500: { cls: 'index', digits: 2, tick: 0.01, contract: 1, min: 0.1, max: 100, step: 0.1, leverage: 100, yahoo: '^GSPC', quote: 'USD', spread: 0.6 },
  BTCUSD: { ...CRYPTO, digits: 2, tick: 0.01, contract: 1, max: 10, yahoo: 'BTC-USD', spread: 40 },
  ETHUSD: { ...CRYPTO, digits: 2, tick: 0.01, contract: 1, max: 50, yahoo: 'ETH-USD', spread: 3 },
  XRPUSD: { ...CRYPTO, digits: 4, tick: 0.0001, contract: 1000, max: 50, yahoo: 'XRP-USD', spread: 0.004 },
  BRENTCash: { cls: 'energy', digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'BZ=F', quote: 'USD', spread: 0.05 },
  OILCash: { cls: 'energy', digits: 2, tick: 0.01, contract: 100, min: 0.01, max: 50, step: 0.01, leverage: 100, yahoo: 'CL=F', quote: 'USD', spread: 0.05 },
};

// Live registry: static + dynamic specs registered at run time.
const INSTRUMENTS = { ...STATIC };

// Tradepedia-style names -> paper symbols (compared after stripping / . - and spaces).
const ALIASES = { XAUUSD: 'GOLD', XAGUSD: 'SILVER', DJ30: 'US30', DOW: 'US30', WALLSTREET30: 'US30', US30CASH: 'US30',
  SPX500: 'US500', SP500: 'US500', US500CASH: 'US500', BTC: 'BTCUSD', BITCOIN: 'BTCUSD', ETH: 'ETHUSD',
  BRENT: 'BRENTCash', UKOIL: 'BRENTCash', WTI: 'OILCash', USOIL: 'OILCash', OIL: 'OILCash', USOUSD: 'OILCash' };

const normalize = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const byNormalized = () => Object.fromEntries(Object.keys(INSTRUMENTS).map((k) => [normalize(k), k]));

function resolve(name) {
  const key = normalize(name);
  const known = byNormalized();
  if (known[key]) return { symbol: known[key], confident: true };
  if (ALIASES[key]) return { symbol: ALIASES[key], confident: true };
  return { symbol: null, confident: false };
}

// ---- dynamic specs ------------------------------------------------------------
const FIAT = ['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'CAD', 'AUD', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'HUF', 'CZK',
  'TRY', 'ZAR', 'MXN', 'SGD', 'HKD', 'CNH', 'ILS', 'RUB', 'THB'];
const CRYPTO_QUOTES = ['USDT', 'USD', 'EUR', 'GBP', 'JPY', 'BTC', 'ETH'];
const INDEX_QUOTE = [[/^(GER|DE|EU|FRA|ESP|ITA|NETH|EUSTX)/i, 'EUR'], [/^(UK|FTSE)/i, 'GBP'], [/^(JP|NIK)/i, 'JPY'],
  [/^(AUS)/i, 'AUD'], [/^(SWI|CH20)/i, 'CHF'], [/^(HK)/i, 'HKD'], [/^(CA60|CAN)/i, 'CAD']];

const pow10 = (x) => Math.pow(10, Math.max(0, Math.round(Math.log10(x))));
const decimalsOf = (tick) => Math.max(0, Math.round(-Math.log10(tick)));

// Build a paper spec from Tradepedia's catalogue entry and a reference price.
// cat: { category: '2.Cryptocurrencies/CFD', digits } ; ref: a recent price.
function buildSpec(name, cat, ref) {
  const root = String(cat && cat.category || '').split('/')[0];
  const digits = Number.isFinite(cat && cat.digits) ? cat.digits : (ref ? Math.max(2, 4 - Math.floor(Math.log10(ref))) : 2);
  const tick = Number((1 / Math.pow(10, digits)).toFixed(digits));
  const up = String(name).toUpperCase();
  const base = { digits, tick, min: 0.01, max: 100, step: 0.01 };
  if (/^1\./.test(root)) {
    const b = up.slice(0, 3), q = up.slice(3, 6);
    if (!FIAT.includes(b) || !FIAT.includes(q)) return null;
    return { ...base, cls: 'fx', contract: 100000, max: 50, leverage: 100, base: b, quote: q, spread: 15 * tick };
  }
  if (!(ref > 0)) return null;                          // everything below sizes the lot by price
  if (/^2\./.test(root)) {
    const q = CRYPTO_QUOTES.find((c) => up.endsWith(c) && up.length > c.length) || 'USD';
    return { ...base, cls: 'crypto', contract: pow10(1000 / ref), max: 1000, leverage: 5,
      base: up.slice(0, up.length - q.length), quote: q === 'USDT' ? 'USD' : q, spread: round(ref * 0.0012, digits) || tick };
  }
  if (/^3\./.test(root)) {
    const q = (INDEX_QUOTE.find(([re]) => re.test(name)) || [null, 'USD'])[1];
    return { ...base, cls: 'index', contract: pow10(10000 / ref), leverage: 50, quote: q, spread: round(ref * 0.0002, digits) || tick };
  }
  if (/^4\./.test(root)) {
    const metal = /GOLD|SILVER|PALL|PLAT|XAU|XAG|XPT|XPD/.test(up);
    return { ...base, cls: metal ? 'metal' : 'energy', contract: pow10(100000 / ref), leverage: 50, quote: 'USD',
      spread: round(ref * 0.0003, digits) || tick };
  }
  if (/^5\./.test(root) || /^Stocks/i.test(root)) {
    const sub = String(cat.category).split('/')[1] || '';
    const q = /US/.test(sub) ? 'USD' : /German|France|Spain|Ital|Nether|Belg|Fin|Austr|Portug|Ireland/i.test(sub) ? 'EUR' : null;
    if (!q) return null;                                 // UK pence and others: not modelled
    return { ...base, cls: 'equity', contract: 1, max: 1000, leverage: 5, quote: q, spread: round(ref * 0.0005, digits) || tick };
  }
  return null;
}

function register(symbol, spec) { INSTRUMENTS[symbol] = spec; return spec; }
const isStatic = (symbol) => Object.prototype.hasOwnProperty.call(STATIC, symbol);

// ---- currency conversion -------------------------------------------------------
// USD value of one unit of a currency; filled by market.prepareRates().
const RATES = { USD: 1 };
function setRate(cur, usd) { if (usd > 0) RATES[cur] = usd; }

// Convert an amount in the instrument's quote currency to USD at `price`.
function toUsd(i, amountInQuote, price) {
  if (i.quote === 'USD') return amountInQuote;
  if (i.base === 'USD') return amountInQuote / price;
  const r = RATES[i.quote];
  if (!(r > 0)) throw new Error(`no ${i.quote}→USD rate yet`);
  return amountInQuote * r;
}

// Money (USD) per 1 lot for one tick, at the given price.
function tickValue(symbol, price) {
  const i = INSTRUMENTS[symbol];
  return toUsd(i, i.tick * i.contract, price);
}

// Profit in USD of moving from `open` to `close`.
function pnl(symbol, direction, volume, open, close) {
  const i = INSTRUMENTS[symbol];
  const sign = direction === 'BUY' ? 1 : -1;
  return toUsd(i, (close - open) * sign * i.contract * volume, close);
}

function marginPerLot(symbol, price) {
  const i = INSTRUMENTS[symbol];
  const notionalUsd = i.base === 'USD' ? i.contract : toUsd(i, i.contract * price, price);
  return notionalUsd / i.leverage;
}

function spec(symbol, price) {
  const i = INSTRUMENTS[symbol];
  return { name: symbol, digits: i.digits, tick_size: i.tick, tick_value_loss: tickValue(symbol, price),
    contract_size: i.contract, volume_min: i.min, volume_max: i.max, volume_step: i.step,
    commission_per_lot: 0, slippage_ticks: 0 };
}

function round(v, digits) { return Number(Number(v).toFixed(digits)); }

module.exports = { INSTRUMENTS, STATIC, ALIASES, RATES, normalize, resolve, buildSpec, register, isStatic, setRate,
  toUsd, tickValue, pnl, marginPerLot, spec, round, decimalsOf };
