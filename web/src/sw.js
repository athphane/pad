// Keeps the app itself available offline. Notes are kept by the page, never here.
const CACHE = "pad-%VERSION%"
const SHELL = %SHELL%

addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => skipWaiting()))
})
addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => clients.claim()),
  )
})
addEventListener("fetch", e => {
  const url = new URL(e.request.url)
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then(r => (r.ok ? r : caches.match("/")), () => caches.match("/")))
    return
  }
  e.respondWith(
    caches.match(e.request).then(
      hit => hit ?? fetch(e.request).then(r => {
        // Hashed files never change, so they can be kept as they are used.
        if (r.ok && url.pathname.startsWith("/c-")) {
          const copy = r.clone()
          e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)))
        }
        return r
      }),
    ),
  )
})
