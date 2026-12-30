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
