// Service worker for the CrawlUP owner app. Built by vite-plugin-pwa (injectManifest).
//
// What it does:
//   1. Precaches the app shell and the built files, so the app opens without a network.
//   2. Sends API requests straight to the network. No API response is ever stored: no tenant, rent or account data offline.
//   3. Answers page navigations with the cached app shell, and with offline.html if the shell is missing.
//   4. A new version takes over at once and the page reloads one time (see lib/recovery.js), so an old page never asks for files that are gone.
//
// It does not use push, background sync or any storage of its own beyond the precache.
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL, matchPrecache } from 'workbox-precaching';
import { registerRoute, NavigationRoute, setCatchHandler } from 'workbox-routing';
import { NetworkOnly } from 'workbox-strategies';

// A new version takes over at once (skipWaiting here, clients.claim() in the activate handler below). The page then clears its caches and reloads once (src/lib/recovery.js), so nobody is left
// on an old page that asks for script files this release no longer has.
self.skipWaiting();

precacheAndRoute(self.__WB_MANIFEST);
cleanupOutdatedCaches();

// Every request whose path goes through /api/ is network only, on this origin or any other.
registerRoute(({ url }) => url.pathname.includes('/api/'), new NetworkOnly());
registerRoute(({ url }) => url.pathname.includes('/api/'), new NetworkOnly(), 'POST');
registerRoute(({ url }) => url.pathname.includes('/api/'), new NetworkOnly(), 'PATCH');
registerRoute(({ url }) => url.pathname.includes('/api/'), new NetworkOnly(), 'DELETE');

// Page navigations get the app shell. Paths with a file extension (manifest, icons, downloads) are left alone.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), {
  // /login-tenant and everything under /my/ is the renter app (nginx serves it), so the owner shell must never answer them. Without the /my/ rule an
  // owner worker already installed in the browser answered /my/home with the owner shell, which showed the owner 404 page.
  denylist: [/\/api\//, /\.[a-z0-9]+$/i, /^\/login-tenant\/?$/, /^\/my(\/|$)/],
}));

setCatchHandler(async ({ request }) => {
  if (request.destination === 'document') {
    const offline = await matchPrecache('offline.html');
    if (offline) return offline;
  }
  return Response.error();
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
