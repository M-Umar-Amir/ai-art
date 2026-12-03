// Live prices and candles from Yahoo Finance's public chart endpoint (no key).
// Results are cached in Redis so page polling never hammers Yahoo.
const { INSTRUMENTS } = require('./instruments');
const { K, db } = require('./store');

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

// { bid, ask, mid, time: Date }
async function quote(symbol) {
  const inst = INSTRUMENTS[symbol];
  const data = await cached(K.px(symbol, 'q'), 20, async () => {
    const c = await fetchChart(inst.yahoo, '1d', '1d');
    return { price: c.price, time: c.time };
  });
  const half = inst.spread / 2;
  return { mid: data.price, bid: data.price - half, ask: data.price + half, time: new Date(data.time) };
}

// Hourly candles for the strategy scan (cached 10 min).
async function hourly(symbol) {
  return cached(K.px(symbol, 'h1'), 600, () => fetchChart(INSTRUMENTS[symbol].yahoo, '60m', '1mo'));
}

// 5-minute candles for stop-loss / take-profit checks (cached 2 min).
async function fiveMinute(symbol) {
  return cached(K.px(symbol, 'm5'), 120, () => fetchChart(INSTRUMENTS[symbol].yahoo, '5m', '5d'));
}

module.exports = { quote, hourly, fiveMinute, fetchChart };
