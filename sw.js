/* The dashboard's notification worker: shows a notification for each new booking or due follow-up
   sent by the server (Web Push), even when the dashboard is closed, and opens the request on a tap. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let n = {};
  try { n = e.data ? e.data.json() : {}; } catch (x) { n = { title: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(n.title || 'Carrot Production', {
    body: n.body || '', tag: n.tag || undefined, renotify: !!n.tag, icon: 'img/icon-192.png', badge: 'img/favicon-32.png',
    dir: 'rtl', lang: 'ar', data: { url: n.url || '/admin.html' },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/admin.html', self.location.origin).href;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = all.find(c => new URL(c.url).pathname === '/admin.html');
    if (open) { open.postMessage({ type: 'carrot-open', url }); return open.focus(); }
    return self.clients.openWindow(url);
  })());
});
