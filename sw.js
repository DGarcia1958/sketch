// Offline copy of the app. Online, each file is fetched fresh (so a new version arrives straight
// away) and the copy kept up to date; offline, the copy is used.
const CACHE = 'sketch-v2';
const SHELL = ['./', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/geom.js', 'js/stroke.js', 'js/render.js', 'js/store.js', 'js/model.js', 'js/fill.js', 'js/font.js',
  'js/furniture.js', 'js/export.js', 'js/elevation.js', 'js/estyles.js', 'js/roof.js', 'js/patio.js', 'js/view3d.js', 'js/ground.js', 'js/sun.js', 'js/shadow.js', 'js/cutfill.js'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const r = await fetch(e.request, { cache: 'no-cache' });
      if (r.ok) c.put(e.request, r.clone());
      return r;
    } catch (_) {
      return (await c.match(e.request)) || (await c.match('index.html')) || Response.error();
    }
  })());
});
