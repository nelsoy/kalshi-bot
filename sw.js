const V = 'kbot-v4', FILES = ['./', './index.html', './core.js', './app.js', './manifest.json', './icon.svg'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(V).then((c) => c.addAll(FILES))));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k))))));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin) return; // nunca cachear APIs externas
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
