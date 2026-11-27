'use strict';

const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pool = require('../../db/pool');
const throttle = require('../auth/loginThrottle.service');
const { propError } = require('../properties/errors');
const session = require('./session');
const totp = require('./totp');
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
const KEY_FIELDS = ['email', 'password', 'totp'];
function throttleKey(email) {
  return `adm:${crypto.createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 16)}`;
}

// One request carries all three: password, then the code. Any failure is the same answer and counts toward the lockout.
async function login(body, req) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!KEY_FIELDS.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  const { email, password, totp: code } = body;
  if (typeof email !== 'string' || typeof password !== 'string' || typeof code !== 'string' || !email || !password || email.length > 190 || password.length > 200) {
    throw propError(400, 'email, password and the 6 digit code are required');
  }
  const key = throttleKey(email.trim());
  await throttle.assertNotLocked(key);
  const [[admin]] = await pool.query('SELECT * FROM `platform_admin` WHERE `email` = ? LIMIT 1', [email.trim().toLowerCase()]);
  // The password is always compared (against a dummy hash when there is no such admin) so the time does not tell.
  const okPassword = await bcrypt.compare(password, admin ? admin.password_hash : DUMMY_HASH);
  let step = null;
  if (admin && okPassword && admin.status === 'active') {
    const found = totp.verify(totp.open(admin.totp_secret), code);
    if (found !== null && (admin.last_totp_step === null || found > Number(admin.last_totp_step))) step = found;
  }
  if (step === null) {
    await throttle.recordFailure(key);
    await audit.recordSoft(null, { adminId: admin ? admin.id : null, action: audit.ACTIONS.LOGIN_FAILED, meta: { ip_known: Boolean(req.ip) } });
    throw propError(401, 'invalid credentials');
  }
  await throttle.reset(key);
  await pool.query('UPDATE `platform_admin` SET `last_login_at` = UTC_TIMESTAMP(), `last_totp_step` = ?, `totp_confirmed_at` = COALESCE(`totp_confirmed_at`, UTC_TIMESTAMP()) WHERE `id` = ?', [step, admin.id]);
  await audit.record(null, { adminId: admin.id, action: audit.ACTIONS.LOGIN });
  return { token: session.signAdminToken(admin), admin: { public_id: admin.public_id, name: admin.name }, expires_in_minutes: session.tokenMinutes() };
}

module.exports = { gate, requirePlatformAdmin, login, bearer };
