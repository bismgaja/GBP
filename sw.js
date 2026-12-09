// Service worker: app shell en caché (offline). Sube VERSION al cambiar archivos.
const VERSION = 'v2';
const SHELL = ['./', 'index.html', 'app.js', 'db.js', 'logic.js', 'manifest.json', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return; // las APIs de cotizaciones no se cachean aquí
  e.respondWith(caches.match(e.request).then(r => r || fetch(e.request)));
});
