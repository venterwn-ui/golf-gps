// Service worker: app shell offline + cache map tiles you've viewed (handy with weak signal on course).
const SHELL = 'golfgps-shell-v1';
const TILES = 'golfgps-tiles-v1';
const ASSETS = [
  './', 'index.html', 'css/style.css', 'manifest.json',
  'js/app.js', 'js/geo.js', 'js/osm.js', 'js/weather.js', 'js/elevation.js', 'js/storage.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];
const MAX_TILES = 2500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== TILES).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isTile = (url) => /tile\.openstreetmap\.org|arcgisonline\.com/.test(url.hostname);

async function trimTiles() {
  const c = await caches.open(TILES);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - MAX_TILES; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (isTile(url)) {
    // cache-first for tiles
    e.respondWith(
      caches.open(TILES).then(async (c) => {
        const hit = await c.match(e.request);
        if (hit) return hit;
        const res = await fetch(e.request);
        if (res.ok || res.type === 'opaque') { c.put(e.request, res.clone()); if (Math.random() < 0.05) trimTiles(); }
        return res;
      })
    );
    return;
  }
  if (url.origin === self.location.origin) {
    // network-first for the app itself so updates arrive; fall back to cache offline
    e.respondWith(
      fetch(e.request)
        .then((res) => { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); return res; })
        .catch(() => caches.match(e.request).then((r) => r || caches.match('index.html')))
    );
  }
  // Other APIs (Overpass, Open-Meteo, Nominatim) go straight to network; the app caches their results itself.
});
