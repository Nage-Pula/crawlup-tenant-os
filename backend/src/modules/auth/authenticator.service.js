'use strict';

// Self registration and authenticator app (TOTP) setup for owners. The app shows a QR code, the person scans it with Google
// Authenticator, Authy or similar, and the 6 digit code the app makes is what they sign in with. Nothing is texted.
//
// The secret is stored sealed (AES-256-GCM, see platform/totp.js). A new secret is unconfirmed until the person types one valid code.
// The setup token is a short lived JWT with its own claim names (su, scp), so it can never be used as a normal sign in token.

const jwt = require('jsonwebtoken');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { JWT_SECRET } = require('../../config/env');
const { normalizePhone } = require('../../utils/phone');
const { hashValue } = require('../../utils/hash');
const { newPublicId, isUuid } = require('../../utils/ids');
const totp = require('../platform/totp');
const loginThrottle = require('./loginThrottle.service');
const { ACTIONS } = require('../audit/actions');
const { authError } = require('./errors');
const authService = require('./auth.service');
const security = require('./security.service');

const SETUP_SCOPE = 'totp_setup';
const SETUP_MINUTES = 30;
const REGISTER_FIELDS = ['name', 'business_name', 'phone', 'email', 'city', 'expected_properties', 'accept_terms', 'password'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function signSetupToken(userPublicId, minutes = SETUP_MINUTES) {
  return jwt.sign({ su: userPublicId, scp: SETUP_SCOPE }, JWT_SECRET, { expiresIn: `${minutes}m` });
}

function readSetupToken(token) {
  let payload;
  try { payload = jwt.verify(String(token || ''), JWT_SECRET); } catch (_e) { throw authError(401, 'setup link expired, start again'); }
  if (!payload || payload.scp !== SETUP_SCOPE || !isUuid(payload.su)) throw authError(401, 'setup link expired, start again');
  return payload.su.toLowerCase();
}

function otpauthUri(label, secret) {
  const issuer = 'CrawlUP';
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
}

// Gives a user a new unconfirmed secret and returns what the setup screen needs. Used by register, "set up the app" and the admin reset.
async function startSetup(db, userId, userPublicId, label, minutes) {
  const secret = totp.newSecret();
  await db.query(
    'UPDATE `user` SET `totp_secret` = ?, `totp_confirmed_at` = NULL, `last_totp_step` = NULL WHERE `id` = ?',
    [totp.seal(secret), userId]
  );
  // A new app (first set up, or a reset after a lost phone) ends the old recovery codes and every trusted browser.
  await db.query('DELETE FROM `user_backup_code` WHERE `user_id` = ?', [userId]);
  await db.query('DELETE FROM `trusted_device` WHERE `user_id` = ?', [userId]);
  return { setup_token: signSetupToken(userPublicId, minutes), secret, otpauth_uri: otpauthUri(label, secret) };
}

function text(value, field, min, max) {
  if (typeof value !== 'string') throw authError(400, `${field} is required`);
  const v = value.replace(/\s+/g, ' ').trim();
  if (v.length < min) throw authError(400, `${field} is required`);
  if (v.length > max) throw authError(400, `${field} is too long`);
  return v;
}

function cleanRegistration(body, passwordRequired) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw authError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!REGISTER_FIELDS.includes(k)) throw authError(400, `field not allowed: ${k.slice(0, 40)}`);
  const phone = normalizePhone(body.phone);
  if (!phone) throw authError(400, 'invalid phone');
  const email = text(body.email, 'email', 3, 190).toLowerCase();
  if (!EMAIL.test(email)) throw authError(400, 'invalid email');
  const props = Number(body.expected_properties);
  if (!Number.isInteger(props) || props < 1 || props > 10000) throw authError(400, 'number of properties must be a whole number from 1 to 10000');
  if (body.accept_terms !== true) throw authError(400, 'please accept the terms to continue');
  // The public form needs a password. An account the platform admin opens for a host has none yet (the host sets one in Account).
  if (passwordRequired || body.password !== undefined) authService.checkNewPassword(body.password);
  return {
    phone, email, props, password: body.password === undefined ? null : body.password,
    name: text(body.name, 'name', 2, 100),
    business: text(body.business_name, 'business name', 2, 150),
    city: text(body.city, 'city', 2, 100),
  };
}

