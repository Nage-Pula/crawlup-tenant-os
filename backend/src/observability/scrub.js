'use strict';

// Removes secrets before anything leaves the process (Sentry) or is stored (system_event_log).
// Keys that look secret are replaced; free text is cleaned of Aadhaar numbers (12 digits, with or without spaces/dashes),
// bearer tokens and JWTs.
const SECRET_WORDS = ['password', 'passcode', 'passwd', 'secret', 'token', 'totp', 'otp', 'authorization', 'cookie', 'hash', 'aadhaar', 'aadhar', 'backup_code', 'backupcode', 'api_key', 'apikey', 'dsn', 'code'];
const KEEP = new Set(['pincode', 'event_code', 'status_code', 'error_code', 'code_name']);

function isSecretKey(key) {
  const k = String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  // Dotted telemetry keys such as http.response.status_code are kept by their last part.
  if (KEEP.has(k) || KEEP.has(k.split('.').pop())) return false;
  const words = k.split(/[^a-z0-9]+/).filter(Boolean);
  return SECRET_WORDS.some((w) => (w.includes('_') ? k.replace(/-/g, '_').includes(w) : words.includes(w) || k.includes(w) && w.length > 4));
}

function scrubString(s) {
  return String(s)
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, '[token]')
    .replace(/\bBearer\s+[\w.~+/=-]{8,}/gi, 'Bearer [token]')
    .replace(/\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g, (m) => (/^\d{12}$/.test(m.replace(/\D/g, '')) ? '[aadhaar]' : m));
}

function scrub(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubString(value.length > 2000 ? `${value.slice(0, 2000)}...` : value);
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth > 6) return '[deep]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => scrub(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = isSecretKey(k) ? '[redacted]' : scrub(v, depth + 1);
  return out;
}

// Sentry beforeSend / beforeBreadcrumb: drops request bodies, cookies and auth headers, then scrubs everything else.
function scrubSentryEvent(event) {
  if (event && event.request) {
    delete event.request.data;
    delete event.request.cookies;
    if (event.request.headers) event.request.headers = scrub(event.request.headers);
    if (event.request.query_string) event.request.query_string = '[redacted]';
  }
  if (event && event.user) event.user = { id: event.user.id };
  return scrub(event);
}

// Sentry structured logs: the message and every attribute are cleaned the same way as events. Attributes arrive as plain values.
function scrubSentryLog(log) {
  if (!log) return log;
  if (typeof log.message === 'string') log.message = scrubString(log.message.length > 2000 ? `${log.message.slice(0, 2000)}...` : log.message);
  if (log.attributes && typeof log.attributes === 'object') log.attributes = scrub(log.attributes);
  return log;
}

// Sentry transactions (traces). Request bodies, cookies, headers and queries never leave; span data is scrubbed key by key and
// URLs lose their query string. Spans are kept whole (the generic scrub would cut the list at 100).
const DROP_SPAN_KEY = /query|body|cookie|header|param/i;
const stripQuery = (u) => (typeof u === 'string' ? scrubString(u.split('?')[0]) : u);
function scrubSpanData(data) {
  if (!data || typeof data !== 'object') return data;
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (DROP_SPAN_KEY.test(k) || isSecretKey(k)) continue;
    out[k] = /(^|\.)(url|full|target|path)$/i.test(k) ? stripQuery(v) : scrub(v);
  }
  return out;
}
function scrubSentryTransaction(event) {
  if (!event) return event;
  if (event.request) {
    delete event.request.data; delete event.request.cookies; delete event.request.headers; delete event.request.query_string;
    if (event.request.url) event.request.url = stripQuery(event.request.url);
  }
  if (event.user) event.user = { id: event.user.id };
  if (typeof event.transaction === 'string') event.transaction = scrubString(event.transaction.split('?')[0]);
  if (event.contexts && event.contexts.trace && event.contexts.trace.data) event.contexts.trace.data = scrubSpanData(event.contexts.trace.data);
  if (Array.isArray(event.spans)) {
    event.spans = event.spans.map((sp) => ({ ...sp, description: typeof sp.description === 'string' ? scrubString(sp.description.split('?')[0]) : sp.description, data: scrubSpanData(sp.data) }));
  }
  if (event.breadcrumbs) event.breadcrumbs = undefined;
  return event;
}

module.exports = { scrub, scrubString, scrubSentryEvent, scrubSentryLog, scrubSentryTransaction, isSecretKey };
