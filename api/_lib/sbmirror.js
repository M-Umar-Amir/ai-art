// Superbot mirror for the MT5 Expert Advisor SuperbotMirror.mq5 (19 Dec 2026, user: "make an EA of the Superbot" for the
// IC Markets demo on the user's VPS). Read-only: the Superbot keeps deciding on the server (versions.js, bot key 'sb');
// the EA copies what it holds. POST /api/trade?op=sb-mirror with the agent token. Three Redis reads, no writes.
//
// Reply, plain lines (the EA needs no JSON parser), prices are XM's:
//   OK|<server unix>|<superbot balance>
//   POS|<id>|<market key>|<BUY/SELL>|<entry>|<stop>|<volume left 0..1>|<risk % at open>|<opened unix>|<part C/A/P>
//   PEND|<id>|<market key>|<BUY/SELL>|<limit>|<stop>|<risk %>|<candle open unix>|<candle close price>|<until unix>
// The EA sizes from the risk % on its own account and moves its stops by the same distance the Superbot moves its own
// (each price shifted by the gap between XM's and the broker's price, measured when the trade or order started).
const { db } = require('./store');

const BAL = 'xv:sb:balance', POS = 'xv:sb:pos', PEND = 'xv:sb:pend';
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const unix = (iso) => Math.floor(Date.parse(iso) / 1000) || 0;
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const clean = (s) => String(s == null ? '' : s).replace(/[|\r\n]/g, ' ');

function lines(balance, posHash, pend, nowMs) {
  const bal = n(balance);
  const out = [`OK|${Math.floor(nowMs / 1000)}|${bal}`];
  for (const raw of Object.values(posHash || {})) {
    let p; try { p = parse(raw); } catch (e) { continue; }
    if (!p || !p.id || !p.x || !p.x.mk) continue;
    const left = p.vol0 > 0 ? Math.min(1, Math.max(0, n(p.volume) / n(p.vol0))) : 1;
    // the risk it was opened with, as a share of the balance then (closed trades since change the balance only a little)
    const riskPct = bal > 0 ? (n(p.risk0 || p.risk_amount) / bal) * 100 : 0;
    out.push(['POS', clean(p.id), clean(p.x.mk), String(p.direction).toUpperCase(), n(p.entry), n(p.sl), +left.toFixed(4),
      +riskPct.toFixed(3), unix(p.opened_at), clean(p.sbPart || '')].join('|'));
  }
  for (const [id, o] of Object.entries(pend || {})) {
    if (!o || !o.mk || !(n(o.until) > nowMs)) continue;
    out.push(['PEND', clean(id), clean(o.mk), String(o.side).toUpperCase(), n(o.limit), n(o.stop), n(o.risk),
      Math.floor(n(o.t) / 1000), n(o.c), Math.floor(n(o.until) / 1000)].join('|'));
  }
  return out;
}

async function reply(nowMs = Date.now()) {
  const r = db();
  const [balance, posHash, pend] = await Promise.all([r.get(BAL), r.hgetall(POS), r.get(PEND)]);
  return lines(balance, posHash, parse(pend), nowMs).join('\n') + '\n';
}

module.exports = { lines, reply };
