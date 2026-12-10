// /api/trade-exp — backend for epical.art/trade/experiment (two test bots on their own paper accounts).
// Separate from /api/trade: it reads the desk's signal cards and writes only exp:* keys
// (api/_lib/experiment.js). The 15-minute job is api/trade-exp-poll.mjs.
//   TRADE_APPROVER_KEY  GET op=state (everything the page shows), GET op=explain&bot=&id= (one own trade
//                       redrawn: "Why this trade?"), POST op=run (check now)
//                       The Trading Assistant (api/_lib/assistant.js, 9 Dec): GET op=asst; POST op=asst-setup (a new setup),
//                       op=asst-act { id, act: trade | cancel | close | recheck | auto }, op=asst-rule { add | remove },
//                       op=asst-chat { message }
//                       GET op=asst-chart&market=&tf= (10 Dec): candles in XM's prices and the swings, for the page's charts
const crypto = require('crypto');
const { metric } = require('@vercel/functions');
const experiment = require('./_lib/experiment');
const assistant = require('./_lib/assistant');

function sameSecret(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!sameSecret(m && m[1], process.env.TRADE_APPROVER_KEY)) return res.status(401).json({ error: 'not authorised' });
  const op = String(req.query.op || '');
  const started = Date.now();
  try {
    if (req.method === 'GET' && op === 'state') return res.status(200).json(await experiment.state());
    if (req.method === 'GET' && op === 'explain') {
      const out = await experiment.explain({ bot: String(req.query.bot || ''), id: String(req.query.id || '') });
      return res.status(out.status || (out.error ? 502 : 200)).json(out);
    }
    if (req.method === 'GET' && op === 'asst') return res.status(200).json(await assistant.state());
    if (req.method === 'GET' && op === 'asst-chart') {
      const out = await assistant.chartData({ market: String(req.query.market || ''), tf: String(req.query.tf || '') });
      return res.status(out.error ? 400 : 200).json(out);
    }
    if (req.method === 'POST' && op.startsWith('asst-')) {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const out = op === 'asst-setup' ? await assistant.addSetup(b) : op === 'asst-act' ? await assistant.act(b)
        : op === 'asst-rule' ? await assistant.setRules(b) : op === 'asst-chat' ? await assistant.chat(b) : { error: 'unknown operation' };
      metric('trade.asst.op', 1, { op, outcome: out.error ? 'refused' : 'ok' });
      return res.status(out.error ? 400 : 200).json(out);
    }
    if (req.method === 'POST' && op === 'run') {
      const run = await experiment.run();
      try { await assistant.check(); } catch (e) { console.error('[trade-exp] assistant', e.message); }
      metric('trade.exp.run', 1, { trigger: 'page', outcome: run.skipped ? 'busy' : 'ok' });
      return res.status(200).json({ run, state: await experiment.state() });
    }
    return res.status(404).json({ error: 'unknown operation' });
  } catch (err) {
    console.error('[trade-exp]', op, err);
    return res.status(500).json({ error: String((err && err.message) || 'server error').slice(0, 200) });
  } finally {
    metric('trade.exp.api.duration_ms', Date.now() - started, { op: op || 'none' });
  }
};
