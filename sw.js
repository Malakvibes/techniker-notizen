/* Service Worker: legt alle App-Dateien in den Cache, damit die App offline läuft.
 *
 * WICHTIG: Nach jeder Änderung an einer App-Datei VERSION erhöhen,
 * sonst bekommen installierte Geräte die neue Version nicht. */
const VERSION = 'v7';
const CACHE = `techniker-notizen-${VERSION}`;
const FILES = [
  './',
  './index.html',
  './style.css',
  './db.js',
  './photos.js',
  './addrdata.js',
  './zip.js',
  './camera.js',
  './app.js',
  './data/adressen-muenchen.json',
  './data/plz-orte.json',
  './manifest.webmanifest',
  './icons/favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './images/wolkenkraft-fx-mini.webp',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // cache: 'reload' umgeht den HTTP-Cache, damit wirklich die neuen Dateien geladen werden
      .then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('techniker-notizen-') && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // fremde Adressen nicht anfassen

  const scopePath = new URL('./', self.location).pathname;
  const isAppPage = req.mode === 'navigate'
    && (url.pathname === scopePath || url.pathname === `${scopePath}index.html`);

  if (isAppPage) {
    event.respondWith(
      caches.match('./index.html', { cacheName: CACHE }).then((cached) => cached || fetch(req))
    );
    return;
  }

  event.respondWith(
    caches.match(req, { cacheName: CACHE, ignoreSearch: true }).then((cached) => cached || fetch(req))
  );
});
