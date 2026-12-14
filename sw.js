// offline cache for the app shell, fonts and map tiles
const C = 'agri-v8';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'i18n.js', 'config.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'apple-touch-icon.png',
  'lib/leaflet.css', 'lib/leaflet.js', 'lib/leaflet-rotate.js', 'lib/togeojson.umd.js', 'lib/jszip.min.js', 'lib/supabase.js',
  'lib/images/layers.png', 'lib/images/layers-2x.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![C, 'tiles', 'fonts'].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())));
const cacheFirst = (name, req) => caches.open(name).then(c => c.match(req).then(m => m || fetch(req).then(r => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; })));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.origin === location.origin) { // network first, fall back to cache when offline
    e.respondWith(fetch(e.request).then(r => { const cp = r.clone(); caches.open(C).then(c => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request)));
  } else if (/arcgisonline|openstreetmap/.test(u.host)) e.respondWith(cacheFirst('tiles', e.request));
  else if (/fonts\.(googleapis|gstatic)\.com/.test(u.host)) e.respondWith(cacheFirst('fonts', e.request));
});
