// Service worker: app shell en caché (offline). Sube VERSION al cambiar archivos.
const VERSION = 'v10';
const SHELL = ['./', 'index.html', 'app.js', 'db.js', 'logic.js', 'csv.js', 'xlsx.js', 'exportar.js', 'bme.json', 'manifest.json', 'icon-192.png', 'icon-512.png', 'fonts/manrope-500.woff2', 'fonts/manrope-700.woff2', 'fonts/manrope-800.woff2'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/bme.json')) { // catálogo: red primero (se actualiza solo), caché si no hay conexión
    e.respondWith(fetch(e.request).then(r => { const copia = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copia)); return r; })
      .catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
