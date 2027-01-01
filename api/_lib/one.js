// The Bot tab (29 Dec 2026): what EpicalOne.mq5 says about itself. The EA decides and manages everything inside MT5; this
// only stores its one-way report under one key. Nothing here can open, close or change a trade: the EA ignores the answer.
// Report lines are the ones of sbmirror.js, plus on the ACC line: today %, week %, from the best %, at risk %, limits, rules, demo/real.
const { db } = require('./store');
const { parseReport } = require('./sbmirror');
const KEY = 'one:mt5';
const RULE = { big: 'Big candle', dip: 'Index dip', open: 'Nasdaq open', openS: 'Nasdaq open', will: 'Williams breakout', zone: 'Order-flow zones' };
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const ruleOf = (id) => { const a = String(id || '').split('-'); return a[0] === 'eo' ? a[2] || '' : ''; };
/** Confidence 0-10 of the trade: the EA (1.10 and up) adds it times ten at the end of the id, eo-GOLD-zone-<time>-84. */
const confOf = (id) => { const a = String(id || '').split('-'), v = a[0] === 'eo' && a[4] ? Number(a[4]) / 10 : NaN; return v >= 0 && v <= 10 ? v : null; };
const money = (v) => `${v < 0 ? '−' : '+'}$${Math.abs(v).toFixed(2)}`;

function parse(rep, nowMs = Date.now()) {
  const r = parseReport(rep, nowMs); if (!r) return null;
  const f = String(rep).split(/\r?\n/).find((l) => l.startsWith('ACC|')).split('|');
  const lim = String(f[14] || '').split('/').map(num);
  r.now = { day: num(f[10]), week: num(f[11]), fall: num(f[12]), risk: num(f[13]) };
  r.limits = { dayStop: lim[0] || 0, dayClose: lim[1] || 0, weekStop: lim[2] || 0, maxFall: lim[3] || 0, openRisk: lim[4] || 0 };
  r.rules = Object.fromEntries(String(f[15] || '').trim().split(/\s+/).map((x) => x.split(':')).filter(([k, v]) => RULE[k] && num(v) > 0).map(([k, v]) => [k, num(v)]));
  r.real = f[16] === 'real';
  for (const x of [...r.pos, ...r.ord, ...r.deals, ...r.skips]) { x.rule = ruleOf(x.id); x.conf = confOf(x.id); }
  return r;
}
/** What changed since the last report, as phone alerts. No alerts on the first report or after a change of account. */
function news(old, cur) {
  if (!old || !old.acct || old.acct.login !== cur.acct.login) return [];
  const why = (x) => (x.conf == null ? RULE[x.rule] || 'Trade' : `Confidence ${x.conf.toFixed(1)} of 10`);
  const had = new Set(old.pos.map((p) => p.ticket)), closed = new Set(old.deals.map((d) => d.deal)), out = [];
  for (const p of cur.pos) if (!had.has(p.ticket)) out.push({ title: `${p.side === 'BUY' ? 'Bought' : 'Sold'} ${p.symbol}`, body: `${why(p)}. ${p.lots} lots at ${p.open}, stop ${p.sl ?? 'missing'}` });
  for (const d of cur.deals) if (!closed.has(d.deal) && Date.parse(d.closed_at) > Date.parse(old.at) - 6 * 3600e3) out.push({ title: `Closed ${d.symbol}: ${money(d.pl)}`, body: `${why(d)}. Wallet $${cur.acct.balance.toFixed(2)}` });
  if (old.acct.status !== cur.acct.status && /limit/.test(cur.acct.status)) out.push({ title: 'The bot stopped taking trades', body: cur.acct.status });
  return out.slice(0, 5);
}
async function read() { const v = await db().get(KEY); return v ? (typeof v === 'string' ? JSON.parse(v) : v) : null; }
async function store(rep, nowMs = Date.now(), send) {
  const cur = parse(rep, nowMs); if (!cur) return false;
  const old = await read(); await db().set(KEY, JSON.stringify(cur));
  if (send) for (const a of news(old, cur)) await send({ ...a, tag: 'one', data: { url: '/trade?tab=bot' } }).catch(() => {});
  return true;
}
module.exports = { KEY, RULE, parse, news, read, store };
