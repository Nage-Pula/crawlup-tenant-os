// A small product analytics tracker for the renter app. Events wait in memory and go to POST /api/v1/analytics/track in batches.
// Only the feature keys the server allows for a renter login are used. Route paths only (the server collapses ids), never a name, phone,
// amount, UTR or text. Every call is safe when the network refuses: the tracker must never break the app.
import { track } from '../api/me.js';

const FLUSH_MS = 10000;
const MAX_BATCH = 25;
let queue = [];
let timer = null;
let session = null;

function sessionId() {
  if (!session) session = `t${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
  return session;
}

function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (queue.length === 0) return;
  const batch = queue.slice(0, MAX_BATCH);
  queue = queue.slice(MAX_BATCH);
  track(batch).catch(() => {});
  if (queue.length > 0) timer = setTimeout(flush, FLUSH_MS);
}

export function trackFeature(key, meta) {
  queue.push({ event_type: 'feature_used', feature_key: key, session_id: sessionId(), ...(meta ? { meta } : {}) });
  if (queue.length >= MAX_BATCH) flush();
  else if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

export function trackPage(path) {
  queue.push({ event_type: 'page_view', feature_key: 'page_view', session_id: sessionId(), page_path: path });
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

export function resetTracker() { queue = []; session = null; if (timer) { clearTimeout(timer); timer = null; } }
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
