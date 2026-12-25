// TradingView webhook, OFF since 25 Dec (user: "trading view ke alert apni taraf se ignore karlein"): moved out of api/ so the
// alert's calls get a static answer and start no function. To bring it back: move to api/tv-hook.js, add it to vercel.json.
// /api/tv-hook — TradingView webhook (14 Dec; user: "auto 2 min checks instead of 15-30 mins", has paid TradingView).
// Vercel Hobby runs schedules every 15 minutes at best (plus up to 15 minutes of jitter), so a TradingView alert on a
// 1-minute chart (Bitcoin: open 24/7) calls this on every candle close. It answers at once (TradingView waits only a
// few seconds) and runs the desk's check and the experiment check in the background, at most once per TV_HOOK_GAP_S
// seconds (default 110: every 2 minutes on a 1-minute alert). The 15-minute schedules stay as the backup.
//   POST, body (the alert message): {"key":"<TV_HOOK_KEY>"}; other fields such as ticker/close/time are logged only.
const crypto = require('crypto');
const { metric, waitUntil } = require('@vercel/functions');

const KEY = 'tv:hook:last';
const gapS = () => Math.max(60, Math.min(900, Number(process.env.TV_HOOK_GAP_S) || 110));

function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bodyOf(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  const s = Buffer.isBuffer(b) ? b.toString('utf8') : typeof b === 'string' ? b : '';
  if (s.length > 2000) return {};
  try { return JSON.parse(s); } catch (e) { return {}; }
}

function handler(deps) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    // 21 Dec (user: "vercel fluid compute reached 90%, make the checks on trade desk hourly"): the hourly schedules at
    // :20 past (vercel.json; an H1 candle is judged 15-45 min after it closes) now do all checks. The TradingView alert
    // pings are answered at once without touching Redis or running anything. TV_HOOK_ON=1 turns the 2-minute runs back on.
    if (process.env.TV_HOOK_ON !== '1') return res.status(200).json({ ok: true, ran: false, why: 'checks run hourly from the schedule' });
    const b = bodyOf(req);
    if (!sameSecret(b.key, process.env.TV_HOOK_KEY)) { metric('trade.tvhook', 1, { outcome: 'denied' }); return res.status(401).json({ error: 'not authorised' }); }
    // one run per gap, whatever the number of alerts (a second alert or a TradingView retry is dropped)
    const now = new Date().toISOString();
    const got = await deps.db().set(KEY, now, { nx: true, ex: gapS() });
    if (got !== 'OK') { metric('trade.tvhook', 1, { outcome: 'too-soon' }); return res.status(200).json({ ok: true, ran: false, why: 'ran less than the gap ago' }); }
    const tag = [b.ticker, b.close, b.time].filter((x) => x != null).join(' ').slice(0, 80);
    deps.later(Promise.allSettled([deps.runDesk('tradingview', tag), deps.runExp('tradingview', tag)])
      .then((r) => r.forEach((x) => { if (x.status === 'rejected') console.error('[tv-hook]', x.reason && x.reason.message); })));
    metric('trade.tvhook', 1, { outcome: 'ran' });
    return res.status(200).json({ ok: true, ran: true, at: now });
  };
}

const real = () => {
  const { db } = require('./store'), runall = require('./runall');
  return { db, runDesk: runall.runDesk, runExp: runall.runExp, later: waitUntil };
};
module.exports = (req, res) => handler(real())(req, res);
module.exports.handler = handler;
