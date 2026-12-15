// XM's live spread per symbol (user 15 Dec: "make the website trade prices reflective with respect to XM spread ... all
// trades"): one Tradepedia data/current call (XM's bid and ask, prices only) for every symbol a run may open or close.
// Kept in this process for a minute, so the experiment bots and the versions share one call per check.
// A buy opens at XM's ask (the price plus the live spread) and a sell closes at XM's ask, so both pay XM's real spread.
const KEEP_MS = 60000;
let memo = { at: 0, map: {} };

async function load(symbols, { nowMs = Date.now(), fetchPrices } = {}) {
  const want = [...new Set((symbols || []).filter((s) => typeof s === 'string' && s))];
  if (nowMs - memo.at > KEEP_MS || nowMs < memo.at) memo = { at: nowMs, map: {}, tried: new Set() };
  const tp = require('./tradepedia');
  if (!fetchPrices && !(tp.configured && tp.configured())) return {};     // tests and local runs: no feed
  const missing = want.filter((s) => !(s in memo.map) && !memo.tried.has(s));
  if (missing.length) {
    missing.forEach((s) => memo.tried.add(s));
    try {
      const got = await (fetchPrices || tp.currentPrices)(missing);
      for (const s of missing) { const q = got && got[s]; if (q && q.bid > 0 && q.ask >= q.bid) memo.map[s] = Number((q.ask - q.bid).toPrecision(8)); }
    } catch (e) { /* no live spread: the trade keeps its tested one */ }
  }
  return Object.fromEntries(want.filter((s) => memo.map[s] != null).map((s) => [s, memo.map[s]]));
}
// a sell pays the spread when it closes: give its open copy the live one (a buy paid it when it opened)
function refreshSells(positions, live) {
  for (const p of positions || []) if (p.direction === 'SELL' && live && live[p.symbol] != null) p.spread = live[p.symbol];
}
const reset = () => { memo = { at: 0, map: {} }; };
module.exports = { load, refreshSells, reset, KEEP_MS };
