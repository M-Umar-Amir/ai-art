// TradingView links for a trade (13 Dec 2026, user: "for every trade details add its relevant tradeview link chart with
// correct timeframe"). TradeTV.link(symbol or market name, timeframe) -> { url, label } or null.
// XM's symbol names (GOLD, US100Cash, OILCash ...) and the bots' market names map to a TradingView chart of the same
// market; the timeframe (M5, M15, H1, H4, D1 ...) becomes TradingView's interval. Prices on TradingView come from its own
// feed (OANDA, the exchange ...), so they can differ a little from XM's.
(() => {
  const BY = {
    GOLD: 'OANDA:XAUUSD', XAUUSD: 'OANDA:XAUUSD', SILVER: 'OANDA:XAGUSD', XAGUSD: 'OANDA:XAGUSD', XPTUSD: 'OANDA:XPTUSD', HGCOP: 'COMEX:HG1!',
    OILCASH: 'TVC:USOIL', USOIL: 'TVC:USOIL', WTI: 'TVC:USOIL', BRENTCASH: 'TVC:UKOIL', UKOIL: 'TVC:UKOIL',
    US100CASH: 'OANDA:NAS100USD', US100: 'OANDA:NAS100USD', NAS100: 'OANDA:NAS100USD', US500CASH: 'OANDA:SPX500USD', US500: 'OANDA:SPX500USD',
    US30CASH: 'OANDA:US30USD', US30: 'OANDA:US30USD', US2000CASH: 'OANDA:US2000USD', GER40CASH: 'XETR:DAX', GER40: 'XETR:DAX', JP225CASH: 'OANDA:JP225USD',
    UK100CASH: 'OANDA:UK100GBP', EU50CASH: 'OANDA:EU50EUR', FRA40CASH: 'OANDA:FR40EUR', SWI20CASH: 'SIX:SMI', AUS200CASH: 'OANDA:AU200AUD', HK50CASH: 'OANDA:HK33HKD',
    USDX: 'TVC:DXY', DXY: 'TVC:DXY',
    BTCUSD: 'BITSTAMP:BTCUSD', ETHUSD: 'BITSTAMP:ETHUSD', XRPUSD: 'BITSTAMP:XRPUSD', SOLUSD: 'COINBASE:SOLUSD', LTCUSD: 'BITSTAMP:LTCUSD',
    NVIDIA: 'NASDAQ:NVDA', APPLE: 'NASDAQ:AAPL', MICROSOFT: 'NASDAQ:MSFT', AMAZON: 'NASDAQ:AMZN', TESLA: 'NASDAQ:TSLA', GOOGLE: 'NASDAQ:GOOGL',
    FACEBOOK: 'NASDAQ:META', BROADCOM: 'NASDAQ:AVGO', AMD: 'NASDAQ:AMD', AMD_TURBO: 'NASDAQ:AMD', NETFLIX: 'NASDAQ:NFLX',
  };
  // the bots' market names (Signals, alerts, version tables)
  const NAME = {
    'gold': 'GOLD', 'silver': 'SILVER', 'nasdaq 100': 'US100CASH', 'nasdaq': 'US100CASH', 'crude oil (wti)': 'OILCASH', 'oil': 'OILCASH', 'bitcoin': 'BTCUSD',
    's&p 500': 'US500CASH', 'dow jones': 'US30CASH', 'us dollar index': 'DXY', 'copper': 'HGCOP', 'ethereum': 'ETHUSD', 'nvidia': 'NVIDIA', 'apple': 'APPLE',
    'microsoft': 'MICROSOFT', 'amazon': 'AMAZON', 'german dax': 'GER40CASH', 'nikkei 225': 'JP225CASH', 'tesla': 'TESLA', 'alphabet': 'GOOGLE',
    'meta platforms': 'FACEBOOK', 'broadcom': 'BROADCOM', 'netflix': 'NETFLIX', 'russell 2000': 'US2000CASH', 'ftse 100': 'UK100CASH',
    'euro stoxx 50': 'EU50CASH', 'cac 40': 'FRA40CASH', 'swiss market index': 'SWI20CASH', 'australian asx 200': 'AUS200CASH', 'hang seng': 'HK50CASH',
    'brent crude oil': 'BRENTCASH', 'platinum': 'XPTUSD', 'solana': 'SOLUSD',
  };
  const TF = { M1: '1', M5: '5', M10: '10', M12: '12', M15: '15', M20: '20', M30: '30', H1: '60', H2: '120', H4: '240', D1: 'D', W1: 'W' };
  const TF_WORD = { M1: '1-minute', M5: '5-minute', M10: '10-minute', M12: '12-minute', M15: '15-minute', M20: '20-minute', M30: '30-minute', H1: '1-hour', H2: '2-hour', H4: '4-hour', D1: 'daily', W1: 'weekly' };
  const tfName = (tf) => (typeof tf === 'number' ? ({ 5: 'M5', 15: 'M15', 30: 'M30', 60: 'H1', 240: 'H4', 1440: 'D1' }[tf] || 'H1') : String(tf || 'H1').toUpperCase());
  function symOf(s) {
    const raw = String(s || '').trim();
    if (!raw) return null;
    const n = NAME[raw.toLowerCase()];
    if (n) return BY[n];
    const k = raw.toUpperCase().replace(/[#.]$/g, '').replace(/#/g, '');
    if (BY[k]) return BY[k];
    // a 6-letter currency pair (EURUSD, GBPJPY ...) or a "Euro / US Dollar" style name
    if (/^[A-Z]{6}$/.test(k)) return `FX:${k}`;
    const CUR = { 'EURO': 'EUR', 'US DOLLAR': 'USD', 'JAPANESE YEN': 'JPY', 'BRITISH POUND': 'GBP', 'AUSTRALIAN DOLLAR': 'AUD', 'NEW ZEALAND DOLLAR': 'NZD', 'CANADIAN DOLLAR': 'CAD', 'SWISS FRANC': 'CHF' };
    const parts = k.split('/').map((x) => x.trim());
    if (parts.length === 2) { const a = CUR[parts[0]] || (/^[A-Z]{3}$/.test(parts[0]) && parts[0]), b = CUR[parts[1]] || (/^[A-Z]{3}$/.test(parts[1]) && parts[1]); if (a && b) return `FX:${a}${b}`; }
    return null;
  }
  function link(symbol, tf, market) {
    const tv = symOf(symbol) || symOf(market);
    if (!tv) return null;
    const t = tfName(tf);
    return { url: `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tv)}&interval=${TF[t] || '60'}`, label: `Open on TradingView (${TF_WORD[t] || t} chart)`, symbol: tv, tf: t };
  }
  window.TradeTV = { link, symOf, TF, TF_WORD, tfName };
})();
