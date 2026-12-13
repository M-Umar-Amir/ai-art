// Private job every 15 minutes (Vercel Schedules, function target; no public URL) for
// epical.art/trade/experiment (main bots) and the new versions (12 Dec): the test bots close trades on Tradepedia's record and judge the
// signals the desk saw since the last run, on their own paper accounts (api/_lib/experiment.js).
// Separate from the desk's own job (api/trade-poll.mjs), which it never calls.
import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import experiment from './_lib/experiment.js';
import assistant from './_lib/assistant.js';
import versions from './_lib/versions.js';
import market from './_lib/market.js';
import notify from './_lib/notify.js';

export const POST = handleSchedule(async (meta) => {
  const started = Date.now();
  try {
    // one price memo per run: the new versions (12 Dec) read the same Yahoo charts the main bots just read
    const fc = versions.memoChart(market.fetchChart);
    const summary = await experiment.run({ fetchChart: fc, scalpChart: fc });
    console.log('[trade-exp]', meta.executionId, JSON.stringify(summary));
    // the new versions (api/_lib/versions.js): a failure there never stops the main bots
    try { const xv = await versions.run({ fetchChart: fc }); console.log('[trade-xv]', JSON.stringify(xv)); metric('trade.xv.run', 1, { outcome: xv.skipped ? 'busy' : xv.opened || xv.closed ? 'traded' : 'none' }); }
    catch (e) { console.error('[trade-xv]', e.message); metric('trade.xv.run', 1, { outcome: 'error' }); }
    // signal alerts (13 Dec): every new setup on the Signals tab goes to the phones; a failure there never stops the bots
    try { console.log('[trade-notify]', JSON.stringify(await notify.run())); } catch (e) { console.error('[trade-notify]', e.message); }
    // the Trading Assistant (9 Dec): its own setups and alerts; a failure there never stops the bots
    try { console.log('[trade-asst]', JSON.stringify(await assistant.check())); } catch (e) { console.error('[trade-asst]', e.message); metric('trade.asst.check', 1, { outcome: 'error' }); }
    metric('trade.exp.run', 1, { trigger: 'schedule', outcome: summary.skipped ? 'busy' : summary.opened || summary.closed ? 'traded' : 'none' });
  } catch (err) {
    metric('trade.exp.run', 1, { trigger: 'schedule', outcome: 'error' });
    throw err;
  } finally {
    metric('trade.exp.duration_ms', Date.now() - started);
  }
});
