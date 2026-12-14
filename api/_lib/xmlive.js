// XM's live prices for the five main markets (14 Dec; user chose "option 3": Tradepedia's XM price feed, live now).
// Yahoo's gold, silver, Nasdaq and oil futures arrive about 10 minutes late, so the chart readers waited 15 minutes
// after each candle closed (ownsignals.SETTLE_MS) and entered at a 10-minute-old price. Now:
//   sample()  every check (each ~2 minutes, TradingView webhook): one Tradepedia data/current call for the five
//             markets; XM's mid price is kept per market for about 10 hours (Redis list xm:live:<market>).
//   patch()   inside ownsignals.load: the gap between XM and Yahoo (median over the last complete Yahoo hourly bars)
//             puts XM's prices on Yahoo's scale, so the stops, targets and exits the bots draw on Yahoo stay
//             consistent. Then: the hourly bar that just closed is finished with XM's prices (high, low, close), the
//             live price is XM's now, and px.xmReady says that candles ending then may be judged at once (2 minutes
//             after the close instead of 15). No XM prices, or no gap yet: nothing changes (the 15-minute wait).
const HOUR = 3600000, MIN = 60000;
const KEEP = 320;                     // samples per market (~10 h at one per 2 minutes)
const NEAR = 4 * MIN;                 // a sample counts for a moment if it is this close to it
const MAX_LATE = 13 * MIN;            // after this Yahoo's own bar is complete enough: no patch needed
const SYMBOLS = { GOLD: 'GOLD', SILVER: 'SILVER', NASDAQ: 'US100Cash', OIL: 'OILCash', BTC: 'BTCUSD' };
const key = (mk) => `xm:live:${mk}`;

const db = () => require('./store').db();

// one call for the five markets; returns { mk: mid } and stores the samples
async function sample({ nowMs = Date.now(), prices } = {}) {
  const tp = require('./tradepedia');
  const got = prices || (await tp.currentPrices(Object.values(SYMBOLS)));
  const out = {};
  await Promise.all(Object.entries(SYMBOLS).map(async ([mk, sym]) => {
    const q = got && got[sym];
    if (!q || !(q.bid > 0) || !(q.ask > 0)) return;
    const mid = (q.bid + q.ask) / 2;
    out[mk] = mid;
    await db().lpush(key(mk), [nowMs, mid]);
    await db().ltrim(key(mk), 0, KEEP - 1);
  }));
  return out;
}

async function read(mks) {
  const lists = await Promise.all(mks.map((mk) => db().lrange(key(mk), 0, KEEP - 1).catch(() => [])));
  const out = {};
  mks.forEach((mk, i) => {
    const s = (lists[i] || []).map((x) => (typeof x === 'string' ? JSON.parse(x) : x)).filter((x) => Array.isArray(x) && x[1] > 0);
    out[mk] = s.sort((a, b) => a[0] - b[0]);
  });
  return out;
}

// the sample nearest to t (within NEAR), or null
function at(samples, t) {
  let best = null;
  for (const s of samples) if (Math.abs(s[0] - t) <= NEAR && (!best || Math.abs(s[0] - t) < Math.abs(best[0] - t))) best = s;
  return best;
}
// the first sample at or after t (within NEAR): the price when the candle had closed
function after(samples, t) {
  for (const s of samples) if (s[0] >= t - 30000 && s[0] <= t + NEAR) return s;
  return null;
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

// XM minus Yahoo, from the hourly bars Yahoo had long finished (closed MAX_LATE or more ago)
function gapOf(hourly, samples, nowMs) {
  const g = [];
  for (let i = hourly.length - 1; i >= 0 && g.length < 5; i--) {
    const end = hourly[i][0] + HOUR;
    if (nowMs - end < MAX_LATE + 2 * MIN) continue;
    if (nowMs - end > 10 * HOUR) break;
    const s = at(samples, end);
    if (s) g.push(s[1] - hourly[i][4]);
  }
  return g.length >= 2 ? median(g) : null;
}

// px from ownsignals.load ({ mk: { hourly, five, price, off } }), changed in place for the five markets
function apply(px, samplesBy, nowMs) {
  const done = {};
  for (const mk of Object.keys(SYMBOLS)) {
    const d = px && px[mk], S = samplesBy[mk] || [];
    if (!d || !d.hourly || !d.hourly.length || S.length < 3 || (d.off || 0) !== 0) continue;
    const gap = gapOf(d.hourly, S, nowMs);
    if (gap == null) continue;
    const last = S[S.length - 1];
    if (nowMs - last[0] <= NEAR) d.price = last[1] - gap;            // the live price on Yahoo's scale
    const endNow = Math.floor(nowMs / HOUR) * HOUR, start = endNow - HOUR;   // the hourly bar that closed last
    if (nowMs - endNow >= MAX_LATE) { done[mk] = { gap: +gap.toFixed(5) }; continue; }   // Yahoo has it by now
    const c = after(S, endNow);
    if (!c || c[0] > nowMs) continue;                                // no XM price at the close yet: wait as before
    const inBar = S.filter((s) => s[0] >= start && s[0] <= c[0]).map((s) => s[1] - gap);
    const close = c[1] - gap;
    let k = d.hourly.findIndex((b) => b[0] === start);
    if (k < 0) {                                                     // Yahoo has no bar yet: XM's own
      if (!inBar.length) continue;
      d.hourly.push([start, inBar[0], Math.max(...inBar, close), Math.min(...inBar, close), close]);
      k = d.hourly.length - 1;
    } else {
      const b = d.hourly[k];
      d.hourly[k] = [b[0], b[1], Math.max(b[2], close, ...inBar), Math.min(b[3], close, ...inBar), close];
    }
    d.hourly = d.hourly.slice(0, k + 1);                             // nothing after the bar that just closed
    d.xmReady = endNow;                                             // candles ending at or before this may be judged now
    done[mk] = { gap: +gap.toFixed(5), close: +close.toFixed(5), at: new Date(c[0]).toISOString() };
  }
  return done;
}

async function patch(px, nowMs = Date.now()) {
  try {
    const mks = Object.keys(SYMBOLS).filter((mk) => px && px[mk]);
    if (!mks.length) return {};
    return apply(px, await read(mks), nowMs);
  } catch (e) { return { error: e.message }; }
}

// may this candle be judged now? Yahoo's 15-minute wait, or at once when XM finished it
function ready(cand, d, nowMs, settleMs) {
  if (!cand) return false;
  if (nowMs - cand.t >= settleMs) return true;
  return !!(d && d.xmReady && cand.t <= d.xmReady && nowMs >= cand.t);
}

module.exports = { SYMBOLS, sample, read, patch, apply, gapOf, ready, key };
