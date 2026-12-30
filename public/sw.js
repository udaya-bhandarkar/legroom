// Shows reminders, and keeps a copy of the app so it opens without a connection.
const KEPT = 'planner-app'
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
  e.waitUntil(self.registration.showNotification(title, { body, tag, icon: 'icon-512.png' }))
})
self.addEventListener('notificationclick', e => {
  e.notification.close()
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(([open]) => open ? open.focus() : self.clients.openWindow('./')))
})
