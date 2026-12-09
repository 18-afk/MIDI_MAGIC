// Guarda la app y los sonidos para que abra rápido y funcione sin internet.
const CACHE = 'mm-v2';
const CORE = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/dsp.js', 'js/theory.js', 'js/transcribe.js', 'js/engine.js', 'js/arranger.js', 'js/io.js', 'js/pianoroll.js', 'manifest.webmanifest', 'icons/icon.svg'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('mm-') && k !== CACHE && k !== 'mm-samples').map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  // sonidos y modelo: primero de la caché (no cambian)
  if (/\/(samples|vendor)\//.test(u.pathname)) {
    e.respondWith(caches.open('mm-samples').then(async c => { const hit = await c.match(e.request); if (hit) return hit; const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }));
    return;
  }
  // la app: primero de internet para tener lo más nuevo, si no hay, de la caché
  e.respondWith(fetch(e.request).then(r => { if (r.ok) caches.open(CACHE).then(c => c.put(e.request, r.clone())); return r; }).catch(() => caches.match(e.request)));
});
