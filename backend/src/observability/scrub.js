'use strict';

// Removes secrets before anything leaves the process (Sentry) or is stored (system_event_log).
// Keys that look secret are replaced; free text is cleaned of Aadhaar numbers (12 digits, with or without spaces/dashes),
// bearer tokens and JWTs.
const SECRET_WORDS = ['password', 'passcode', 'passwd', 'secret', 'token', 'totp', 'otp', 'authorization', 'cookie', 'hash', 'aadhaar', 'aadhar', 'backup_code', 'backupcode', 'api_key', 'apikey', 'dsn', 'code'];
const KEEP = new Set(['pincode', 'event_code', 'status_code', 'error_code', 'code_name']);

function isSecretKey(key) {
  const k = String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  if (KEEP.has(k)) return false;
  const words = k.split(/[^a-z0-9]+/).filter(Boolean);
  return SECRET_WORDS.some((w) => (w.includes('_') ? k.includes(w) : words.includes(w) || k.includes(w) && w.length > 4));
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

module.exports = { scrub, scrubString, scrubSentryEvent, isSecretKey };
