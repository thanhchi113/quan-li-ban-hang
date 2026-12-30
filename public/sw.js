// Luôn lấy bản mới nhất khi có mạng; mất mạng thì mở bản đã lưu để xem và ghi đơn.
const CACHE = 'qlbh-v1';
const SHELL = ['./', 'manifest.webmanifest', 'icon.svg', 'icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const isPage = e.request.mode === 'navigate';
  const isAsset = /\.(svg|png|webmanifest)$/.test(url.pathname);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || (!isPage && !isAsset)) return;
  const key = isPage ? './' : e.request;
  e.respondWith((async () => {
    try {
      const res = await fetch(e.request);
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy)));
      }
      return res;
    } catch (err) {
      return (await caches.match(key)) || Response.error();
    }
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then((list) => (list[0] ? list[0].focus() : self.clients.openWindow('./?view=missed'))));
});
