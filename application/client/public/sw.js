// Keeps the app shell opening without a connection. Nothing under /api and no share page is ever stored: those are private.
const CACHE = 'burrow-shell-v1';
const LIMIT = 60;

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches
            .open(CACHE)
            .then((cache) =>
                cache.addAll(['/', '/theme.js', '/favicon.svg', '/manifest.webmanifest']),
            )
            .then(() => self.skipWaiting()),
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) =>
                Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
            )
            .then(() => self.clients.claim()),
    );
});

async function store(key, response) {
    const cache = await caches.open(CACHE);
    await cache.put(key, response);
    // Every release brings new file names; the oldest ones go so the cache cannot grow for ever.
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - LIMIT)).map((k) => cache.delete(k)));
}

// Hashed files never change, so the stored copy is always right.
async function fromCacheFirst(request) {
    const hit = await caches.match(request);
    if (hit) return hit;
    const response = await fetch(request);
    if (response.ok) await store(request, response.clone());
    return response;
}

// Pages come from the network, so a new release shows on the next load; the stored one is only for being offline.
async function page(request) {
    try {
        const response = await fetch(request);
        if (response.ok) await store('/', response.clone());
        return response;
    } catch (error) {
        const hit = await caches.match('/');
        if (hit) return hit;
        throw error;
    }
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/')) return;
    if (url.pathname.startsWith('/assets/')) event.respondWith(fromCacheFirst(request));
    else if (request.mode === 'navigate') event.respondWith(page(request));
});
