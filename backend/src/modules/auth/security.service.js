'use strict';

// Authenticator recovery codes and trusted devices (Brick R2).
//
// Recovery codes: 8 per user, 8 characters shown as ABCD-EFGH. The alphabet leaves out look alike characters (0 O 1 I). Only a bcrypt
// hash is stored. A code is spent by an UPDATE ... WHERE used_at IS NULL, so two requests can never both use the same code.
// Trusted devices: a random 256 bit token is put in an HttpOnly cookie, only its SHA-256 is stored (the token is random, so a fast hash
// is enough). A device is trusted for 30 days from the moment it was trusted.

const crypto = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { hashValue, compareValue } = require('../../utils/hash');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { authError } = require('./errors');
const config = require('../../config/env');
const { WHATSAPP } = config;

const METHODS = ['whatsapp_otp', 'totp', 'both', 'none'];

const CODE_COUNT = 8;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Platform > Settings (TRUSTED_DEVICE_DAYS), read on every use so a Save applies at once.
const trustDays = () => config.TRUSTED_DEVICE_DAYS;
const COOKIE_NAME = 'crawlup_trusted_device';
const COOKIE_PATH = '/api/v1/auth';
const BACKUP_SHAPE = /^[A-HJ-NP-Z2-9]{8}$/;

function newCode() {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return out;
}

function formatCode(code) { return `${code.slice(0, 4)}-${code.slice(4)}`; }

// The text a person types, as the 8 character code, or null when it does not look like a recovery code. Case, spaces and the dash are ignored.
function normalizeBackupCode(input) {
  if (typeof input !== 'string' || input.length > 20) return null;
  const c = input.replace(/[\s-]/g, '').toUpperCase();
  return BACKUP_SHAPE.test(c) ? c : null;
}

// Replaces all of a user's codes with 8 new ones and returns them in the clear. This is the only time they exist in the clear.
async function regenerateBackupCodes(userId) {
  const codes = new Set();
  while (codes.size < CODE_COUNT) codes.add(newCode());
  const list = [...codes];
  const hashes = await Promise.all(list.map((c) => hashValue(c)));
  await withTransaction(async (conn) => {
    await conn.query('DELETE FROM `user_backup_code` WHERE `user_id` = ?', [userId]);
    for (const h of hashes) await conn.query('INSERT INTO `user_backup_code` (`user_id`, `code_hash`) VALUES (?, ?)', [userId, h]);
  });
  return list.map(formatCode);
}

async function remainingBackupCodes(userId) {
  const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM `user_backup_code` WHERE `user_id` = ? AND `used_at` IS NULL', [userId]);
  return Number(row.n);
}

// Finds which of the given users (the phone's accounts that use an app) owns an unused code equal to the typed one, and spends it.
// Returns the match { m, rowId } without spending when spend is false. Never spends more than one code.
async function findBackupCode(matches, code) {
  const found = [];
  for (const m of matches) {
    const [rows] = await pool.query('SELECT `id`, `code_hash` FROM `user_backup_code` WHERE `user_id` = ? AND `used_at` IS NULL', [m.user.id]);
    for (const r of rows) {
      if (await compareValue(code, r.code_hash)) { found.push({ m, rowId: r.id }); break; }
    }
  }
  return found;
}

async function spendBackupCode(rowId) {
  const [res] = await pool.query('UPDATE `user_backup_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `used_at` IS NULL', [rowId]);
  return res.affectedRows === 1;
}

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);

// Marks the browser trusted for the user. An existing cookie token is reused, so one browser can trust several accounts.
async function trustDevice(userId, existingToken, ctx) {
  const token = validToken(existingToken) ? existingToken : crypto.randomBytes(32).toString('base64url');
  const hash = hashToken(token);
  await pool.query(
    `INSERT INTO \`trusted_device\` (\`user_id\`, \`device_token_hash\`, \`user_agent\`, \`ip_address\`, \`expires_at\`)
     VALUES (?, ?, ?, ?, UTC_TIMESTAMP() + INTERVAL ${trustDays()} DAY)
     ON DUPLICATE KEY UPDATE \`expires_at\` = UTC_TIMESTAMP() + INTERVAL ${trustDays()} DAY, \`user_agent\` = VALUES(\`user_agent\`), \`ip_address\` = VALUES(\`ip_address\`)`,
    [userId, hash, ctx && ctx.userAgent ? String(ctx.userAgent).slice(0, 255) : null, ctx && ctx.ip ? String(ctx.ip).slice(0, 45) : null]
  );
  return token;
}

