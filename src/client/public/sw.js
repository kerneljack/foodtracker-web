// Service worker: caches the BUILT APP SHELL only (the page, its hashed scripts/styles, icons) so the
// installed app opens instantly and shows its own "can't reach the server" state offline.
// It never touches /api, never caches a non-GET, never caches another origin, and never stores
// anything a person typed or any of their data (docs/adr/0009: online-only, no offline writes).
const CACHE = 'foodtracker-shell-v1';
const SHELL = '/index.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const page = await fetch(SHELL, { cache: 'reload' });
      if (!page.ok) return;
      await cache.put(SHELL, page.clone());
      // The page names its own hashed bundles; fetch those too so the first offline start works.
      const html = await page.text();
      const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      await Promise.all(assets.map((url) => cache.add(url).catch(() => undefined)));
    })().then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // Not ours to cache: anything but a plain same-origin GET, and the whole API.
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.pathname === '/api' || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    // Network first (a new deploy shows up at once); the cached shell only when offline.
    event.respondWith(fetch(request).catch(() => caches.match(SHELL).then((hit) => hit ?? Response.error())));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    // Hashed file names never change content: cache first.
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ??
          fetch(request).then((response) => {
            if (response.ok && response.type === 'basic') {
              const copy = response.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
  // Everything else (icons, manifest) goes straight to the network.
});
