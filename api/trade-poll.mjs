// Private job every 15 minutes (Vercel Schedules, function target; no public URL):
// settles stop-loss/take-profit on the paper account, then reads newly activated
// Tradepedia signals (or, if Tradepedia is not configured, the stand-in trend rule)
// and turns them into approve/deny cards on epical.art/trade.
import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import engine from './_lib/engine.js';

export const POST = handleSchedule(async (meta) => {
  const started = Date.now();
  try {
    const summary = await engine.hourly({ now: new Date() });
    console.log('[trade-poll]', meta.executionId, JSON.stringify(summary));
    metric('trade.poll', 1, { outcome: summary.skipped && !summary.at ? 'duplicate' : summary.proposed ? 'proposed' : 'none' });
  } catch (err) {
    metric('trade.poll', 1, { outcome: 'error' });
    throw err;
  } finally {
    metric('trade.poll.duration_ms', Date.now() - started);
  }
});
