// public/sw.js
const CACHE_NAME = 'e-institute-shell-v7';
const MAX_RUNTIME_CACHE_ENTRIES = 90;

// Keep eager install precache lean (~100 kB) so slow mobile networks register fast;
// larger report images & PWA 512px icons cache lazily on first actual request.
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/theme-init.js',
  '/offline.html',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon.png',
];

const isSensitiveOrApiRequest = (request, url) => {
  if (request.method !== 'GET') return true;
  if (url.origin !== self.location.origin) return true;
  if (request.headers.has('authorization')) return true;
  const p = url.pathname;
  if (
    p.startsWith('/auth/') ||
    p.startsWith('/rest/') ||
    p.startsWith('/storage/') ||
    p.startsWith('/functions/') ||
    p.startsWith('/realtime/')
  ) {
    return true;
  }
  return false;
};

async function trimCache(cache, maxEntries) {
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const excess = keys.length - maxEntries;
  await Promise.all(keys.slice(0, excess).map((req) => cache.delete(req)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_URLS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith('e-institute-shell-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never cache Supabase, auth, storage, or non-GET requests
  if (isSensitiveOrApiRequest(request, url)) {
    return;
  }

  // Navigation requests: network-first with offline app-shell fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          }
          return response;
        })
        .catch(async () => {
          const cachedShell = await caches.match('/index.html');
          if (cachedShell) return cachedShell;
          const offlinePage = await caches.match('/offline.html');
          return offlinePage || Response.error();
        })
    );
    return;
  }

  // Content-hashed Vite /assets/ bundles are immutable: pure cache-first with zero duplicate network fetches
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          await cache.put(request, response.clone());
          void trimCache(cache, MAX_RUNTIME_CACHE_ENTRIES);
        }
        return response;
      })
    );
    return;
  }

  // Non-hashed static assets (/icons/*, /reports/*, manifest): cache-first + background refresh
  const isStaticAsset =
    url.pathname.startsWith('/icons/') ||
    url.pathname.startsWith('/reports/') ||
    /\.(js|css|png|jpg|jpeg|webp|svg|ico|webmanifest|woff2?)$/i.test(url.pathname);

  if (isStaticAsset) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              const copy = response.clone();
              caches.open(CACHE_NAME).then(async (cache) => {
                await cache.put(request, copy);
                void trimCache(cache, MAX_RUNTIME_CACHE_ENTRIES);
              });
            }
            return response;
          })
          .catch(() => cached);

        return cached || networkFetch;
      })
    );
  }
});
