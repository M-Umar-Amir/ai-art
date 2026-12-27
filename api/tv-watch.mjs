// Private job every 5 minutes, every 30 seconds near a line (Vercel Schedules, no public URL; 27 Dec 2026, user: "abhi trading view pe nahi laga sakta"): looks at the
// price for the user's saved lines that the site watches itself (api/_lib/tvsignal.js watchNear). No waiting line: one small Redis read.
import { handleSchedule } from '@vercel/schedules';
import { metric } from '@vercel/functions';
import tv from './_lib/tvsignal.js';
import store from './_lib/store.js';
import versions from './_lib/versions.js';
import market from './_lib/market.js';
import notify from './_lib/notify.js';
import ask from './_lib/ask.js';

export const POST = handleSchedule(async () => {
  const r = await tv.watchNear({ db: store.db, open: tv.open, metric, candles: tv.feedCandles, notify: () => notify.run(), send: (p) => ask.sendAll(p),
    flip: (plan) => tv.flip(plan, { fetchChart: versions.memoChart(market.fetchChart) }) });
  if (r.hit && r.hit.length) console.log('[tv-watch]', JSON.stringify(r));
});
