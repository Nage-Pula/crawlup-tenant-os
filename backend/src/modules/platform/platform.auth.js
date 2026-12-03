'use strict';

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pool = require('../../db/pool');
const throttle = require('../auth/loginThrottle.service');
const { propError } = require('../properties/errors');
const session = require('./session');
const totp = require('./totp');
const { hashValue } = require('../../utils/hash');
const authService = require('../auth/auth.service');
const { logSystemEvent } = require('../syslog/systemLog.service');
const audit = require('./audit');

// Everything under /platform: off unless PLATFORM_ADMIN_ENABLED=true (404, as if the routes did not exist), and optionally limited to
// the addresses in PLATFORM_ADMIN_IP_ALLOWLIST (comma separated).
function gate(req, res, next) {
  if (!session.enabled()) return res.status(404).json({ error: 'not found' });
  const list = String(process.env.PLATFORM_ADMIN_IP_ALLOWLIST || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length > 0) {
    const ip = String(req.ip || '').replace(/^::ffff:/, '');
    if (!list.includes(ip)) return res.status(404).json({ error: 'not found' });
  }
  return next();
}

const bearer = (req) => {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7) : null;
};

// A platform admin. No token or a bad one is 401, a valid token of another kind (an owner, staff, tenant or support token) is 403.
async function requirePlatformAdmin(req, res, next) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  let payload;
  try { payload = session.verify(token); } catch (_e) { return res.status(401).json({ error: 'unauthorized' }); }
  if (payload.padm !== true || payload.scope !== 'platform') return res.status(payload.sub ? 403 : 401).json({ error: payload.sub ? 'forbidden' : 'unauthorized' });
  try {
    const [[admin]] = await pool.query('SELECT `id`, `public_id`, `name`, `status` FROM `platform_admin` WHERE `public_id` = ? LIMIT 1', [String(payload.sub).toLowerCase()]);
    if (!admin || admin.status !== 'active') return res.status(401).json({ error: 'unauthorized' });
    req.admin = admin;
    return next();
  } catch (err) { return next(err); }
}

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);
const LOGIN_FIELDS = ['email', 'password', 'code'];
const RESET_FIELDS = ['email', 'code', 'new_password'];
function throttleKey(email) {
  return `adm:${crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex').slice(0, 16)}`;
}

function strictBody(body, fields) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!fields.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
}

// The authenticator code of an admin, spent at most once: a code of a time step that is not newer than the last one used is refused.
// Returns the step that was spent, or null. Never throws on a bad secret (it counts as a wrong code). No WhatsApp message is ever involved.
function appStep(admin, code) {
  if (!admin || !admin.totp_secret) return null;
  let found = null;
  try { found = totp.verify(totp.open(admin.totp_secret), String(code || '').replace(/\s/g, '')); } catch (_e) { found = null; }
  if (found === null) return null;
  if (admin.last_totp_step !== null && admin.last_totp_step !== undefined && found <= Number(admin.last_totp_step)) return null;
  return found;
}

const noAuthenticator = (req, admin) => logSystemEvent(req, { source: 'platform', level: 'warn', code: 'platform.admin_no_authenticator', status: 401, message: `A platform admin has no authenticator set up (admin ${admin.public_id}). Run create_platform_admin to enrol one.` });

