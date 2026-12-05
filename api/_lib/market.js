// Prices and candles.
//  - feed 'tp'   : Tradepedia's own XM candles on the signal's timeframe (any symbol Tradepedia
//                  sends, same prices its levels are drawn on). Used whenever a uid is known.
//  - feed 'yahoo': Yahoo Finance's public chart endpoint, for typed-in signals.
//  - feed 'tp-live': Tradepedia's live XM bid/ask (data/current), for typed-in signals on symbols
//                  Yahoo does not carry (most of Tradepedia's crypto). No history: one live point.
// Results are cached in Redis so page polling never hammers either source.
const I = require('./instruments');
const { K, db } = require('./store');
const tradepedia = require('./tradepedia');

const UA = 'Mozilla/5.0 (compatible; trade-desk/1.0)';

async function fetchChart(yahooSymbol, interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}`
    + `?interval=${interval}&range=${range}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${yahooSymbol}`);
  const json = await res.json();
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r) throw new Error(`price feed returned no data for ${yahooSymbol}`);
  const q = r.indicators.quote[0];
  const candles = (r.timestamp || []).map((t, i) => ({ t: t * 1000, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] }))
    .filter((c) => [c.o, c.h, c.l, c.c].every((v) => typeof v === 'number'));
  return { price: r.meta.regularMarketPrice, time: r.meta.regularMarketTime * 1000, candles };
}

async function cached(key, ttl, load) {
  const hit = await db().get(key);
  if (hit) return hit;
  const value = await load();
  await db().set(key, value, { ex: ttl });
  return value;
}

const yahooOf = (symbol) => {
  const i = I.INSTRUMENTS[symbol];
  if (!i) throw new Error(`${symbol}: unknown instrument`);
  if (i.yahoo) return i.yahoo;
  if (i.cls === 'fx') return `${symbol}=X`;
  throw new Error(`${symbol}: no public price feed (Tradepedia signals only)`);
};

// Tradepedia candles -> {t,o,h,l,c}; the last (forming) candle's close is the latest price.
function tpCandles(d) { return d.candles.map(([t, o, h, l, c]) => ({ t, o, h, l, c })); }
function tpQuoteTime(d) {
  const last = d.candles[d.candles.length - 1];
  return last ? Math.min(d.at, last[0] + d.tfSec * 1000) : 0;
}

// { bid, ask, mid, time: Date, feed }
async function quote(symbol, { uid } = {}) {
  const inst = I.INSTRUMENTS[symbol];
  if (!inst) throw new Error(`${symbol}: unknown instrument`);
  const half = inst.spread / 2;
  if (uid) {
    // XM's real bid/ask first: the prices MT5 trades at. Then the signal's candles, which are
    // XM *bid* prices (as MT5 charts are), so the ask is one full spread above them.
    const live = await liveQuote(symbol);
    if (live) return live;
    const d = await tradepedia.detail(uid);
    const last = d.candles[d.candles.length - 1];
    if (!last) throw new Error(`${symbol}: Tradepedia returned no candles`);
    return { mid: last[4] + half, bid: last[4], ask: last[4] + 2 * half, time: new Date(tpQuoteTime(d)), feed: 'tp' };
  }
  try {
    const data = await cached(K.px(symbol, 'q'), 20, async () => {
      const c = await fetchChart(yahooOf(symbol), '1d', '1d');
      return { price: c.price, time: c.time };
    });
    return { mid: data.price, bid: data.price - half, ask: data.price + half, time: new Date(data.time), feed: 'yahoo' };
  } catch (err) {
    const live = await liveQuote(symbol);
    if (!live) throw err;
    return live;
  }
}

// Tradepedia's live XM price for a symbol, or null if it has none. Each reading also keeps the
// symbol's spread in step with XM's real one: crypto runs ~1.7% of the price, where the paper
// account used to assume 0.12%, so trades that looked profitable on paper lost on MT5.
async function liveQuote(symbol) {
  if (!tradepedia.configured()) return null;
  const q = await tradepedia.currentPrice(symbol).catch(() => null);
  if (!q || !(q.bid > 0) || !(q.ask >= q.bid)) return null;
  await learnSpread(symbol, q.ask - q.bid).catch(() => {});
  return { mid: (q.bid + q.ask) / 2, bid: q.bid, ask: q.ask, time: new Date(), feed: 'tp-live' };
}

// Stored with the run-time instrument specs (registry.js reloads them from 'inst:dyn'); only
// when the spread moved by a fifth or more, so a steady market costs no writes.
async function learnSpread(symbol, spread) {
  const s = I.INSTRUMENTS[symbol];
  if (!s || I.isStatic(symbol) || !(spread > 0)) return;
  if (s.spread > 0 && Math.abs(spread - s.spread) / s.spread < 0.2) return;
  const spec = { ...s, spread: Number(spread.toPrecision(4)) };
  I.register(symbol, spec);
  await db().hset('inst:dyn', { [symbol]: spec });
}

// Hourly candles for the stand-in strategy scan (cached 10 min).
async function hourly(symbol) {
  return cached(K.px(symbol, 'h1'), 600, () => fetchChart(yahooOf(symbol), '60m', '1mo'));
}

// 5-minute candles for stop-loss / take-profit checks (cached 2 min).
async function fiveMinute(symbol) {
  return cached(K.px(symbol, 'm5'), 120, () => fetchChart(yahooOf(symbol), '5m', '5d'));
}

// Candles for stop checks and charts: { candles, tfSec, feed, raw? }.
async function candles(symbol, { uid, interval } = {}) {
  if (uid) {
    const d = await tradepedia.detail(uid);
    return { candles: tpCandles(d), tfSec: d.tfSec, tf: d.tf, feed: 'tp', raw: d.raw, description: d.description };
  }
  try {
    if (interval === '60m') { const h = await hourly(symbol); return { candles: h.candles, tfSec: 3600, tf: 'H1', feed: 'yahoo' }; }
    const m = await fiveMinute(symbol);
    return { candles: m.candles, tfSec: 300, tf: 'M5', feed: 'yahoo' };
  } catch (err) {
    // No Yahoo feed: the live price as one point, so stop and target checks still run at each poll
    // (a touch between two polls that reverses is missed). The spread is already in bid/ask.
    const q = await liveQuote(symbol);
    if (!q) throw err;
    const v = q.mid;
    return { candles: [{ t: q.time.getTime(), o: v, h: v, l: v, c: v }], tfSec: 300, tf: 'live', feed: 'tp-live' };
  }
}

// USD per unit of a currency (Yahoo, cached 15 min). Used for crosses like EURGBP or ETHEUR.
async function usdRate(cur) {
  if (cur === 'USD') return 1;
  const ticker = cur === 'BTC' ? 'BTC-USD' : cur === 'ETH' ? 'ETH-USD' : `${cur}USD=X`;
  const v = await cached(`px:fx:${cur}`, 900, async () => ({ price: (await fetchChart(ticker, '1d', '1d')).price }));
  return v.price;
}

module.exports = { quote, liveQuote, hourly, fiveMinute, candles, fetchChart, usdRate, tpQuoteTime };
