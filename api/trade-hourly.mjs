// Private hourly job (Vercel Schedules, function target; no public URL):
// settles stop-loss/take-profit on the paper account, then proposes the
// strongest setup that passes the 1-2% rule book as a card on epical.art/trade.
import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import engine from './_lib/engine.js';

export const POST = handleSchedule(async (meta) => {
  const started = Date.now();
  try {
    const summary = await engine.hourly({ now: new Date() });
    console.log('[trade-hourly]', meta.executionId, JSON.stringify(summary));
    metric('trade.hourly', 1, { outcome: summary.skipped && !summary.at ? 'duplicate' : summary.proposed ? 'proposed' : 'none' });
  } catch (err) {
    metric('trade.hourly', 1, { outcome: 'error' });
    throw err;
  } finally {
    metric('trade.hourly.duration_ms', Date.now() - started);
  }
});
