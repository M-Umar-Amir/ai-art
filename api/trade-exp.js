// /api/trade-exp — backend for epical.art/trade/experiment (two test bots on their own paper accounts).
// Separate from /api/trade: it reads the desk's signal cards and writes only exp:* keys
// (api/_lib/experiment.js). The 15-minute job is api/trade-exp-poll.mjs.
//   TRADE_APPROVER_KEY  GET op=state (everything the page shows), GET op=explain&bot=&id= (one own trade
//                       redrawn: "Why this trade?"), POST op=run (check now)
//                       The new versions (api/_lib/versions.js, 12 Dec): GET op=xv-state; POST op=xv-settings (Chart reader 5 V3's rules)
//                       15 Dec: GET op=ins (Insights snapshot), POST op=ins-update (rebuild it: the tab's Update button)
//                       13 Dec: GET op=candles&y=&tf=&from=&to= (or &sym=&uid=): a trade's chart; POST op=xv-manual
//                       { act: stop | half | full | nostop | notakes | activate | reset, id, price, confirm } (Chart reader 5 V3 by hand)
const crypto = require('crypto');
const { metric } = require('@vercel/functions');
const experiment = require('./_lib/experiment');
const versions = require('./_lib/versions');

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
    if (req.method === 'GET' && op === 'xv-state') return res.status(200).json(await versions.state());
    // Chart reader EWP Udemy (16 Dec): write its replay from 14 Dec 09:00 UTC once (force=1 replaces it)
    if (req.method === 'POST' && op === 'ewp-seed') return res.status(200).json(await versions.seedEwp({ force: req.query.force === '1' }));
    // Insights tab (15 Dec): the stored snapshot; it is rebuilt only by the tab's Update button (op=ins-update)
    if (req.method === 'GET' && op === 'ins') return res.status(200).json(await require('./_lib/insights').get());
    if (req.method === 'POST' && op === 'ins-update') {
      const out = await require('./_lib/insights').update();
      metric('trade.insights.update', 1, { outcome: out.busy ? 'busy' : 'ok' });
      return res.status(200).json(out);
    }
    // 27 Dec: the user's TradingView webhook links for A+ V2 (tvsignal.js)
    if (req.method === 'GET' && op === 'tv-links') { const T = require('./_lib/tvsignal'), out = T.links(process.env.TV_HOOK_KEY); if (!out.error) out.plans = await T.planLinks(process.env.TV_HOOK_KEY); return res.status(out.error ? 503 : 200).json(out); }
    if (req.method === 'POST' && op === 'tv-plan') { const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}; const out = await require('./_lib/tvsignal').savePlans(b.plans); return res.status(out.error ? 400 : 200).json(out); }
    if (req.method === 'GET' && op === 'my-signals') return res.status(200).json(await require('./_lib/signals').mine({ fresh: req.query.fresh === '1' }));
    if (req.method === 'POST' && op === 'xv-settings') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const out = await versions.setSettings(b);
      metric('trade.xv.settings', 1, { outcome: out.error ? 'refused' : 'ok' });
      return res.status(out.error ? 400 : 200).json(out);
    }
    // what Close / Take profit would book right now at XM's live bid/ask (user 15 Dec: shown before you confirm)
    if (req.method === 'GET' && op === 'xv-quote') {
      const fc = versions.memoChart(require('./_lib/market').fetchChart);
      const out = await versions.quoteClose(String(req.query.bot || 'c5v3'), String(req.query.id || ''), { fetchChart: fc, share: Number(req.query.share) >= 1 ? 1 : 0.5 });
      return res.status(out.error ? 409 : 200).json(out);
    }
    // Chart reader 5 V3 by hand (13 Dec): close one / all trades, consider buying / selling per market
    if (req.method === 'POST' && (op === 'xv-close' || op === 'xv-view')) {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const fc = versions.memoChart(require('./_lib/market').fetchChart);
      const out = op === 'xv-close'
        ? await versions.closeManual(String(b.bot || 'c5v3'), { id: b.id ? String(b.id) : null, all: b.all === true }, { fetchChart: fc })
        : await versions.setView(b, { fetchChart: fc });
      metric('trade.xv.manual', 1, { op, outcome: out.error ? 'refused' : 'ok' });
      return res.status(out.error ? 409 : 200).json(out);
    }
    // "See why" charts for every trade (13 Dec): candles around one trade (no Redis reads)
    if (req.method === 'GET' && op === 'candles') {
      const tc = require('./_lib/tradechart');
      const q = req.query;
      const out = q.uid ? await tc.tpCandles({ sym: q.sym, uid: q.uid }) : await tc.candles({ y: q.y, tf: String(q.tf || 'H1'), from: q.from, to: q.to, off: q.off });
      if (!out.error) res.setHeader('Cache-Control', 'private, max-age=60');
      return res.status(out.status || (out.error ? 400 : 200)).json(out);
    }
    // Chart reader 5 V3 by hand, part 2 (13 Dec): move the stop, take half now, open a skipped setup
    if (req.method === 'POST' && op === 'xv-manual') {
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const fc = versions.memoChart(require('./_lib/market').fetchChart), bot = String(b.bot || 'c5v3');
      const out = b.act === 'stop' ? await versions.moveStop(bot, b.id, b.price, { fetchChart: fc })
        : b.act === 'half' || b.act === 'full' ? await versions.takeProfit(bot, b.id, { fetchChart: fc, share: b.act === 'full' ? 1 : 0.5 })
        : b.act === 'activate' ? await versions.activate(bot, String(b.id || ''), { fetchChart: fc })
        : b.act === 'label' ? await versions.labelTrade(bot, b.id, b.label)
        : b.act === 'remove' ? await versions.removeTrade(bot, b.id)
        : b.act === 'nostop' ? await versions.removeStop(bot, b.id, { fromStart: b.fromStart === true })
        : b.act === 'notakes' ? await versions.removeTakes(bot, b.id)
        // reset V3's account (13 Dec): needs the typed word, like the desk's reset
        : b.act === 'reset' ? (b.confirm === 'RESET' && bot === 'c5v3' ? await versions.resetBot(bot) : { error: 'type RESET to reset Chart reader 5 V3' })
        : { error: 'unknown action' };
      metric('trade.xv.manual', 1, { op: `manual-${b.act}`, outcome: out.error ? 'refused' : 'ok' });
      return res.status(out.error ? 409 : 200).json(out);
    }
    // the old Trading Assistant is off since 26 Dec (user); its records stay in exp:asst:*
    if (op === 'asst' || op.startsWith('asst-')) return res.status(410).json({ error: 'The old assistant is switched off. Use the Assistant tab.' });
    // Teach the assistant (26 Dec, api/_lib/teach.js): the user's own lines with text on a chart, the rule read from them, its test
    if (op.startsWith('teach')) {
      const teach = require('./_lib/teach');
      if (req.method === 'GET') {
        const out = op === 'teach-chart' ? await teach.chart({ market: String(req.query.market || ''), tf: String(req.query.tf || '') }) : op === 'teach' ? await teach.list() : { error: 'unknown operation' };
        return res.status(out.error ? 400 : 200).json(out);
      }
      const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
      const out = op === 'teach-save' ? await teach.save(b) : op === 'teach-test' ? await teach.test(b) : op === 'teach-set' ? await teach.set(b) : op === 'teach-del' ? await teach.remove(b) : { error: 'unknown operation' };
      metric('trade.teach.op', 1, { op, outcome: out.error ? 'refused' : 'ok' });
      return res.status(out.error ? 400 : 200).json(out);
    }
    // Order Flow tab (28 Dec, api/_lib/flow.js): one small record; the chart and its practice bot run in the browser
    if (op === 'flow-opt') { const out = await require('./_lib/etfoptions').read(String(req.query.s || '')); return res.status(out.error ? 503 : 200).json(out); }
    if (op === 'flow' || op === 'flow-save') {
      const flow = require('./_lib/flow');
      if (op === 'flow') return req.method === 'GET' ? res.status(200).json(await flow.read()) : res.status(405).json({ error: 'GET only' });
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
      const out = await flow.post(typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {});
      return res.status(out.error ? 400 : 200).json(out);
    }
    if (req.method === 'POST' && op === 'run') {
      const fc = versions.memoChart(require('./_lib/market').fetchChart);
      const run = await experiment.run({ fetchChart: fc, scalpChart: fc });
      let xv = null;
      try { xv = await versions.run({ fetchChart: fc }); } catch (e) { console.error('[trade-exp] versions', e.message); xv = { error: e.message }; }
      try { await require('./_lib/notify').run(); } catch (e) { console.error('[trade-exp] notify', e.message); }
      metric('trade.exp.run', 1, { trigger: 'page', outcome: run.skipped ? 'busy' : 'ok' });
      return res.status(200).json({ run, xv, state: await experiment.state() });
    }
    return res.status(404).json({ error: 'unknown operation' });
  } catch (err) {
    console.error('[trade-exp]', op, err);
    return res.status(500).json({ error: String((err && err.message) || 'server error').slice(0, 200) });
  } finally {
    metric('trade.exp.api.duration_ms', Date.now() - started, { op: op || 'none' });
  }
};