// A new owner account on a trial, with the details the platform admin reads. A phone that already has an owner account is refused,
// except when that account was registered here and the app was never confirmed (the person closed the page): that one starts again.
async function register(body, { passwordRequired = false } = {}) {
  const d = cleanRegistration(body, passwordRequired);
  const passwordHash = d.password === null ? null : await hashValue(d.password);
  return withTransaction(async (conn) => {
    const [owners] = await conn.query(
      "SELECT u.id, u.public_id, u.totp_confirmed_at, r.id AS reg_id, r.owner_account_id FROM `user` u LEFT JOIN `owner_registration` r ON r.user_id = u.id WHERE u.phone = ? AND u.role = 'owner' FOR UPDATE",
      [d.phone]
    );
    const unfinished = owners.find(o => o.reg_id && !o.totp_confirmed_at);
    if (owners.length > 0 && !unfinished) throw authError(409, 'this phone is already registered, please sign in');
    if (owners.length > 1) throw authError(409, 'this phone is already registered, please sign in');

    let userId; let userPublicId; let accountId;
    if (unfinished) {
      userId = unfinished.id; userPublicId = unfinished.public_id; accountId = unfinished.owner_account_id;
      await conn.query('UPDATE `owner_account` SET `name` = ? WHERE `id` = ?', [d.business, accountId]);
      await conn.query('UPDATE `user` SET `name` = ?, `password_hash` = COALESCE(?, `password_hash`), `password_changed_at` = IF(? IS NULL, `password_changed_at`, UTC_TIMESTAMP()) WHERE `id` = ?', [d.name, passwordHash, passwordHash, userId]);
      await conn.query(
        'UPDATE `owner_registration` SET `contact_name` = ?, `business_name` = ?, `email` = ?, `city` = ?, `expected_properties` = ?, `terms_accepted_at` = UTC_TIMESTAMP() WHERE `id` = ?',
        [d.name, d.business, d.email, d.city, d.props, unfinished.reg_id]
      );
    } else {
      const [acc] = await conn.query(
        "INSERT INTO `owner_account` (`public_id`, `name`, `plan`, `status`, `trial_ends_at`) VALUES (?, ?, 'trial', 'active', UTC_TIMESTAMP() + INTERVAL 30 DAY)",
        [newPublicId(), d.business]
      );
      accountId = acc.insertId;
      userPublicId = newPublicId();
      const [usr] = await conn.query(
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `password_hash`, `password_changed_at`, `status`) VALUES (?, ?, 'owner', ?, ?, ?, IF(? IS NULL, NULL, UTC_TIMESTAMP()), 'active')",
        [userPublicId, accountId, d.name, d.phone, passwordHash, passwordHash]
      );
      userId = usr.insertId;
      await conn.query(
        'INSERT INTO `owner_registration` (`public_id`, `owner_account_id`, `user_id`, `contact_name`, `business_name`, `email`, `city`, `expected_properties`, `terms_accepted_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [newPublicId(), accountId, userId, d.name, d.business, d.email, d.city, d.props]
      );
    }
    const setup = await startSetup(conn, userId, userPublicId, d.phone, SETUP_MINUTES);
    return { ...setup, account_name: d.business };
  });
}

// The person types the first code from the app. A right code activates the app and signs them in.
async function confirm(body, ctx) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const userPublicId = readSetupToken(input.setup_token);
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  const key = `s:${userPublicId.replace(/-/g, '').slice(0, 16)}`;
  await loginThrottle.assertNotLocked(key);

  const [[row]] = await pool.query(
    "SELECT u.id, u.phone, u.totp_secret, u.totp_confirmed_at FROM `user` u JOIN `owner_account` a ON a.id = u.owner_account_id WHERE u.public_id = ? AND u.status = 'active' AND a.status = 'active' LIMIT 1",
    [userPublicId]
  );
  if (!row || !row.totp_secret) throw authError(401, 'setup link expired, start again');
  if (row.totp_confirmed_at) throw authError(409, 'the authenticator app is already set up, please sign in');

  let step = null;
  try { step = totp.verify(totp.open(row.totp_secret), code); } catch (_e) { step = null; }
  if (step === null) {
    await loginThrottle.recordFailure(key);
    throw authError(401, 'that code is not right, check the app and try again');
  }
  const [res] = await pool.query(
    'UPDATE `user` SET `totp_confirmed_at` = UTC_TIMESTAMP(), `last_totp_step` = ? WHERE `id` = ? AND `totp_confirmed_at` IS NULL',
    [step, row.id]
  );
  if (res.affectedRows !== 1) throw authError(409, 'the authenticator app is already set up, please sign in');
  await loginThrottle.reset(key);

  const matches = await authService.resolveActiveUsersByPhone(row.phone);
  const chosen = matches.find(m => m.user.public_id === userPublicId);
  if (!chosen) throw authError(401, 'setup link expired, start again');
  await authService.recordLogin(ctx, chosen, ACTIONS.AUTH_LOGIN_OTP, 'Set up the authenticator app and signed in');
  // The 8 recovery codes are made now and shown once. Only their hashes are kept.
  const backup_codes = await security.regenerateBackupCodes(row.id);
  return { ...authService.loginResult(chosen), backup_codes };
}

// A signed in owner or staff member adds the app to their own sign in. Refused when one is already active: the platform admin resets it.
async function setupForSelf(context) {
  const [[row]] = await pool.query('SELECT `id`, `public_id`, `phone`, `totp_confirmed_at` FROM `user` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [context.userId, context.ownerAccountId]);
  if (!row) throw authError(401, 'unauthorized');
  if (row.totp_confirmed_at) throw authError(409, 'the authenticator app is already set up');
  return startSetup(pool, row.id, row.public_id, row.phone, SETUP_MINUTES);
}

module.exports = { register, confirm, setupForSelf, startSetup, otpauthUri };
