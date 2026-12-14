// Bump CACHE_NAME every time you deploy changed files. It's the only thing that
// makes a returning visitor's browser reinstall this worker and refetch ASSETS.
const CACHE_NAME = 'atlas-cache-v6';
const ASSETS = [
    './',
    './index.html',
    './styles.css',
    './app.js',
    './manifest.json',
    './cricket_atlas.json',
    './privacy.html',
    './delete-account.html',
    './icon-192.png',
    './icon-512.png',
    './apple-touch-icon.png',
    './audio/ui_click.mp3',
    './audio/bat_hit.mp3',
    './audio/crowd_groan.mp3',
    'https://fonts.googleapis.com/css2?family=Anton&family=Outfit:wght@400;500;600;700;800&display=swap',
    'https://www.gstatic.com/firebasejs/10.10.0/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/10.10.0/firebase-auth-compat.js',
    'https://www.gstatic.com/firebasejs/10.10.0/firebase-database-compat.js'
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(cache =>
            // cache each asset independently: a single 404 (e.g. a missing icon
            // or audio file) must not fail the whole install like cache.addAll does.
            Promise.allSettled(ASSETS.map(url =>
                cache.add(url).catch(err => console.warn('[sw] skipped caching', url, err))
            ))
        )
    );
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys => Promise.all(
            keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key))
        ))
    );
    self.clients.claim();
});

// cache-first for the app shell; everything else (Firebase, Wikipedia lookups,
// ads) goes straight to the network. Non-GET requests are never intercepted.
self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;
    event.respondWith(
        caches.match(event.request).then(response =>
            response || fetch(event.request).catch(() => Response.error())
        )
    );
});
