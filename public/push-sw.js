/* LapakQ — service worker khusus Web Push.
 * Hanya menangani event push & klik notifikasi; tidak meng-cache atau mencegat request,
 * jadi tidak mengubah cara aplikasi dimuat. Teks sudah disusun server sesuai bahasa perangkat.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const safePath = (url) => {
  try {
    const u = new URL(url || '/', self.location.origin);
    // Hanya buka halaman di origin LapakQ sendiri.
    return u.origin === self.location.origin ? u.pathname + u.search : '/';
  } catch (e) {
    return '/';
  }
};

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: 'LapakQ', body: event.data ? event.data.text() : '' };
  }
  const title = String(data.title || 'LapakQ').slice(0, 120);
  const options = {
    body: String(data.body || '').slice(0, 300),
    icon: '/Logo-Icon.png',
    badge: '/Logo-Icon.png',
    tag: data.tag || undefined,
    data: { url: safePath(data.url) },
  };
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, options),
      // Tab LapakQ yang terbuka langsung memuat ulang lonceng notifikasi.
      self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) =>
        list.forEach((c) => c.postMessage({ type: 'lapakq-notification' }))
      ),
    ])
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.url) || '/';
  const target = new URL(path, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (new URL(c.url).origin === self.location.origin && 'focus' in c) {
          return c.focus().then((w) => (w && 'navigate' in w ? w.navigate(target) : undefined));
        }
      }
      return self.clients.openWindow ? self.clients.openWindow(target) : undefined;
    })
  );
});
