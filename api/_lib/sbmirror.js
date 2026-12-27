// Superbot mirror for the MT5 Expert Advisor SuperbotMirror.mq5 (19 Dec 2026, user: "make an EA of the Superbot" for the
// IC Markets demo on the user's VPS). Since 2.00 (22 Dec) the EA also runs the 4th bot by itself. Read-only: the Superbot keeps deciding on the server (versions.js, bot key 'sb');
// the EA copies what it holds. POST /api/trade?op=sb-mirror with the agent token. Three Redis reads, no writes.
//
// Reply, plain lines (the EA needs no JSON parser), prices are XM's:
//   OK|<server unix>|<superbot balance>
//   POS|<id>|<market key>|<BUY/SELL>|<entry>|<stop>|<volume left 0..1>|<risk % at open>|<opened unix>|<part C/A/P>
//   PEND|<id>|<market key>|<BUY/SELL>|<limit>|<stop>|<risk %>|<candle open unix>|<candle close price>|<until unix>
// The EA sizes from the risk % on its own account and moves its stops by the same distance the Superbot moves its own
// (each price shifted by the gap between XM's and the broker's price, measured when the trade or order started).
//
// 20 Dec 2026 (user: "sync so mt5 trades show to superbot as well"): the EA may send what IT holds in the same request,
// body {"rep": "<plain lines>"} (SuperbotMirror.mq5 1.04+; only when something changed, else every 5 min). One Redis SET, no
// read: the Superbot tab shows it next to the Superbot's own trades; the Superbot's records are never changed by it.
//   ACC|<ea version>|<login>|<server>|<currency>|<balance>|<equity>|<free margin>|<leverage>|<status>
//   POS|<ticket>|<superbot id>|<symbol>|<BUY/SELL>|<lots>|<open price>|<stop>|<p/l incl. swap>|<opened unix>
//   ORD|<ticket>|<superbot id>|<symbol>|<BUY/SELL>|<lots>|<limit>|<stop>|<placed unix>
//   DEAL|<deal>|<position>|<superbot id>|<symbol>|<BUY/SELL>|<lots>|<open price>|<close price>|<p/l incl. swap+fees>|<closed unix>|<sl/tp/ea/manual/stopout>
//   SKIP|<superbot id>|<why>|<unix>
const { db } = require('./store');

const BAL = 'xv:sb:balance', POS = 'xv:sb:pos', PEND = 'xv:sb:pend', MT5 = 'xv:sb:mt5', NEAR = 'xv:sbn:pos';
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
const unix = (iso) => Math.floor(Date.parse(iso) / 1000) || 0;
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const clean = (s) => String(s == null ? '' : s).replace(/[|\r\n]/g, ' ');

// 22 Dec 2026 (user: "index walein na lein mt5 ke liye"): stock-index trades are not sent to MT5 (the smallest lot risks ~$15 on
// the $1,000 demo). Superbot and near misses alike; the site's own records still take them. Indices on MT5 come only from the EA's own 4th bot (22 Dec). The US dollar index is still sent.
const { ALL } = require('./ownsignals');
const noMt5 = (mk) => !!ALL[mk] && ALL[mk].group === 'index' && mk !== 'DXY';

function lines(balance, posHash, pend, nowMs, indices = false) {
  const bal = n(balance);
  const out = [`OK|${Math.floor(nowMs / 1000)}|${bal}`];
  for (const raw of Object.values(posHash || {})) {
    let p; try { p = parse(raw); } catch (e) { continue; }
    if (!p || !p.id || !p.x || !p.x.mk || (!indices && noMt5(p.x.mk))) continue;
    const left = p.vol0 > 0 ? Math.min(1, Math.max(0, n(p.volume) / n(p.vol0))) : 1;
    // the risk it was opened with, as a share of the balance then (closed trades since change the balance only a little)
    const riskPct = bal > 0 ? (n(p.risk0 || p.risk_amount) / bal) * 100 : 0;
    out.push(['POS', clean(p.id), clean(p.x.mk), String(p.direction).toUpperCase(), n(p.entry), n(p.sl), +left.toFixed(4),
      +riskPct.toFixed(3), unix(p.opened_at), clean(p.sbPart || '')].join('|'));
  }
  for (const [id, o] of Object.entries(pend || {})) {
    if (!o || !o.mk || noMt5(o.mk) || !(n(o.until) > nowMs)) continue;
    out.push(['PEND', clean(id), clean(o.mk), String(o.side).toUpperCase(), n(o.limit), n(o.stop), n(o.risk),
      Math.floor(n(o.t) / 1000), n(o.c), Math.floor(n(o.until) / 1000)].join('|'));
  }
  return out;
}

