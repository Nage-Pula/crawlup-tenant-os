'use strict';

require('dotenv').config();

// Node 18 resolves localhost to ::1 first and does not fall back to IPv4, so connecting to a MySQL that listens on IPv4 only fails.
require('dns').setDefaultResultOrder('ipv4first');

process.env.TZ = process.env.TZ || 'UTC';

// Production is the default. Development behaviour needs NODE_ENV=development set explicitly.
const NODE_ENV = process.env.NODE_ENV || 'production';
process.env.NODE_ENV = NODE_ENV;
const IS_DEV = NODE_ENV === 'development';
const IS_PRODUCTION = NODE_ENV === 'production';

const { checkProductionEnv, formatProblems, jwtSecretProblem } = require('./envCheck');

if (IS_PRODUCTION) {
  // Production lists everything that is wrong at once, by name only (never a value).
  const problems = checkProductionEnv(process.env);
  if (problems.length > 0) throw new Error(formatProblems(problems));
} else {
  const required = ['DB_HOST', 'DB_USER', 'DB_NAME', 'JWT_SECRET'];
  for (const key of required) {
    if (!process.env[key]) {
      throw new Error(`Missing required environment variable: ${key}. Check your .env file.`);
    }
  }
  if (!IS_DEV) {
    const why = jwtSecretProblem(process.env.JWT_SECRET);
    if (why) throw new Error(`JWT_SECRET ${why}. Refusing to start.`);
  }
}

const STORAGE_DRIVER = String(process.env.STORAGE_DRIVER || 'local').trim();
if (STORAGE_DRIVER !== 'local' && STORAGE_DRIVER !== 's3') {
  throw new Error('STORAGE_DRIVER must be local or s3.');
}

function intEnv(name, fallback, min = 1) {
  const n = parseInt(process.env[name], 10);
  return Number.isInteger(n) && n >= min ? n : fallback;
}

