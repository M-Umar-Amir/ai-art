// Private job every 15 minutes (Vercel Schedules, function target; no public URL):
// settles stop-loss/take-profit on the paper account, then reads newly activated
// Tradepedia signals (or, if Tradepedia is not configured, the stand-in trend rule)
// and turns them into approve/deny cards on epical.art/trade. Since 14 Dec the TradingView
// webhook (api/tv-hook.js) runs the same check every 2 minutes; this stays as the backup.
import { handleSchedule } from '@vercel/schedules';
import runall from './_lib/runall.js';

export const POST = handleSchedule(async (meta) => { await runall.runDesk('schedule', meta.executionId); });
