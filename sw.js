// Service worker: cache the app shell, cache audio clips as they are played.
// IMPORTANT: when shipping changes to app.js / core.js / style.css / index.html,
// bump VERSION here AND the ?v= query strings in index.html and SHELL below.
// GitHub Pages serves assets with Cache-Control: max-age=600, so a changed URL
// is the only reliable way to bypass the browser HTTP cache immediately.
const VERSION = "nihongo-audio-v2";
const SHELL = [
  "./",
  "index.html",
  "style.css?v=2",
  "app.js?v=2",
  "core.js?v=2",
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

  // App shell and data: network-first (bypassing the HTTP cache) with cache fallback.
  event.respondWith(
    fetch(req, { cache: "no-store" }).then(function (res) {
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
