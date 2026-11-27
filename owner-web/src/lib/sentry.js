import * as Sentry from '@sentry/react';

const SECRET = /password|passwd|secret|token|totp|otp|authorization|cookie|aadhaar|aadhar|backup/i;
const AADHAAR = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g;
const BEARER = /Bearer\s+[\w.~+/=-]{8,}/gi;

function clean(v, depth = 0) {
  if (typeof v === 'string') return v.replace(BEARER, 'Bearer [token]').replace(AADHAAR, '[aadhaar]');
  if (v === null || typeof v !== 'object') return v;
  if (depth > 6) return '[deep]';
  if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) out[k] = SECRET.test(k) ? '[redacted]' : clean(val, depth + 1);
  return out;
}

export function scrubEvent(event) {
  if (event.request) { delete event.request.data; delete event.request.cookies; delete event.request.headers; }
  if (event.user) event.user = { id: event.user.id };
  return clean(event);
}

// Starts only when a DSN is set: the one the API serves at boot (Platform > Settings), else the build time VITE_SENTRY_DSN.
export function initSentry(runtimeDsn) {
  const dsn = runtimeDsn || import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    sendDefaultPii: false,
    beforeSend: scrubEvent,
    beforeBreadcrumb: (b) => (b.category === 'console' || b.category === 'ui.input' ? null : { ...b, data: clean(b.data) }),
  });
}
