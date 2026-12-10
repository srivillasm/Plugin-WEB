// Service worker: la app funciona sin conexión después de la primera visita (útil para practicar en cualquier lado).
// Estrategia "red primero": con internet siempre se ve lo último publicado; sin internet, lo guardado.
const CACHE = 'melodizador-v1';
const SHELL = ['./', 'index.html', 'css/app.css', 'js/app.js', 'js/audio.js', 'js/edits.js', 'js/midi.js', 'js/pianoroll.js',
  'js/song.js', 'js/theory.js', 'manifest.webmanifest', 'icon.svg', 'songs/index.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return; // solo este sitio
  e.respondWith(
    fetch(req).then((resp) => {
      if (resp.ok && resp.type === 'basic') {
        const copy = resp.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return resp;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || Response.error())),
  );
});
