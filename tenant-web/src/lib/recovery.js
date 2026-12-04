// Stale build recovery. After a release, a phone or a desktop tab that still runs the old page asks for script files that no longer exist (a "preload
// error" or a failed dynamic import), or a new service worker takes over a page built for the old one. Either way the fix is the same: drop the caches the
// old build left behind and load the page once more. A sessionStorage stamp makes sure this happens once a minute at most, so a real outage (the server is
// down, not just stale) can never turn into a reload loop.
const STAMP = 'crawlup_recovery_at';
const WINDOW_MS = 60 * 1000;

function recentlyRecovered() {
  try {
    const at = Number(window.sessionStorage.getItem(STAMP) || 0);
    return Number.isFinite(at) && at > 0 && Date.now() - at < WINDOW_MS;
  } catch {
    return false;
  }
}

function stamp() {
  try { window.sessionStorage.setItem(STAMP, String(Date.now())); } catch { /* private mode: the page still reloads, just without the guard */ }
}

export async function clearStaleCaches() {
  try {
    if ('caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k)));
    }
  } catch { /* nothing to clear */ }
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch { /* nothing to unregister */ }
}

// Returns true when it started a reload, false when the guard says it already did in the last minute.
export async function recoverOnce() {
  if (recentlyRecovered()) return false;
  stamp();
  await clearStaleCaches();
  window.location.reload();
  return true;
}

const CHUNK_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|ChunkLoadError/i;

export function installRecovery() {
  if (typeof window === 'undefined') return;

  // Vite fires this when a lazy chunk or its CSS cannot be loaded. preventDefault stops the error from reaching the screen.
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    recoverOnce();
  });

  // Browsers that do not fire the Vite event reject the import() promise instead.
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event && event.reason;
    const text = reason && (reason.message || String(reason));
    if (text && CHUNK_ERROR.test(text)) {
      event.preventDefault();
      recoverOnce();
    }
  });

  // A new worker took control of a page that was opened by the old one. Only when there already was a worker at start: the very first install
  // claims the page too, and that must not reload anyone.
  if ('serviceWorker' in navigator) {
    // Only OUR worker counts. On tenant.crawlup.in the host app's worker (scope /) usually controls the page first; when this app's own worker
    // (/my/sw.js) then takes over, that is the very first install, not a new release, and must not wipe the caches and reload the page mid load.
    const own = new URL(`${import.meta.env.BASE_URL}sw.js`, window.location.origin).pathname;
    const current = navigator.serviceWorker.controller;
    let hadController = false;
    try { hadController = Boolean(current) && new URL(current.scriptURL).pathname === own; } catch { hadController = false; }
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || recentlyRecovered()) return;
      stamp();
      clearStaleCaches().then(() => window.location.reload());
    });
  }
}
