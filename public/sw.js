// Shows reminders, and keeps a copy of the app so it opens without a connection.
const KEPT = 'planner-app'
// icon-180.png made smaller. Built in, because a reminder waits for its icon to download.
const ICON = 'data:image/png;base64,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'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()))

self.addEventListener('fetch', e => {
  const { request } = e, url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== location.origin) return
  const keep = async (key, r) => { if (r.ok) await (await caches.open(KEPT)).put(key, r.clone()); return r }
  // The page itself is always fetched fresh when it can be. Built files never change once named.
  if (request.mode === 'navigate') e.respondWith(fetch(request).then(r => keep('./', r)).catch(async () => (await caches.match('./', { cacheName: KEPT })) ?? Response.error()))
  else if (url.pathname.includes('/assets/')) e.respondWith(caches.match(request, { cacheName: KEPT }).then(hit => hit ?? fetch(request).then(r => keep(request, r))))
})

self.addEventListener('push', e => {
  const { tag, title, body } = e.data.json()
  e.waitUntil(self.registration.showNotification(title, { body, tag, icon: ICON }))
})
self.addEventListener('notificationclick', e => {
  e.notification.close()
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(([open]) => open ? open.focus() : self.clients.openWindow('./')))
})
