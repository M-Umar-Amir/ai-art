// Private job every 15 minutes (Vercel Schedules, function target; no public URL) for
// epical.art/trade/experiment: the two test bots close trades on Tradepedia's record and judge the
// signals the desk saw since the last run, on their own paper accounts (api/_lib/experiment.js).
// Separate from the desk's own job (api/trade-poll.mjs), which it never calls.
import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import experiment from './_lib/experiment.js';
import assistant from './_lib/assistant.js';

export const POST = handleSchedule(async (meta) => {
  const started = Date.now();
  try {
    const summary = await experiment.run();
    console.log('[trade-exp]', meta.executionId, JSON.stringify(summary));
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
