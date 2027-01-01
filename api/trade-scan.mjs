// Private job every 5 minutes (Vercel Schedules, no public URL): new signals of the Signals tab go to the phones (api/_lib/sigalert.mjs).
// It only reads public prices and sends alerts. It cannot place, change or close a trade. Runs in Tokyo: Binance refuses US servers.
import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import store from './_lib/store.js';
import ask from './_lib/ask.js';
import { run } from './_lib/sigalert.mjs';
export const POST = handleSchedule(async () => {
  const t = Date.now(), r = await run({ db: store.db(), send: ask.sendAll });
  console.log('trade-scan', JSON.stringify({ ...r, ms: Date.now() - t }));
  metric('trade.scan.alerts', r.sent ?? 0, { outcome: r.errors?.length ? 'errors' : 'ok' }); metric('trade.scan.ms', Date.now() - t);
});