function normalizePrefix(raw) {
  const cleaned = String(raw || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
  return cleaned ? `${cleaned}/` : '';
}

function parseOrigins(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const corsOrigins = parseOrigins(process.env.CORS_ORIGINS);
// In development the host app (5173) and the renter app (5174) run on their own ports.
if (IS_DEV) {
  for (const o of ['http://localhost:5173', 'http://localhost:5174']) if (!corsOrigins.includes(o)) corsOrigins.push(o);
}

// Lazy, because runtimeSettings loads the DB pool and the pool requires this file.
const rt = () => require('./runtimeSettings');
// The template names come from Platform > Message templates (the live approved template of a hook), else from the old runtime setting.
const reg = () => require('../modules/message_templates/registry');
let tenantAppUrlOverride; // only set by tests

module.exports = {
  NODE_ENV,
  IS_DEV,
  IS_PRODUCTION,
  PORT:              process.env.PORT              || 4000,
  // The address to listen on. Unset listens on every interface (development). Set 127.0.0.1 behind Nginx so only the proxy can reach the API.
  HOST:              process.env.HOST              || undefined,
  DB_HOST:           process.env.DB_HOST,
  DB_PORT:           Number(process.env.DB_PORT) || 3306,
  DB_USER:           process.env.DB_USER,
  DB_PASSWORD:       process.env.DB_PASSWORD       || '',
  DB_NAME:           process.env.DB_NAME,
  // TLS to the database (RDS). DB_SSL=true verifies the server certificate against the CA bundle at DB_SSL_CA. See src/db/ssl.js.
  DB_SSL:            String(process.env.DB_SSL || '').trim().toLowerCase() === 'true',
  DB_SSL_CA:         process.env.DB_SSL_CA         || '',
  // Most connections the pool opens. Keep it under the RDS max_connections divided by the number of API processes.
  DB_POOL_LIMIT:     intEnv('DB_POOL_LIMIT', 10),
  JWT_SECRET:        process.env.JWT_SECRET,
  // A sign in lasts SESSION_IDLE_MINUTES (never under 60) after the last activity. While the person keeps using the app, the server hands out
  // a fresh token (see requireAuth), so they are not asked for an authenticator code again, up to SESSION_MAX_HOURS from the sign in.
  SESSION_IDLE_MINUTES: Math.max(60, intEnv('SESSION_IDLE_MINUTES', 60, 0)),
  SESSION_MAX_HOURS:    Math.max(1, intEnv('SESSION_MAX_HOURS', 168, 0)),
  // Hot reloadable settings (Platform > Settings): read through the vault on every access, so a Save applies without a restart.
  get OTP_EXP_MINUTES() { return rt().getInt('OTP_EXPIRY_MINUTES'); },
  get TRUSTED_DEVICE_DAYS() { return rt().getInt('TRUSTED_DEVICE_DAYS'); },
  // Secret mixed into the stored hash of a WhatsApp code. Falls back to a value derived from JWT_SECRET, so it is never empty.
  OTP_PEPPER:        process.env.OTP_PEPPER || `otp-pepper:${process.env.JWT_SECRET}`,
  // WhatsApp Cloud API (Meta). Without an access token nothing is sent: development logs a notice, production fails the send.
  WHATSAPP: {
    get phoneNumberId() { return rt().get('WHATSAPP_PHONE_NUMBER_ID'); },
    get accessToken() { return rt().get('WHATSAPP_ACCESS_TOKEN'); },
    get otpTemplate() { return reg().nameFor('otp'); },
    get wabaId() { return rt().get('WHATSAPP_WABA_ID'); },
    get reminderTemplate() { return reg().nameFor('rent_reminder'); },
    get receiptTemplate() { return reg().nameFor('receipt_confirmation'); },
    get loginLinkTemplate() { return reg().nameFor('login_link'); },
    get loginPasswordTemplate() { return reg().nameFor('login_password'); },
    get inviteTemplate() { return reg().nameFor('tenant_invite'); },
    get rentDueTemplate() { return reg().nameFor('rent_due'); },
    get payRequestTemplate() { return reg().nameFor('pay_request'); },
    get verifyToken() { return rt().get('WHATSAPP_VERIFY_TOKEN'); },
    get appSecret() { return rt().get('WHATSAPP_APP_SECRET'); },
    // Not in the vault: rarely changed.
    // Language code of the utility templates (reminder, receipt, login link). Must match the language the template was approved in (en, en_US ...).
    get templateLang() { return String(rt().get('WHATSAPP_TEMPLATE_LANG') || 'en').trim(); },
    otpLang:       String(process.env.WHATSAPP_OTP_TEMPLATE_LANG || 'en').trim(),
    apiVersion:    String(process.env.WHATSAPP_API_VERSION || 'v21.0').trim(),
  },

  DEV_OTP_ENABLED:   IS_DEV && process.env.ALLOW_DEV_OTP === 'true',
  DEV_SIGNUP_ENABLED: IS_DEV && process.env.ALLOW_DEV_OTP === 'true' && process.env.ALLOW_DEV_SIGNUP === 'true',
  ALLOW_INTERNATIONAL_PHONES: process.env.ALLOW_INTERNATIONAL_PHONES === 'true',
  // Seconds the active user and account check is cached per user. Never above 60.
  AUTH_CACHE_TTL_SECONDS: Math.min(60, intEnv('AUTH_CACHE_TTL_SECONDS', 60, 0)),
  CORS_ORIGINS:      corsOrigins,
  TRUST_PROXY_HOPS:  intEnv('TRUST_PROXY_HOPS', 1, 0),

  // Where payment screenshots are kept. STORAGE_DRIVER=local keeps files in STORAGE_DIR, STORAGE_DRIVER=s3 keeps them in a private bucket.
  STORAGE_DRIVER,
  S3_BUCKET:         String(process.env.S3_BUCKET || '').trim(),
  AWS_REGION:        String(process.env.AWS_REGION || '').trim(),
  // Optional folder inside the bucket, for example pay/ . Leading slashes are dropped and one trailing slash is added.
  S3_PREFIX:         normalizePrefix(process.env.S3_PREFIX),
  // The local driver folder, outside any web root. Required in production when STORAGE_DRIVER is local.
  // Outside production a folder in the home directory is used when STORAGE_DIR is not set.
  STORAGE_DIR:       process.env.STORAGE_DIR || (IS_PRODUCTION ? '' : require('path').join(require('os').homedir(), 'rental-saas-dev-files')),
  // The origin (and base path) of the web app, for pay links: https://app.example.com or https://example.com/owner. No trailing slash.
  get APP_BASE_URL() { return rt().get('APP_BASE_URL') || (IS_PRODUCTION ? '' : 'http://localhost:5173'); },
  // The origin of the tenant (renter) app, for the invite text the owner sends. No trailing slash. Optional.
  // May also be set in Platform > Settings. A bare origin, /my or /login-tenant all work: only its origin is used (see utils/appUrls.js).
  get TENANT_APP_URL() { return tenantAppUrlOverride !== undefined ? tenantAppUrlOverride : rt().get('TENANT_APP_URL'); },
  set TENANT_APP_URL(v) { tenantAppUrlOverride = v; },
  get API_BASE_URL() { return rt().get('API_BASE_URL'); },

  // The self hosted OCR service (ocr-service/). Optional: when it is down or unset, scans answer ocr_available false and people type the values.
  OCR_SERVICE_URL:   String(process.env.OCR_SERVICE_URL || 'http://127.0.0.1:8001').trim().replace(/\/+$/, ''),
  OCR_INTERNAL_KEY:  process.env.OCR_INTERNAL_KEY || '',
  // OCR on a CPU takes a few seconds; a service that does not answer in this time counts as down.
  OCR_TIMEOUT_MS:    intEnv('OCR_TIMEOUT_MS', 25000, 500),

  RATE_LIMIT: {
    // Public pay link routes (no login): stricter than the login routes. Per IP and per link token, in one window.
    publicIpMax:       intEnv('RATE_LIMIT_PUBLIC_IP_MAX', 30),
    publicTokenMax:    intEnv('RATE_LIMIT_PUBLIC_TOKEN_MAX', 20),
    publicSubmitIpMax: intEnv('RATE_LIMIT_PUBLIC_SUBMIT_IP_MAX', 10),
    publicSubmitTokenMax: intEnv('RATE_LIMIT_PUBLIC_SUBMIT_TOKEN_MAX', 6),
    publicWindowMs:    intEnv('RATE_LIMIT_PUBLIC_WINDOW_SECONDS', 15 * 60) * 1000,
    // The lead form of the company site: far stricter than login, per IP, in one hour.
    leadIpMax:         intEnv('RATE_LIMIT_LEAD_IP_MAX', 5),
    leadWindowMs:      intEnv('RATE_LIMIT_LEAD_WINDOW_SECONDS', 60 * 60) * 1000,
    authMax:      intEnv('RATE_LIMIT_AUTH_MAX', 30),
    authIpMax:    intEnv('RATE_LIMIT_AUTH_IP_MAX', 300),
    authWindowMs: intEnv('RATE_LIMIT_AUTH_WINDOW_SECONDS', 15 * 60) * 1000,
    apiMax:       intEnv('RATE_LIMIT_API_MAX', 600),
    apiUserMax:   intEnv('RATE_LIMIT_API_USER_MAX', 1000),
    apiWindowMs:  intEnv('RATE_LIMIT_API_WINDOW_SECONDS', 15 * 60) * 1000,
  },
};
