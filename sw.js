// Service worker: cache the app shell, cache audio clips as they are played.
const VERSION = "nihongo-audio-v1";
const SHELL = [
  "./",
  "index.html",
  "style.css",
  "app.js",
  "core.js",
  "data/vocab.js",
  "data/audio-map.js",
  "vendor/wanakana.min.js",
  "manifest.webmanifest",
  "icons/icon.svg"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(VERSION).then(function (cache) {
      return cache.addAll(SHELL);
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener("fetch", function (event) {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Audio: cache-first, cache-on-play. Always fetch the whole file (no Range)
  // so the cached response is a complete 200.
  if (url.pathname.indexOf("/audio/") !== -1) {
    const key = new Request(url.href);
    event.respondWith(
      caches.match(key).then(function (hit) {
        if (hit) return hit;
        return fetch(key).then(function (res) {
          if (res && res.ok && res.status === 200) {
            const copy = res.clone();
            event.waitUntil(caches.open(VERSION).then(function (cache) { return cache.put(key, copy); }));
          }
          return res;
        });
      })
    );
    return;
  }

  // App shell and data: network-first with cache fallback, refreshing the cache.
  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.ok && res.status === 200) {
        const copy = res.clone();
        event.waitUntil(caches.open(VERSION).then(function (cache) { return cache.put(req, copy); }));
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        return hit || caches.match("index.html");
      });
    })
  );
});