// Of the given matches, those this cookie token is currently trusted for.
async function trustedMatches(matches, token) {
  if (!validToken(token) || matches.length === 0) return [];
  const ids = matches.map((m) => m.user.id);
  const [rows] = await pool.query(
    'SELECT `user_id` FROM `trusted_device` WHERE `device_token_hash` = ? AND `expires_at` > UTC_TIMESTAMP() AND `user_id` IN (?)',
    [hashToken(token), ids]
  );
  const ok = new Set(rows.map((r) => r.user_id));
  return matches.filter((m) => ok.has(m.user.id));
}

async function revokeAllDevices(userId) {
  const [res] = await pool.query('DELETE FROM `trusted_device` WHERE `user_id` = ?', [userId]);
  return res.affectedRows;
}

async function activeDevices(userId) {
  const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM `trusted_device` WHERE `user_id` = ? AND `expires_at` > UTC_TIMESTAMP()', [userId]);
  return Number(row.n);
}

// ---- cookie helpers (no cookie-parser in this app) ----
function readCookie(req, name) {
  const header = req.headers && req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function deviceCookie(req) { return readCookie(req, COOKIE_NAME); }

function cookieAttrs(secure) { return `Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`; }

function setDeviceCookie(res, token, secure) {
  res.append('Set-Cookie', `${COOKIE_NAME}=${token}; Max-Age=${trustDays() * 24 * 3600}; ${cookieAttrs(secure)}`);
}

function clearDeviceCookie(res, secure) {
  res.append('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; ${cookieAttrs(secure)}`);
}

// ---- signed in actions ----
async function ownUser(context) {
  const [[row]] = await pool.query('SELECT `id`, `public_id`, `totp_confirmed_at`, `two_factor_method`, `whatsapp_status`, `google_sub`, `google_email` FROM `user` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [context.userId, context.ownerAccountId]);
  if (!row) throw authError(401, 'unauthorized');
  return row;
}

async function overview(context) {
  const u = await ownUser(context);
  return {
    has_authenticator: Boolean(u.totp_confirmed_at), backup_codes_remaining: await remainingBackupCodes(u.id), trusted_devices: await activeDevices(u.id), trust_days: trustDays(),
    two_factor_method: u.two_factor_method, whatsapp_available: u.whatsapp_status !== 'unavailable' && (Boolean(WHATSAPP.accessToken) || process.env.NODE_ENV !== 'production'),
    whatsapp_status: u.whatsapp_status, google: { linked: Boolean(u.google_sub), email: u.google_email || null },
  };
}

async function regenerateForSelf(context, ctx) {
  const u = await ownUser(context);
  if (!u.totp_confirmed_at) throw authError(409, 'set up the authenticator app first');
  const codes = await regenerateBackupCodes(u.id);
  await audit.record(ctx, { action: ACTIONS.AUTH_BACKUP_CODES_MADE, entityType: 'user', entityPublicId: u.public_id, summary: 'Made 8 new recovery codes' });
  return { backup_codes: codes, backup_codes_remaining: codes.length };
}

async function revokeForSelf(context, ctx) {
  const u = await ownUser(context);
  const n = await revokeAllDevices(u.id);
  await audit.record(ctx, { action: ACTIONS.AUTH_DEVICES_REVOKED, entityType: 'user', entityPublicId: u.public_id, summary: 'Logged out of all trusted devices' });
  return { revoked: n };
}

// A person chooses their second step after the password: a WhatsApp code, the authenticator app, both (they then pick at sign in), or none.
// The app choices need an app that is already on. WhatsApp is refused for a number Meta said is not on WhatsApp.
async function setTwoFactorMethod(context, method, ctx) {
  if (!METHODS.includes(method)) throw authError(400, 'method must be whatsapp_otp, totp, both or none');
  const u = await ownUser(context);
  if ((method === 'totp' || method === 'both') && !u.totp_confirmed_at) throw authError(409, 'turn on the authenticator app first');
  if ((method === 'whatsapp_otp' || method === 'both') && u.whatsapp_status === 'unavailable') throw authError(409, 'your number is not on WhatsApp');
  const stored = method === 'none' ? null : method;
  await pool.query('UPDATE `user` SET `two_factor_method` = ? WHERE `id` = ?', [stored, u.id]);
  await audit.record(ctx, { action: ACTIONS.AUTH_2FA_METHOD_SET, entityType: 'user', entityPublicId: u.public_id, summary: `Second step set to ${method}` });
  return { two_factor_method: stored };
}

module.exports = {
  setTwoFactorMethod,
  COOKIE_NAME, trustDays, normalizeBackupCode, regenerateBackupCodes, remainingBackupCodes, findBackupCode, spendBackupCode,
  trustDevice, trustedMatches, revokeAllDevices, deviceCookie, setDeviceCookie, clearDeviceCookie, overview, regenerateForSelf, revokeForSelf, formatCode,
};
