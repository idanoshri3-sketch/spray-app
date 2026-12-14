// offline cache for the app shell
const C = 'agri-v4';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'config.js', 'manifest.webmanifest', 'icon.svg',
  'lib/leaflet.css', 'lib/leaflet.js', 'lib/leaflet-rotate.js', 'lib/togeojson.umd.js', 'lib/jszip.min.js', 'lib/supabase.js', 'lib/images/layers.png', 'lib/images/layers-2x.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin === location.origin) { // network first, fallback cache
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
  } else if (/arcgisonline|openstreetmap/.test(u.host)) { // map tiles: cache first
    e.respondWith(caches.open('tiles').then(c => c.match(e.request).then(m => m || fetch(e.request).then(r => { c.put(e.request, r.clone()); return r; }))));
  }
});
