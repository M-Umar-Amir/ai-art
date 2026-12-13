// Trade Desk service worker (13 Dec 2026): phone alerts for "Not sure? Ask me" (api/_lib/ask.js).
// Android shows "Yes" / "No" right in the notification; the answer is sent with the question's own token. iPhone shows no
// buttons on web notifications, so a tap opens /trade/ask with two big buttons. No caching: the desk always loads fresh.
// 13 Dec: a test question has the same buttons (its answer comes back as "Test worked"); signal alerts open their trade.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { title: 'Trade Desk', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Trade Desk', {
    body: d.body || '', tag: d.tag, renotify: true, requireInteraction: !!(d.actions && d.actions.length),
    icon: '/favicon-192.png', badge: '/favicon-192.png', data: d.data || {}, actions: d.actions || [],
  }));
});

async function answer(data, yes) {
  const r = await fetch('/api/trade?op=ask-answer', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: data.id, t: data.t, answer: yes ? 'yes' : 'no' }) });
  const j = await r.json().catch(() => ({}));
  const q = j.q || {};
  const title = q.test ? (q.status === 'yes' || q.status === 'no' ? `Test worked: you tapped ${q.status === 'yes' ? 'Yes' : 'No'}` : q.status === 'expired' ? 'Test: too late (15 minutes)' : 'Test: could not answer')
    : q.status === 'taken' ? 'Done: trade opened' : q.status === 'no' ? 'Skipped' : q.status === 'expired' ? 'Too late: skipped'
    : q.status === 'refused' ? 'Not opened' : j.already ? 'Already answered' : 'Could not answer';
  return self.registration.showNotification(title, { body: q.result || j.error || `${q.market || ''} ${q.side === 'BUY' ? 'buy' : 'sell'}`, tag: data.id, icon: '/favicon-192.png', data: { url: data.url } });
}

// Open a trade's link (13 Dec: a tap on a signal alert opens that trade). An open Trade Desk window goes to the link
// (navigate works only for windows this worker controls; others get a new window), else a new window opens.
async function openLink(url) {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const abs = new URL(url, self.location.origin).href;
  for (const c of all) if (c.url === abs && 'focus' in c) return c.focus();
  for (const c of all) {
    if (!c.url.startsWith(self.location.origin + '/trade') || !('navigate' in c)) continue;
    try { const n = await c.navigate(abs); if (n) return n.focus(); } catch (e) { /* not ours: open a new one */ }
  }
  return self.clients.openWindow(abs);
}

self.addEventListener('notificationclick', (e) => {
  const data = e.notification.data || {};
  e.notification.close();
  if (data.id && (e.action === 'yes' || e.action === 'no')) { e.waitUntil(answer(data, e.action === 'yes')); return; }
  e.waitUntil(openLink(data.url || '/trade'));
});
