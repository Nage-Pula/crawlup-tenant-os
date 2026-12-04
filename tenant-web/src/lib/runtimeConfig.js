import { API_BASE } from '../api/client.js';

// Non secret settings served by the API (GET /api/v1/public/runtime-config): browser Sentry DSN, maintenance flag.
// Never blocks the app: the page renders first, and a slow or failed answer just means the build time values are used. When the answer arrives, the
// app is told (subscribe), so a maintenance switch still shows without making every start wait for it.
let config = {};
const listeners = new Set();

export const getRuntimeConfig = () => config;
export const subscribeRuntimeConfig = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export async function loadRuntimeConfig(timeoutMs = 2500) {
  try {
    const res = await fetch(`${API_BASE}/api/v1/public/runtime-config`, { credentials: 'omit', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) { const j = await res.json(); if (j && typeof j === 'object') { config = j; listeners.forEach((fn) => fn()); } }
  } catch { /* offline or slow: keep the defaults */ }
  return config;
}
