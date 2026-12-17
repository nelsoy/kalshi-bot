// Red primero: siempre intenta bajar la versión más nueva; usa la copia guardada solo sin internet.
const V = 'kbot-v10', FILES = ['./', './index.html', './core.js', './app.js', './manifest.json', './icon.svg'];
self.addEventListener('install', (e) => e.waitUntil(
  caches.open(V).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())
));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || e.request.method !== 'GET') return; // nunca cachear APIs externas
  e.respondWith(
    fetch(e.request.url, { cache: 'no-store' })
      .then((r) => { if (r.ok) { const c = r.clone(); caches.open(V).then((ca) => ca.put(e.request, c)); } return r; })
      .catch(() => caches.match(e.request).then((r) => r || caches.match('./index.html')))
  );
});
