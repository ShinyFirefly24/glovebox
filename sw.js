/* Makes Glovebox work offline.
   It always tries GitHub first, so newly uploaded files show up on the next
   open. There is no version number to change. Your records are not kept here. */
const CACHE = 'glovebox-files';
const FILES = ['./', 'index.html', 'styles.css', 'fonts.css', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(answer(event));
});

async function answer(event) {
  const request = event.request;
  const cache = await caches.open(CACHE);
  const saved = await cache.match(request, { ignoreSearch: true });
  const fresh = fetch(request.url, { cache: 'no-cache' }).then(async response => {
    if (response.ok) await cache.put(request.url.split('?')[0], response.clone());
    return response;
  });
  if (!saved) return fresh;
  event.waitUntil(fresh.catch(() => {}));
  // On a weak signal, stop waiting after 3 seconds and use the saved copy.
  const slow = new Promise(resolve => setTimeout(() => resolve(saved), 3000));
  return Promise.race([fresh.then(r => r.ok ? r : saved).catch(() => saved), slow]);
}
