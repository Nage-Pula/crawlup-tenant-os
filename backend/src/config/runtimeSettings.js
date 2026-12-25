'use strict';

// The runtime settings vault. Settings that used to be .env values live in system_runtime_setting (AES-256-GCM, key APP_ENCRYPTION_KEY).
// Lookup order for every key: database row, then the .env value of the same name (so an old server keeps working), then the default.
// get() is synchronous and reads an in-memory cache, so callers need no await. Save() reloads the cache at once (hot reload, no restart),
// and a cache older than REFRESH_MS is reloaded in the background so a second API process catches up too.
// This file must not require ./env (env.js requires this file) and loads the DB pool lazily.

const crypto = require('crypto');

const REFRESH_MS = 30 * 1000;
const CATEGORIES = [
  { key: 'whatsapp', label: 'WhatsApp Cloud API' },
  { key: 'auth', label: 'Sign in with Google' },
  { key: 'observability', label: 'Observability & Alerts' },
  { key: 'email', label: 'Email / SMTP' },
  { key: 'platform', label: 'Platform Controls' },
];

const NAME = /^[A-Za-z0-9_]{1,512}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;

// type: text | name | host | url | dsn | slack | int | bool | rate.  secret: masked in the UI.  public: served by the public runtime-config route.
const DEFS = [
  { key: 'WHATSAPP_ACCESS_TOKEN', category: 'whatsapp', secret: true, type: 'text', max: 600, test: 'whatsapp', description: 'Permanent System User token from Meta Business settings.' },
  { key: 'WHATSAPP_PHONE_NUMBER_ID', category: 'whatsapp', type: 'name', description: 'Phone number id of the sending WhatsApp number.' },
  { key: 'WHATSAPP_WABA_ID', category: 'whatsapp', type: 'name', description: 'WhatsApp Business Account id.' },
  { key: 'WHATSAPP_OTP_TEMPLATE_NAME', category: 'whatsapp', type: 'name', def: 'crawlup_login_otp', description: 'Approved authentication template for sign in codes.' },
  { key: 'WHATSAPP_TEMPLATE_LANG', category: 'whatsapp', type: 'name', def: 'en', description: 'Language code the utility templates (reminder, receipt, login link) were approved in, for example en or en_US. A wrong code gives Meta error 132001 (template name does not exist in the translation).' },
  { key: 'WHATSAPP_REMINDER_TEMPLATE_NAME', category: 'whatsapp', type: 'name', def: 'rent_reminder_upi', description: 'Approved utility template for rent reminders.' },
  { key: 'WHATSAPP_RECEIPT_TEMPLATE_NAME', category: 'whatsapp', type: 'name', def: 'rent_receipt_confirmed', description: 'Approved utility template for payment receipts.' },
  { key: 'WHATSAPP_LOGIN_LINK_TEMPLATE_NAME', category: 'whatsapp', type: 'name', def: 'tenant_app_login_link', description: 'Approved utility template for the tenant app login link ({{1}} first name, {{2}} app link).' },
  { key: 'WHATSAPP_LOGIN_PASSWORD_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Optional approved utility template for the FIRST login message that also carries the starting password ({{1}} first name, {{2}} app link, {{3}} password). Empty: the password goes only inside the 24 hour window (free message); outside it the plain login link template is sent and the host shares the password.' },
  { key: 'WHATSAPP_INVITE_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for the tenant app invite (crawlup_residency_portal_v2, quick reply Get Login Details, no credentials). Filled in by the WhatsApp hub Sync button. {{1}} name, {{2}} property and unit.' },
  { key: 'WHATSAPP_RENT_DUE_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for rent reminders with a Pay Dues button (crawlup_rent_due_v1). Filled in by the WhatsApp hub Sync button. {{1}} name, {{2}} amount, {{3}} unit, {{4}} property; button suffix is the pay token.' },
  { key: 'WHATSAPP_PAY_REQUEST_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for the host Payment link button (crawlup_pay_request_v2, quick reply Please Pay, no UPI id inside). Used by the Payment link button and the automatic reminders. Filled in by the WhatsApp hub Sync button. {{1}} name, {{2}} friendly lead sentence, {{3}} amount, {{4}} unit, {{5}} property.' },
  { key: 'WHATSAPP_UTILITY_BILL_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for sub meter bill notices. Normally managed in Platform > Message templates.' },
  { key: 'WHATSAPP_TICKET_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for ticket alerts outside the 24 hour window. Normally managed in Platform > Message templates.' },
  { key: 'WHATSAPP_ROOM_ALERT_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for urgent room alerts outside the 24 hour window. Normally managed in Platform > Message templates.' },
  { key: 'WHATSAPP_MONTHLY_STATEMENT_TEMPLATE_NAME', category: 'whatsapp', type: 'name', description: 'Approved utility template for the monthly statement to the owner. Normally managed in Platform > Message templates.' },
  { key: 'WHATSAPP_VERIFY_TOKEN', category: 'whatsapp', secret: true, type: 'text', max: 200, envAlias: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN', description: 'Webhook verify token: any random string you choose. Enter the same value as "Verify token" in the Meta dashboard (WhatsApp, Configuration, Webhook).' },
  { key: 'WHATSAPP_APP_SECRET', category: 'whatsapp', secret: true, type: 'text', max: 200, description: 'Meta app secret (App settings, Basic, App secret). Used to verify the signature of webhook calls. Empty: signatures are not checked.' },

  { key: 'META_APP_ID', category: 'whatsapp', type: 'name', description: 'Meta app id used by Embedded Signup (WhatsApp gateway). Needs WHATSAPP_APP_SECRET of the same app.' },
  { key: 'META_CONFIG_ID', category: 'whatsapp', type: 'name', description: 'Configuration id of Facebook Login for Business (WhatsApp Embedded Signup). Empty: hosts connect their number by hand.' },
  { key: 'WHATSAPP_BSP_PLATFORM_FALLBACK', category: 'whatsapp', type: 'bool', def: 'false', description: 'On: an API caller with no number of their own may send their own approved templates from the platform number. Leave off unless you accept their messages under your number and bill.' },
  { key: 'GOOGLE_CLIENT_ID', category: 'auth', type: 'text', max: 200, description: 'Google OAuth client id (Google Cloud Console, Credentials, OAuth client ID, Web application). A client id is public by design. Empty: the Google button is hidden.' },
  { key: 'GOOGLE_CLIENT_SECRET', category: 'auth', secret: true, type: 'text', max: 200, description: 'Google OAuth client secret. Stored for a server side code flow; the sign in button (ID token flow) does not need it.' },

  { key: 'SENTRY_DSN', category: 'observability', secret: true, type: 'dsn', test: 'sentry', description: 'API error reporting. Applied at once on save.' },
  { key: 'VITE_SENTRY_DSN', category: 'observability', public: true, type: 'dsn', description: 'Browser error reporting for owner-web. A DSN is public by design, so it is served to the app at boot.' },
  { key: 'OCR_SENTRY_DSN', category: 'observability', secret: true, type: 'dsn', description: 'OCR service error reporting. The OCR service is a separate Python process and still reads its own .env (see notes).' },
  { key: 'SENTRY_TRACES_SAMPLE_RATE', category: 'observability', type: 'rate', def: '0.2', description: 'API traces (performance): share of requests traced, 0 to 1. 0 turns tracing off. Applied at once on save.' },
  { key: 'SENTRY_LOGS_ENABLED', category: 'observability', type: 'bool', def: 'true', description: 'Send API logs (system events, request lines, console warnings) to Sentry Logs. Applied at once on save.' },
  { key: 'VITE_SENTRY_TRACES_SAMPLE_RATE', category: 'observability', public: true, type: 'rate', def: '0.2', description: 'Browser traces for owner-web, 0 to 1. Read at app start, so users get it on their next page load.' },
  { key: 'OCR_SENTRY_TRACES_SAMPLE_RATE', category: 'observability', type: 'rate', def: '0.2', description: 'OCR traces, 0 to 1. Stored here for reference; the OCR service reads its own .env and needs a PM2 restart.' },
  { key: 'SLACK_WEBHOOK_URL', category: 'observability', secret: true, type: 'slack', test: 'slack', description: 'Incoming webhook for critical alerts (https://hooks.slack.com/...).' },

  { key: 'SMTP_HOST', category: 'email', type: 'host', test: 'smtp', description: 'Outgoing mail server.' },
  { key: 'SMTP_PORT', category: 'email', type: 'int', min: 1, max: 65535, def: '587', description: '465 (TLS), 587 or 25.' },
  { key: 'SMTP_USER', category: 'email', type: 'text', max: 190, description: 'SMTP login.' },
  { key: 'SMTP_PASS', category: 'email', secret: true, type: 'text', max: 300, description: 'SMTP password.' },
  { key: 'SMTP_FROM', category: 'email', type: 'text', max: 190, description: 'From address, for example CrawlUP <no-reply@example.com>.' },
  { key: 'LEAD_ALERT_TO', category: 'email', type: 'text', max: 300, description: 'Who gets an email when a lead arrives from the company site. Empty: the From address above.' },

  { key: 'APP_BASE_URL', category: 'platform', type: 'url', description: 'Address tenants open (pay links are built on it). No trailing slash.' },
  { key: 'TENANT_APP_URL', category: 'platform', type: 'url', description: 'Address of the tenant app for login links, for example https://tenant.crawlup.in/login-tenant. Only its origin is used. Never the marketing site.' },
  { key: 'API_BASE_URL', category: 'platform', type: 'url', description: 'Public address of this API.' },
  { key: 'OTP_EXPIRY_MINUTES', category: 'platform', type: 'int', min: 1, max: 30, def: '5', envAlias: 'OTP_EXP_MINUTES', description: 'How long a sign in code stays valid.' },
  { key: 'TRUSTED_DEVICE_DAYS', category: 'platform', type: 'int', min: 1, max: 90, def: '30', description: 'How long "trust this device" skips the authenticator code. Applies to devices trusted from now on.' },
  { key: 'MAINTENANCE_MODE', category: 'platform', public: true, type: 'bool', def: 'false', description: 'On: owner and tenant API calls answer 503 and owner-web shows a maintenance page. Platform admin stays open.' },
];
const BY_KEY = new Map(DEFS.map((d) => [d.key, d]));

class SettingError extends Error {
  constructor(status, message) { super(message); this.status = status; this.publicMessage = message; }
}

// ---- AES-256-GCM -------------------------------------------------------------------------------------------------------------
function encryptionKey() {
  const raw = String(process.env.APP_ENCRYPTION_KEY || '').trim();
  if (!raw) throw new SettingError(503, 'APP_ENCRYPTION_KEY is not set in .env, so settings cannot be stored');
  let key = null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) key = Buffer.from(raw, 'hex');
  else { const b = Buffer.from(raw, 'base64'); if (b.length === 32) key = b; }
  if (!key) throw new SettingError(503, 'APP_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)');
  return key;
}

