// Private job every 15 minutes (Vercel Schedules, function target; no public URL) for
// epical.art/trade/experiment (main bots) and the new versions (12 Dec): the test bots close trades on Tradepedia's record and judge the
// signals the desk saw since the last run, on their own paper accounts (api/_lib/experiment.js).
// Separate from the desk's own job (api/trade-poll.mjs), which it never calls. Since 14 Dec the TradingView webhook
// (api/tv-hook.js) runs the same check every 2 minutes; this stays as the backup.
import { handleSchedule } from '@vercel/schedules';
import runall from './_lib/runall.js';

export const POST = handleSchedule(async (meta) => { await runall.runExp('schedule', meta.executionId); });
