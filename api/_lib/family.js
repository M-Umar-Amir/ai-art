// Linked markets (user 17 Dec 2026: "try fewer trades open at once in the same direction on linked markets, like gold and silver
// together", then "dollar only"). Dollar V1, V2 and V3 hold at most ONE open trade per family in the same direction: their trades
// all ride the US dollar, and when that bet fails, gold + silver + Nasdaq lose together.
// Lab (ml-lab scripts/linked_cap_lab.js, 2 years, live rules incl. 10 pm close + news): deepest dip Dollar V1 -45.7 -> -31.5R
// picking, -29.0 -> -18.7R unseen (profit +161 -> +141R, +56 -> +38R); Dollar V2 better on both; Dollar V3 (old 1h) -33.5 -> -24.7R.
const BOTS = ['usd', 'usd2', 'usd4'];
const FAM = {};
const put = (f, ks) => ks.forEach((k) => { FAM[k] = f; });
put('metals', ['GOLD', 'SILVER', 'PLAT', 'COPPER']);
put('US stocks', ['SPX', 'DJI', 'NASDAQ', 'RUT', 'NVDA', 'AAPL', 'MSFT', 'AMZN', 'TSLA', 'GOOGL', 'META', 'AVGO', 'AMD', 'NFLX']);
put('European indices', ['DAX', 'SX5E', 'CAC', 'UKX', 'SMI']); put('Asian indices', ['NI225', 'HSI', 'ASX']);
put('oil', ['OIL', 'BRENT']); put('crypto', ['BTC', 'ETH', 'SOL']); put('yen crosses', ['EURJPY', 'GBPJPY']);
const sgn = (side) => (side === 'BUY' ? 1 : -1);
// [family, direction]: currency pairs count by which way they bet on the US dollar
function famOf(mk, side) {
  if (!mk) return null;
  if (FAM[mk]) return [FAM[mk], sgn(side)];
  if (mk === 'DXY' || /^USD/.test(mk)) return ['the US dollar', sgn(side)];
  if (/USD$/.test(mk)) return ['the US dollar', -sgn(side)];
  return [mk, sgn(side)];
}
const mkOf = (p) => (p && ((p.x && p.x.mk) || (p.own && p.own.mk))) || null;
// the reason a new trade must wait, or null
function blockWhy(b, positions, mk, side) {
  if (!BOTS.includes(b)) return null;
  const f = famOf(mk, side); if (!f) return null;
  const o = (positions || []).find((p) => { const g = famOf(mkOf(p), p.direction); return g && g[0] === f[0] && g[1] === f[1]; });
  return o ? `a ${o.direction.toLowerCase()} on ${o.market} is already open in the same family (${f[0]}): one trade per family and direction (linked-markets rule)` : null;
}
module.exports = { BOTS, FAM, famOf, blockWhy };
