/* Bushub Firmware Flasher offline support.
 * A new cache is populated completely during install. If any required file
 * cannot be fetched, installation fails and the previous worker/cache stays
 * available. This prevents a partial update from replacing the last working
 * offline version.
 */
const CACHE_PREFIX = 'bushub-flasher-';
const CACHE_NAME = `${CACHE_PREFIX}v0.2.7`;
const APP_FILES = [
  './',
  './index.html',
  './assets/favicon.svg?v=27',
  './assets/css/style.css?v=27',
  './assets/js/app.js?v=27',
  './assets/js/dfu.js?v=27',
  './firmware/manifest.json'
];

const scopeUrl = new URL(self.registration.scope);
const inScope = url => url.origin === scopeUrl.origin && url.pathname.startsWith(scopeUrl.pathname);

async function fetchFresh(url) {
  const response = await fetch(new Request(url, { cache: 'reload' }));
  if (!response.ok) throw new Error(`Unable to cache ${url}: HTTP ${response.status}`);
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      // Cache every application resource first; activation only follows when
      // all of them, including the current firmware binary, are available.
      for (const path of APP_FILES) {
        const url = new URL(path, scopeUrl);
        const response = await fetchFresh(url);
        await cache.put(url, response);
      }

      const manifestUrl = new URL('./firmware/manifest.json', scopeUrl);
      const manifestResponse = await cache.match(manifestUrl);
      const manifest = await manifestResponse.json();
      const firmwareFile = manifest?.firmware?.file;
      if (typeof firmwareFile !== 'string' || !firmwareFile || firmwareFile.startsWith('/')) {
        throw new Error('Firmware manifest contains an invalid file path.');
      }
      const firmwareUrl = new URL(firmwareFile, manifestUrl);
      if (!inScope(firmwareUrl) || firmwareUrl.origin !== scopeUrl.origin) {
        throw new Error('Firmware file is outside the application scope.');
      }
      const firmwareResponse = await fetchFresh(firmwareUrl);
      await cache.put(firmwareUrl, firmwareResponse);

      await self.skipWaiting();
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!inScope(url)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      // Network-first keeps the app and firmware current whenever online.
      const response = await fetch(request);
      if (response && response.ok) {
        await cache.put(request, response.clone());
      }
      if (response && response.ok) return response;
      const fallback = await cache.match(request);
      return fallback || response;
    } catch (error) {
      // Offline: use the most recently cached copy from the last complete build.
      const cached = await cache.match(request);
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const app = await cache.match(new URL('./index.html', scopeUrl));
        if (app) return app;
      }
      throw error;
    }
  })());
});
