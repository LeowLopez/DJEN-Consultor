/*
 * Service worker: offline app shell.
 *
 * - Pages: network first, cache as fallback (users get updates when online).
 * - Static assets: cache first; the cache name changes on every release.
 * - DJEN API calls are cross-origin and never touched: results are personal
 *   data and live only in IndexedDB, under the page's control.
 */

const VERSION = 'v2.0.0';
const CACHE = `djen-shell-${VERSION}`;

const SHELL = [
    './',
    './index.html',
    './consulta.html',
    './sobre.html',
    './contato.html',
    './acessibilidade.html',
    './manifest.webmanifest',
    './css/styles.css',
    './js/theme-init.js',
    './js/app.js',
    './js/api.js',
    './js/consulta.js',
    './js/export.js',
    './js/model.js',
    './js/sanitize.js',
    './js/search-state.js',
    './js/storage.js',
    './js/utils.js',
    './vendor/jspdf.umd.min.js',
    './assets/icons.svg',
    './assets/icons/icon.svg',
    './assets/icons/icon-192.png',
    './assets/icons/icon-512.png',
    './assets/icons/icon-maskable-512.png',
    './assets/icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((k) => k.startsWith('djen-shell-') && k !== CACHE).map((k) => caches.delete(k)));
        await self.clients.claim();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return; // API and external links go straight to the network

    if (request.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const fresh = await fetch(request);
                const cache = await caches.open(CACHE);
                if (fresh.ok) cache.put(url.origin + url.pathname, fresh.clone());
                return fresh;
            } catch {
                const cached = await caches.match(request, { ignoreSearch: true });
                return cached || caches.match('./consulta.html');
            }
        })());
        return;
    }

    event.respondWith((async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
            const cache = await caches.open(CACHE);
            cache.put(request, response.clone());
        }
        return response;
    })());
});
