// In house product analytics tracker (separate from the Gainsight PX tag in px.js). Events wait in memory and go to
// POST /api/v1/analytics/track every 10 seconds, in batches of at most 25, and when the tab is hidden.
//
// The tab-hide flush uses fetch with keepalive instead of navigator.sendBeacon: sendBeacon cannot send the Authorization header, and
// the token must not travel in the URL or the body. keepalive survives the page going away the same way.
// Only the route path (the server collapses ids), a feature key and small non personal meta are sent. Every call is safe when
// the network or the server refuses: the tracker must never break the app.
import { API_BASE, getToken } from '../api/client.js';

const FLUSH_MS = 10000;
const MAX_BATCH = 25;
const MAX_QUEUE = 200;

let queue = [];
let timer = null;
let enabled = false;
let session = null;
let page = null; // { path, shownAt, visibleMs, resumed }

function sessionId() {
  if (session) return session;
  try { session = sessionStorage.getItem('crawlup_px_session'); } catch { session = null; }
  if (!session) {
    session = (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).slice(0, 64);
    try { sessionStorage.setItem('crawlup_px_session', session); } catch { /* storage unavailable */ }
  }
  return session;
}

function push(event) {
  if (!enabled) return;
  if (queue.length >= MAX_QUEUE) queue.shift();
  queue.push({ session_id: sessionId(), ...event });
}

function send(events, keepalive) {
  const token = getToken();
  if (!token || events.length === 0) return;
  try {
    fetch(`${API_BASE}/api/v1/analytics/track`, {
      method: 'POST', keepalive, credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
    }).then((res) => {
      // Signed out, a support (read only) session, or a role without analytics: stop until the next page load.
      if (res.status === 401 || res.status === 403) stopPxTracker();
    }).catch(() => { /* offline: the batch is dropped */ });
  } catch { /* the tracker must never break the app */ }
}

export function flushPx(keepalive = false) {
  while (queue.length > 0) send(queue.splice(0, MAX_BATCH), keepalive);
}

// Closes the time on the current page into one page_view event.
function closePage() {
  if (!page) return;
  const now = Date.now();
  if (page.shownAt) page.visibleMs += now - page.shownAt;
  push({ event_type: 'page_view', feature_key: 'page_view', page_path: page.path, duration_sec: Math.round(page.visibleMs / 1000), ...(page.resumed ? { meta: { resumed: true } } : {}) });
  page = null;
}

function onVisibility() {
  if (!enabled) return;
  if (document.visibilityState === 'hidden') {
    if (page) {
      const path = page.path;
      closePage();
      page = { path, shownAt: 0, visibleMs: 0, resumed: true }; // the same page, time starts again when the tab is shown
    }
    flushPx(true);
  } else if (page) {
    page.shownAt = Date.now();
  }
}

export function startPxTracker() {
  if (enabled || typeof window === 'undefined') return;
  enabled = true;
  timer = setInterval(() => flushPx(false), FLUSH_MS);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onVisibility);
}

export function stopPxTracker() {
  if (!enabled) return;
  enabled = false;
  queue = [];
  page = null;
  if (timer) clearInterval(timer);
  timer = null;
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('pagehide', onVisibility);
}

// Call on every route change.
export function trackPageView(path) {
  if (!enabled) return;
  closePage();
  page = { path, shownAt: document.visibilityState === 'visible' ? Date.now() : 0, visibleMs: 0, resumed: false };
}

// trackFeature('tenant_added', { property_type: 'pg' }). The key must be one the server allows (analytics/track.service.js).
export function trackFeature(featureKey, meta, eventType = 'feature_used') {
  push({ event_type: eventType, feature_key: featureKey, ...(meta ? { meta } : {}) });
}
