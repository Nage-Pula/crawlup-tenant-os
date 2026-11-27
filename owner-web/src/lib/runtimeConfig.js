import { API_BASE } from '../api/client.js';

// Non secret settings served by the API at boot (GET /api/v1/public/runtime-config): browser Sentry DSN, maintenance flag.
// Never blocks the app: a slow or failed answer means the build time values are used.
let config = {};

export const getRuntimeConfig = () => config;

export async function loadRuntimeConfig(timeoutMs = 2500) {
  try {
    const res = await fetch(`${API_BASE}/api/v1/public/runtime-config`, { credentials: 'omit', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) { const j = await res.json(); if (j && typeof j === 'object') config = j; }
  } catch { /* offline or slow: keep the defaults */ }
  return config;
}
