'use strict';

const pool = require('../../db/pool');

// Product analytics ingest. Validation is strict and synchronous (a bad batch is a 400), the insert is fire and forget so the UI never waits.
const EVENT_TYPES = ['page_view', 'feature_used', 'onboarding_step', 'cta_click'];
const MAX_BATCH = 25;

// Only these keys are ever stored. Adding a feature means adding its key here and in owner-web.
const FEATURE_KEYS = new Set([
  'page_view', 'dashboard_view', 'reports_view', 'system_logs_viewed',
  'property_created', 'room_added', 'tenant_added', 'tenant_imported',
  'payment_recorded', 'payment_verified', 'payment_rejected',
  'ocr_scan_payment', 'ocr_scan_id',
  'upi_qr_shared', 'whatsapp_reminder_sent', 'whatsapp_receipt_shared',
  // Brick TA: the tenant app. A tenant login may send only these (and page_view).
  'tenant_login', 'tenant_home_view', 'tenant_pay_opened', 'tenant_utr_submitted', 'tenant_scan_used', 'tenant_request_created', 'tenant_bills_view', 'tenant_receipt_viewed',
]);
const TENANT_KEYS = new Set(['page_view', 'tenant_login', 'tenant_home_view', 'tenant_pay_opened', 'tenant_utr_submitted', 'tenant_scan_used', 'tenant_request_created', 'tenant_bills_view', 'tenant_receipt_viewed']);

const META_KEY = /^[a-z][a-z0-9_]{0,29}$/;
const PII_KEY = /name|phone|mobile|email|address|upi|vpa|utr|token|secret|password|otp|aadhaar|pan|gst|note|text/i;
const MAX_META_KEYS = 8;

class TrackError extends Error {}

// Flat, small, non personal. A key that sounds personal, or a value that looks like a phone number, an email or a long id, is dropped.
function cleanMeta(meta) {
  if (meta === undefined || meta === null) return null;
  if (typeof meta !== 'object' || Array.isArray(meta)) throw new TrackError('meta must be an object');
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (Object.keys(out).length >= MAX_META_KEYS) break;
    if (!META_KEY.test(k) || PII_KEY.test(k)) continue;
    if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && v.length <= 40 && !/@|\d{8,}/.test(v)) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

function cleanPath(p) {
  if (p === undefined || p === null || p === '') return null;
  if (typeof p !== 'string') throw new TrackError('page_path must be a string');
  // The path only: no query, no fragment, and ids in the path (UUIDs, long numbers) are collapsed so no record id is stored.
  return p.split(/[?#]/)[0].slice(0, 255).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id').replace(/\/\d{3,}/g, '/:id');
}

function cleanEvent(e, fallbackSession) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw new TrackError('each event must be an object');
  if (!EVENT_TYPES.includes(e.event_type)) throw new TrackError('event_type is invalid');
  if (typeof e.feature_key !== 'string' || !FEATURE_KEYS.has(e.feature_key)) throw new TrackError('feature_key is not allowed');
  const session = e.session_id === undefined ? fallbackSession : e.session_id;
  if (typeof session !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(session)) throw new TrackError('session_id is invalid');
  let dur = 0;
  if (e.duration_sec !== undefined && e.duration_sec !== null) {
    if (!Number.isFinite(e.duration_sec) || e.duration_sec < 0) throw new TrackError('duration_sec is invalid');
    dur = Math.min(Math.floor(e.duration_sec), 4 * 3600);
  }
  return { type: e.event_type, key: e.feature_key, session, path: cleanPath(e.page_path), dur, meta: cleanMeta(e.meta) };
}

// body: a single event, or { events: [...], session_id? } with at most 25. Returns the cleaned rows.
function validateBatch(body, role) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TrackError('body must be an object');
  const list = Array.isArray(body.events) ? body.events : [body];
  if (list.length === 0) throw new TrackError('events is empty');
  if (list.length > MAX_BATCH) throw new TrackError(`at most ${MAX_BATCH} events per batch`);
  const rows = list.map((e) => cleanEvent(e, body.session_id));
  if (role === 'tenant' && rows.some((r) => !TENANT_KEYS.has(r.key))) throw new TrackError('feature_key is not allowed');
  return rows;
}

// Never throws and never waits.
function insertEvents(ctx, rows) {
  try {
    const values = rows.map((r) => [ctx.ownerAccountId, ctx.userId || null, r.session, r.type, r.key, r.path, r.dur, r.meta ? JSON.stringify(r.meta) : null]);
    pool.query(
      'INSERT INTO `px_analytics_event` (`owner_account_id`, `user_id`, `session_id`, `event_type`, `feature_key`, `page_path`, `duration_sec`, `meta_json`, `created_at`) VALUES ?',
      [values.map((v) => [...v, new Date()])]
    ).catch((err) => console.warn(`px event write failed code=${err && err.code}`));
  } catch (err) {
    console.warn(`px event write failed code=${err && err.code}`);
  }
}

module.exports = { validateBatch, insertEvents, TrackError, FEATURE_KEYS, TENANT_KEYS, MAX_BATCH };
