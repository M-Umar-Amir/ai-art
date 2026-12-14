// The two check runs, shared by the 15-minute Vercel schedules (api/trade-poll.mjs, api/trade-exp-poll.mjs) and the
// TradingView webhook (api/tv-hook.js, 14 Dec: "auto 2 min checks" on Vercel Hobby, which allows 15 minutes at best).
const { metric } = require('@vercel/functions');

// the desk: stops/targets on the paper account, then Tradepedia's newly activated signals
async function runDesk(trigger, tag = '') {
  const engine = require('./engine');
  const started = Date.now();
  try {
    const summary = await engine.hourly({ now: new Date(), slotMin: trigger === 'tradingview' ? 2 : 15 });
    console.log('[trade-poll]', trigger, tag, JSON.stringify(summary));
    metric('trade.poll', 1, { trigger, outcome: summary.skipped && !summary.at ? 'duplicate' : summary.proposed ? 'proposed' : 'none' });
    return summary;
  } catch (err) {
    metric('trade.poll', 1, { trigger, outcome: 'error' });
    throw err;
  } finally {
    metric('trade.poll.duration_ms', Date.now() - started);
  }
}

// the experiment page's bots, the new versions, signal alerts and the Trading Assistant
async function runExp(trigger, tag = '') {
  const experiment = require('./experiment'), assistant = require('./assistant'), versions = require('./versions');
  const market = require('./market'), notify = require('./notify');
  const started = Date.now();
  // XM's live prices for the five main markets (14 Dec, xmlive.js): sampled first, so this run can use them
  try { const xm = await require('./xmlive').sample(); console.log('[xm-live]', JSON.stringify(xm)); } catch (e) { console.error('[xm-live]', e.message); }
  try {
    // one price memo per run: the new versions (12 Dec) read the same Yahoo charts the main bots just read
    const fc = versions.memoChart(market.fetchChart);
    const summary = await experiment.run({ fetchChart: fc, scalpChart: fc });
    console.log('[trade-exp]', trigger, tag, JSON.stringify(summary));
    // the new versions: a failure there never stops the main bots
    try { const xv = await versions.run({ fetchChart: fc }); console.log('[trade-xv]', JSON.stringify(xv)); metric('trade.xv.run', 1, { outcome: xv.skipped ? 'busy' : xv.opened || xv.closed ? 'traded' : 'none' }); }
    catch (e) { console.error('[trade-xv]', e.message); metric('trade.xv.run', 1, { outcome: 'error' }); }
    // signal alerts (13 Dec): a failure there never stops the bots
    try { console.log('[trade-notify]', JSON.stringify(await notify.run())); } catch (e) { console.error('[trade-notify]', e.message); }
    // the Trading Assistant (9 Dec): a failure there never stops the bots
    try { console.log('[trade-asst]', JSON.stringify(await assistant.check())); } catch (e) { console.error('[trade-asst]', e.message); metric('trade.asst.check', 1, { outcome: 'error' }); }
    metric('trade.exp.run', 1, { trigger, outcome: summary.skipped ? 'busy' : summary.opened || summary.closed ? 'traded' : 'none' });
    return summary;
  } catch (err) {
    metric('trade.exp.run', 1, { trigger, outcome: 'error' });
    throw err;
  } finally {
    metric('trade.exp.duration_ms', Date.now() - started);
  }
}

module.exports = { runDesk, runExp };