// The setting key is bound in as additional data, so a ciphertext copied onto another row does not decrypt.
function encrypt(plain, settingKey) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  c.setAAD(Buffer.from(settingKey));
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

function decrypt(blob, settingKey) {
  const [v, iv, tag, ct] = String(blob).split(':');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('bad ciphertext');
  const d = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64'));
  d.setAAD(Buffer.from(settingKey));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

// ---- validation --------------------------------------------------------------------------------------------------------------
function parseUrl(s) { try { return new URL(s); } catch (_e) { return null; } }
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

// Returns the cleaned value or throws SettingError (400). Never echoes the value back.
function validate(def, input) {
  const v = String(input).trim();
  const bad = (why) => { throw new SettingError(400, `${def.key} ${why}`); };
  switch (def.type) {
    case 'name': if (!NAME.test(v)) bad('may only use letters, digits and underscores (max 512)'); return v;
    case 'host': if (!HOST.test(v)) bad('must be a host name such as smtp.example.com'); return v;
    case 'int': {
      if (!/^\d{1,6}$/.test(v)) bad('must be a whole number');
      const n = Number(v);
      if (n < def.min || n > def.max) bad(`must be between ${def.min} and ${def.max}`);
      return String(n);
    }
    case 'rate': {
      const n = Number(v);
      if (!/^(0|1|0?\.\d{1,3}|1\.0{1,3}|0\.0{1,3})$/.test(v) || !(n >= 0 && n <= 1)) bad('must be a number from 0 to 1, for example 0.2');
      return v;
    }
    case 'bool': if (v !== 'true' && v !== 'false') bad('must be true or false'); return v;
    case 'url': {
      const u = parseUrl(v);
      if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:') || u.search || u.hash || u.username) bad('must be a full http(s) URL without a query or fragment');
      if (['APP_BASE_URL', 'TENANT_APP_URL'].includes(def.key) && require('../utils/appUrls').isMarketingUrl(v)) bad('is the marketing site (crawlup.in). Use the app address, for example https://tenant.crawlup.in');
      if (u.protocol === 'http:' && process.env.NODE_ENV === 'production' && !LOOPBACK.has(u.hostname)) bad('must be https in production');
      return v.replace(/\/+$/, '');
    }
    case 'dsn': {
      const u = parseUrl(v);
      if (!u || u.protocol !== 'https:' || !u.username || !/\/\d+$/.test(u.pathname)) bad('does not look like a Sentry DSN (https://key@host/projectid)');
      return v;
    }
    case 'slack': {
      const u = parseUrl(v);
      if (!u || u.protocol !== 'https:' || u.hostname !== 'hooks.slack.com' || !u.pathname.startsWith('/services/')) bad('must be a https://hooks.slack.com/services/... webhook');
      return v;
    }
    default:
      if (v.length > (def.max || 255)) bad(`is too long (max ${def.max || 255})`);
      if (/[\r\n\0]/.test(v)) bad('must be a single line');
      return v;
  }
}

// ---- cache -------------------------------------------------------------------------------------------------------------------
let cache = new Map();          // key -> plain value (database rows only)
let meta = new Map();           // key -> { updated_at }
let loadedAt = 0;
let loading = null;

function envValue(def) {
  const own = process.env[def.key];
  if (own !== undefined && String(own).trim() !== '') return String(own).trim();
  if (def.envAlias && String(process.env[def.envAlias] || '').trim() !== '') return String(process.env[def.envAlias]).trim();
  return null;
}

function resolve(key) {
  const def = BY_KEY.get(key);
  if (!def) throw new Error(`unknown runtime setting ${key}`);
  if (cache.has(key)) return { value: cache.get(key), source: 'database' };
  const e = envValue(def);
  if (e !== null) return { value: e, source: 'env' };
  if (def.def !== undefined) return { value: def.def, source: 'default' };
  return { value: '', source: 'unset' };
}

function get(key) {
  if (loadedAt && !loading && Date.now() - loadedAt > REFRESH_MS) load().catch(() => {});
  return resolve(key).value;
}
const getInt = (key) => { const n = parseInt(get(key), 10); return Number.isInteger(n) ? n : parseInt(BY_KEY.get(key).def, 10); };
const getBool = (key) => get(key) === 'true';

async function load() {
  if (loading) return loading;
  loading = (async () => {
    const pool = require('../db/pool');
    const [rows] = await pool.query('SELECT `setting_key`, `value_encrypted`, `updated_at` FROM `system_runtime_setting`');
    const next = new Map(); const nextMeta = new Map();
    for (const r of rows) {
      if (!BY_KEY.has(r.setting_key)) continue;
      try {
        const plain = decrypt(r.value_encrypted, r.setting_key);
        // A stale marketing address saved earlier must never override the real app address: ignore it (the .env value or default applies).
        if ((r.setting_key === 'APP_BASE_URL' || r.setting_key === 'TENANT_APP_URL') && require('../utils/appUrls').isMarketingUrl(plain)) continue;
        next.set(r.setting_key, plain); nextMeta.set(r.setting_key, { updated_at: r.updated_at }); } catch (_e) {
        console.error(`runtime setting ${r.setting_key} could not be decrypted (wrong APP_ENCRYPTION_KEY?), using the fallback`);
      }
    }
    cache = next; meta = nextMeta; loadedAt = Date.now();
  })().finally(() => { loading = null; });
  return loading;
}

// Called after every save: the next get() sees the new value, and listeners (Sentry) re-apply.
const listeners = new Set();
const onChange = (fn) => { listeners.add(fn); };
async function invalidate() {
  await load();
  for (const fn of listeners) { try { fn(); } catch (err) { console.error(`runtime setting listener failed name=${err && err.name}`); } }
}

// ---- admin API ---------------------------------------------------------------------------------------------------------------
const mask = (v) => (v.length <= 8 ? '••••••••' : `••••••••${v.slice(-4)}`);

function describe(def) {
  const r = resolve(def.key);
  const row = { key: def.key, category: def.category, is_secret: Boolean(def.secret), is_public: Boolean(def.public), type: def.type, description: def.description, source: r.source, has_value: r.value !== '', default: def.def || '', can_test: def.test || null, updated_at: meta.has(def.key) ? meta.get(def.key).updated_at : null };
  if (def.secret) row.masked = r.value ? mask(r.value) : '';
  else row.value = r.value;
  return row;
}

async function list() {
  await load();
  return { categories: CATEGORIES.map((c) => ({ ...c, settings: DEFS.filter((d) => d.category === c.key).map(describe) })) };
}

// changes: { KEY: string | null }. null or an empty string removes the database row (back to the .env value or the default).
// Everything is validated first; one bad value saves nothing.
async function save(changes, adminId) {
  if (changes === null || typeof changes !== 'object' || Array.isArray(changes)) throw new SettingError(400, 'settings must be an object of key and value');
  const entries = Object.entries(changes);
  if (entries.length === 0) throw new SettingError(400, 'nothing to save');
  if (entries.length > DEFS.length) throw new SettingError(400, 'too many settings');
  const plan = [];
  for (const [key, raw] of entries) {
    const def = BY_KEY.get(key);
    if (!def) throw new SettingError(400, `unknown setting: ${String(key).slice(0, 40)}`);
    if (raw !== null && typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') throw new SettingError(400, `${key} must be text`);
    const text = raw === null ? '' : String(raw).trim();
    plan.push(text === '' ? { def, remove: true } : { def, value: validate(def, text) });
  }
  encryptionKey(); // fail before touching the database
  const pool = require('../db/pool');
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const p of plan) {
      if (p.remove) await conn.query('DELETE FROM `system_runtime_setting` WHERE `setting_key` = ?', [p.def.key]);
      else {
        await conn.query(
          `INSERT INTO \`system_runtime_setting\` (\`setting_key\`, \`category\`, \`is_secret\`, \`value_encrypted\`, \`description\`, \`updated_by_admin_id\`) VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE \`value_encrypted\` = VALUES(\`value_encrypted\`), \`updated_by_admin_id\` = VALUES(\`updated_by_admin_id\`)`,
          [p.def.key, p.def.category, p.def.secret ? 1 : 0, encrypt(p.value, p.def.key), p.def.description.slice(0, 255), adminId || null]
        );
      }
    }
    await conn.commit();
  } catch (err) { await conn.rollback(); throw err; } finally { conn.release(); }
  await invalidate();
  return { saved: plan.map((p) => p.def.key), settings: await list() };
}

function reveal(key) {
  const def = BY_KEY.get(key);
  if (!def) throw new SettingError(404, 'not found');
  return { key, value: resolve(key).value };
}

// Only the non-secret keys flagged public. Never add a secret here.
function publicConfig() {
  const out = {};
  for (const d of DEFS) if (d.public) out[d.key] = d.type === 'bool' ? getBool(d.key) : d.type === 'rate' ? Number(get(d.key)) : get(d.key);
  return out;
}

// Test hook: forget everything, so a test can start from the .env fallback.
function resetForTests() { cache = new Map(); meta = new Map(); loadedAt = 0; loading = null; }

module.exports = { DEFS, CATEGORIES, SettingError, get, getInt, getBool, load, invalidate, onChange, list, save, reveal, publicConfig, validate, encrypt, decrypt, resetForTests };
