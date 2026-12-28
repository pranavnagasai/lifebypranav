// Lets the web app open offline. API calls are never cached; data lives in IndexedDB.
const CACHE = 'app-v1'
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', e => e.waitUntil(clients.claim()))
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return
  const save = r => {
    if (r.ok) {
      const copy = r.clone()
      e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)))
    }
    return r
  }
  // File names under _next/static include a content hash, so a cached copy is always right.
  if (url.pathname.startsWith('/_next/static/')) e.respondWith(caches.match(e.request).then(hit => hit ?? fetch(e.request).then(save)))
  else e.respondWith(fetch(e.request).then(save).catch(async () => (await caches.match(e.request)) ?? (await caches.match('/planner/')) ?? Response.error()))
})