// 21 Dec: the hidden near-miss account (versions.js 'sbn') rides along as part 'N'. Its risk % is worked out on the EA's own
// balance (the last report) with 2% headroom, so the EA's sizing lands on the smallest lot as the paper account did.
// XM's real lot rules per market (read from the XM account's MT5 on 21 Dec: xmspec.json). The EA sizes risk % of its balance
// over the stop, rounded down to the lot step; 1.3x the smallest lot's risk lands on that lot (or a hair above where the step
// is finer than the minimum, e.g. gold 0.013) even if the price moved a little before the EA copied it.
const XM = require('./xmspec.json');
function riskN(p, eaBal) {
  const sp = XM[p.x.mk], dist = Math.abs(n(p.entry) - n(p.sl));
  if (sp && sp.ts > 0 && sp.tv > 0 && dist > 0) return (1.3 * sp.min * (dist / sp.ts) * sp.tv / eaBal) * 100;
  return (n(p.risk0 || p.risk_amount) / eaBal) * 100 * 1.02;
}
function nearLines(posHash, mt5) {
  const eaBal = n(mt5 && mt5.acct && mt5.acct.balance);
  if (!(eaBal > 0)) return [];
  const out = [];
  for (const raw of Object.values(posHash || {})) {
    let p; try { p = parse(raw); } catch (e) { continue; }
    if (!p || !p.id || !p.x || !p.x.mk || noMt5(p.x.mk)) continue;
    const left = p.vol0 > 0 ? Math.min(1, Math.max(0, n(p.volume) / n(p.vol0))) : 1;
    out.push(['POS', clean(p.id), clean(p.x.mk), String(p.direction).toUpperCase(), n(p.entry), n(p.sl), +left.toFixed(4),
      +riskN(p, eaBal).toFixed(3), unix(p.opened_at), 'N'].join('|'));
  }
  return out;
}

// 22 Dec: high-impact news times for the EA's 4th bot (no new flip / dip / big-candle trade within an hour of one):
//   NEWS|<currency>|<unix>   (EA 1.04 ignores these lines)
const NEWS_CUR = new Set(['USD', 'EUR', 'GBP', 'JPY']);
function newsLines(events, nowMs) {
  const k = new Set((events || []).filter((e) => e && NEWS_CUR.has(e.cur) && e.t > nowMs - 2 * 3600e3 && e.t < nowMs + 72 * 3600e3).map((e) => `NEWS|${e.cur}|${Math.floor(e.t / 1000)}`));
  return [...k].slice(0, 80);
}

// 26 Dec 2026 (user: "ea sirf a+ v2 based on 2000 wallet"): APlusV2.mq5 asks with body {"bot":"apv2"} and gets only Chart reader
// A+ V2's open trades, stock indices included (the EA has its own CopyIndices switch and smallest-lot limit). The first line
// names the bot (OK|unix|balance|apv2), so the EA never takes another bot's list. Its report is kept apart, under MT5AP.
const MT5AP = 'xv:apv2:mt5';
async function replyAp(nowMs = Date.now()) {
  const [balance, posHash] = await Promise.all([db().get('xv:apv2:balance'), db().hgetall('xv:apv2:pos')]);
  // 27 Dec: trades from the user's TradingView alerts (tv: true) stay on the website
  const L = lines(balance, Object.fromEntries(Object.entries(posHash || {}).filter(([, v]) => !(parse(v) || {}).tv)), {}, nowMs, true);
  return [`${L[0]}|apv2`, ...L.slice(1)].join('\n') + '\n';
}

