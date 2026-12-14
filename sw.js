// Permet d'ouvrir l'app sans internet (et de l'installer).
// Réseau d'abord : en ligne, on a toujours la dernière version ; hors ligne, la copie gardée.
const CACHE = 'dartcam-v5';
const FILES = ['./', 'index.html', 'style.css?v=5', 'manifest.json', 'icon-192.png', 'icon-512.png',
  ...['app', 'board', 'vision', 'games', 'demo', 'scene'].map((f) => `js/${f}.js?v=5`)];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('dartcam-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).catch(async () =>
      (await caches.match(e.request)) || (e.request.mode === 'navigate' && (await caches.match('./'))) || Response.error()),
  );
});