// Sign in: email, password and the 6 digit code of the admin's authenticator app, in one call. Every failure is the same answer and counts
// toward the same lockout. Nothing is sent to anyone.
async function login(body, req) {
  strictBody(body, LOGIN_FIELDS);
  const { email, password, code } = body;
  if (typeof email !== 'string' || typeof password !== 'string' || typeof code !== 'string' || !email.trim() || !password || !code || email.length > 190 || password.length > 200 || code.length > 20) {
    throw propError(400, 'email, password and the 6 digit code are required');
  }
  const key = throttleKey(email);
  await throttle.assertNotLocked(key);
  const [[admin]] = await pool.query('SELECT * FROM `platform_admin` WHERE `email` = ? LIMIT 1', [email.trim().toLowerCase()]);
  // The password is always compared (against a dummy hash when there is no such admin) so the time does not tell.
  const okPassword = await bcrypt.compare(password, admin ? admin.password_hash : DUMMY_HASH);
  let step = null;
  if (admin && okPassword && admin.status === 'active') {
    step = appStep(admin, code);
    if (step === null && !admin.totp_secret) noAuthenticator(req, admin);
  }
  if (step === null) {
    await throttle.recordFailure(key);
    await audit.recordSoft(null, { adminId: admin ? admin.id : null, action: audit.ACTIONS.LOGIN_FAILED, meta: { ip_known: Boolean(req.ip) } });
    throw propError(401, 'invalid credentials');
  }
  // The step is claimed with a compare and set, so two calls with the same code cannot both sign in.
  const [claim] = await pool.query(
    'UPDATE `platform_admin` SET `last_login_at` = UTC_TIMESTAMP(), `last_totp_step` = ?, `totp_confirmed_at` = COALESCE(`totp_confirmed_at`, UTC_TIMESTAMP()) WHERE `id` = ? AND (`last_totp_step` IS NULL OR `last_totp_step` < ?)',
    [step, admin.id, step]
  );
  if (claim.affectedRows !== 1) {
    await throttle.recordFailure(key);
    throw propError(401, 'invalid credentials');
  }
  await throttle.reset(key);
  await audit.record(null, { adminId: admin.id, action: audit.ACTIONS.LOGIN });
  return { token: session.signAdminToken(admin), admin: { public_id: admin.public_id, name: admin.name }, expires_in_minutes: session.tokenMinutes() };
}

// Forgot password: the admin email, a code from the authenticator app, and the new password, in one call. Same neutral answer for every
// failure (unknown email, no authenticator, wrong or reused code), the same lockout as sign in, and one platform_audit row for a reset.
async function forgotReset(body, req) {
  strictBody(body, RESET_FIELDS);
  const { email, code, new_password: newPassword } = body;
  if (typeof email !== 'string' || typeof code !== 'string' || typeof newPassword !== 'string' || !email.trim() || !code || email.length > 190 || code.length > 20) {
    throw propError(400, 'email, the 6 digit code and a new password are required');
  }
  try { authService.checkNewPassword(newPassword); } catch (err) { throw propError(400, err.publicMessage || 'choose a stronger password'); }
  const key = throttleKey(email);
  await throttle.assertNotLocked(key);
  const [[admin]] = await pool.query('SELECT * FROM `platform_admin` WHERE `email` = ? LIMIT 1', [email.trim().toLowerCase()]);
  const step = admin && admin.status === 'active' ? appStep(admin, code) : null;
  let claimed = false;
  if (step !== null) {
    const [claim] = await pool.query('UPDATE `platform_admin` SET `last_totp_step` = ? WHERE `id` = ? AND (`last_totp_step` IS NULL OR `last_totp_step` < ?)', [step, admin.id, step]);
    claimed = claim.affectedRows === 1;
  }
  if (!claimed) {
    if (admin && admin.status === 'active' && !admin.totp_secret) noAuthenticator(req, admin);
    await throttle.recordFailure(key);
    await audit.recordSoft(null, { adminId: admin ? admin.id : null, action: audit.ACTIONS.PASSWORD_RESET_FAILED, meta: { ip_known: Boolean(req.ip) } });
    throw propError(401, 'invalid or expired code');
  }
  await pool.query('UPDATE `platform_admin` SET `password_hash` = ? WHERE `id` = ?', [await hashValue(newPassword), admin.id]);
  await audit.record(null, { adminId: admin.id, action: audit.ACTIONS.PASSWORD_RESET, meta: { ip_known: Boolean(req.ip) } });
  await throttle.reset(key);
  return { reset: true };
}

module.exports = { gate, requirePlatformAdmin, login, forgotReset, bearer };
