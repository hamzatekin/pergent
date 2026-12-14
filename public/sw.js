// App shell cache: precache the static icons/manifest, serve Vite's hashed assets and the icons
// cache-first, and leave everything else to the network: pages, /api, /admin and /_serverFn calls.
const CACHE = "pergent-v6";
const SHELL = ["/manifest.webmanifest", "/icon.svg"];
const STATIC = /^\/(assets\/|icon|apple-touch-icon|manifest\.webmanifest$)/;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== location.origin) return;

  // Navigations: network first, with a simple offline response when unreachable.
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(
        () =>
          new Response("<!doctype html><meta charset=utf-8><title>Offline · pergent</title><p>You are offline.</p>", {
            status: 503,
            headers: { "content-type": "text/html; charset=utf-8" },
          }),
      ),
    );
    return;
  }
  if (!STATIC.test(url.pathname)) return;

  // Hashed assets and icons: cache first, fill the cache on miss.
  event.respondWith(
    caches.match(event.request).then(
      (hit) =>
        hit ??
        fetch(event.request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, copy)));
          }
          return res;
        }),
    ),
  );
});
