import * as Sentry from '@sentry/react';
import { API_BASE } from '../api/client.js';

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

const DROP_KEY = /query|body|cookie|header|param/i;
const noQuery = (u) => (typeof u === 'string' ? clean(u.split('?')[0].split('#')[0]) : u);

function cleanSpanData(data) {
  if (!data || typeof data !== 'object') return data;
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (DROP_KEY.test(k) || SECRET.test(k)) continue;
    out[k] = /(^|\.)(url|full|target|path)$/i.test(k) ? noQuery(v) : clean(v);
  }
  return out;
}

// Traces: no query strings, bodies, headers or cookies on the page, request or any span; URLs in span names lose their query too.
export function scrubTransaction(event) {
  if (event.request) { delete event.request.data; delete event.request.cookies; delete event.request.headers; delete event.request.query_string; if (event.request.url) event.request.url = noQuery(event.request.url); }
  if (event.user) event.user = { id: event.user.id };
  if (typeof event.transaction === 'string') event.transaction = noQuery(event.transaction);
  if (event.contexts && event.contexts.trace) event.contexts.trace.data = cleanSpanData(event.contexts.trace.data);
  if (Array.isArray(event.spans)) event.spans = event.spans.map((sp) => ({ ...sp, description: noQuery(sp.description), data: cleanSpanData(sp.data) }));
  event.breadcrumbs = undefined;
  return event;
}

// Logs: message and attributes cleaned like events.
export function scrubLog(log) {
  if (typeof log.message === 'string') log.message = clean(log.message);
  if (log.attributes) log.attributes = clean(log.attributes);
  return log;
}

// Starts only when a DSN is set: the one the API serves at boot (Platform > Settings), else the build time VITE_SENTRY_DSN.
// Trace sample rate: the one the API serves at boot (VITE_SENTRY_TRACES_SAMPLE_RATE in Platform > Settings), else the build time value, else 0.2.
const pickRate = (a, b) => {
  for (const v of [a, b]) { const n = Number(v); if (v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n >= 0 && n <= 1) return n; }
  return 0.2;
};

export function initSentry(runtimeDsn, runtimeRate) {
  const dsn = runtimeDsn || import.meta.env.VITE_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    sendDefaultPii: false,
    // Page loads, route changes and fetch/xhr calls become traces. The trace header is sent to our own API only (never third parties).
    integrations: [Sentry.browserTracingIntegration(), Sentry.consoleLoggingIntegration({ levels: ['warn', 'error'] })],
    tracesSampleRate: pickRate(runtimeRate, import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE),
    tracePropagationTargets: [API_BASE || window.location.origin],
    traceLifecycle: 'static', // SDK 11 streams spans by default and then ignores beforeSendTransaction
    enableLogs: true,
    beforeSendTransaction: scrubTransaction,
    beforeSendLog: scrubLog,
    beforeSend: scrubEvent,
    beforeBreadcrumb: (b) => (b.category === 'console' || b.category === 'ui.input' ? null : { ...b, data: clean(b.data) }),
  });
}