async function reply(nowMs = Date.now()) {
  const r = db();
  const events = await require('./assistant').calendar(nowMs).catch(() => []);
  const [balance, posHash, pend, nearHash, mt5] = await Promise.all([r.get(BAL), r.hgetall(POS), r.get(PEND), r.hgetall(NEAR), r.get(MT5)]);
  return [...lines(balance, posHash, parse(pend), nowMs), ...nearLines(nearHash, parse(mt5)), ...newsLines(events, nowMs)].join('\n') + '\n';
}

// the Superbot market key from an id (near misses: sbn-GOLD-H1-<t>-x): sb-GOLD-H1-<t>, sb-ta-GOLD-H1-<t>, sb-P-NFLX-<t>, sb-pb-BTC-<t>
const mkOf = (id) => { const a = String(id || '').split('-'); return (a[1] === 'P' || a[1] === 'pb' || a[1] === 'ta' ? a[2] : a[1]) || ''; };
const txt = (v, max = 40) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, max);
const iso = (u) => (n(u) > 0 ? new Date(n(u) * 1000).toISOString() : null);
const SIDES = new Set(['BUY', 'SELL']);
function parseReport(rep, nowMs = Date.now()) {
  const out = { at: new Date(nowMs).toISOString(), acct: null, pos: [], ord: [], deals: [], skips: [] };
  for (const line of String(rep || '').slice(0, 64000).split(/\r?\n/)) {
    const f = line.split('|');
    if (f[0] === 'ACC' && f.length >= 10) out.acct = { ver: txt(f[1], 10), login: txt(f[2], 20), server: txt(f[3]), ccy: txt(f[4], 6), balance: n(f[5]), equity: n(f[6]), free: n(f[7]), leverage: n(f[8]), status: txt(f[9], 120) };
    else if (f[0] === 'POS' && f.length >= 10 && SIDES.has(f[4]) && out.pos.length < 60) out.pos.push({ ticket: txt(f[1], 20), id: txt(f[2], 80), mk: mkOf(f[2]), symbol: txt(f[3]), side: f[4], lots: n(f[5]), open: n(f[6]), sl: n(f[7]) || null, pl: n(f[8]), opened_at: iso(f[9]) });
    else if (f[0] === 'ORD' && f.length >= 9 && SIDES.has(f[4]) && out.ord.length < 60) out.ord.push({ ticket: txt(f[1], 20), id: txt(f[2], 80), mk: mkOf(f[2]), symbol: txt(f[3]), side: f[4], lots: n(f[5]), limit: n(f[6]), sl: n(f[7]) || null, placed_at: iso(f[8]) });
    else if (f[0] === 'DEAL' && f.length >= 12 && SIDES.has(f[5]) && out.deals.length < 200) out.deals.push({ deal: txt(f[1], 20), position: txt(f[2], 20), id: txt(f[3], 80), mk: mkOf(f[3]), symbol: txt(f[4]), side: f[5], lots: n(f[6]), open: n(f[7]), close: n(f[8]), pl: n(f[9]), closed_at: iso(f[10]), how: txt(f[11], 10) });
    else if (f[0] === 'SKIP' && f.length >= 4 && out.skips.length < 40) out.skips.push({ id: txt(f[1], 80), mk: mkOf(f[1]), why: txt(f[2], 120), at: iso(f[3]) });
  }
  out.deals.sort((a, b) => Date.parse(b.closed_at || 0) - Date.parse(a.closed_at || 0));
  out.skips.sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
  return out.acct ? out : null;
}
async function store(rep, nowMs = Date.now(), bot = 'sb') {
  const r = parseReport(rep, nowMs);
  if (r) await db().set(bot === 'apv2' ? MT5AP : MT5, r);
  return !!r;
}

module.exports = { newsLines, noMt5, lines, nearLines, reply, replyAp, MT5AP, parseReport, store, mkOf, MT5 };
