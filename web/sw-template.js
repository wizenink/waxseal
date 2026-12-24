// Generated at build time by vite.config.ts (serviceWorker plugin). Cache-first, offline.
// Only same-origin GETs are ever handled; there is nothing else to talk to.
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;

// A missing file is answered with the app's page (status 200), not a 404. Right after a
// deploy, a request can briefly reach the previous deployment, which doesn't have this
// version's files yet: storing that page as a script would break the update. So every file
// is checked, and refetched past the HTTP cache once (assets are cached as immutable); if
// it is still wrong, the install fails, this version keeps running, and the browser tries
// the update again later.
const isPage = (url) => {
  const path = new URL(url, self.location.href).pathname;
  return path.endsWith('/') || path.endsWith('.html');
};
const looksRight = (url, res) => res.ok && (isPage(url) || !(res.headers.get('content-type') || '').includes('text/html'));

async function fetchChecked(url) {
  const res = await fetch(url);
  if (looksRight(url, res)) return res;
  const again = await fetch(url, { cache: 'reload' });
  if (looksRight(url, again)) return again;
  throw new Error(`unexpected response for ${url}`);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const responses = await Promise.all(PRECACHE.map(fetchChecked));
      const cache = await caches.open(VERSION);
      await Promise.all(PRECACHE.map((url, i) => cache.put(url, responses[i])));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    (async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const shell = await caches.match('./index.html');
        if (shell) return shell;
      }
      return fetch(req);
    })(),
  );
});
