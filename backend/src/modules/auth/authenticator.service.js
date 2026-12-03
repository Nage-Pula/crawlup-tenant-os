'use strict';

// Google Authenticator (or Authy, or any TOTP app) for a person who wants it as a second step, as the way to prove a phone that is not on WhatsApp,
// and as a way to reset a forgotten password. The app shows a QR code, the person scans it, and the 6 digit code the app makes is the proof.
//
// The secret is stored sealed (AES-256-GCM, see platform/totp.js). A new secret is unconfirmed until the person types one valid code.
// Turning it on and off is under Integrations (signed in): setupForSelf, confirmForSelf, disableForSelf. The first set up of a new account, and
// of a renter, happens inside the sign up (signup.service.js), which calls startSetup too.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const totp = require('../platform/totp');
const loginThrottle = require('./loginThrottle.service');
const { compareValue } = require('../../utils/hash');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { authError } = require('./errors');
const security = require('./security.service');
const { signSetupToken, SETUP_MINUTES } = require('./setupToken');

const ISSUER = 'CrawlUP';

// 7382443379 or +917382443379 shown as +91 73824 43379. Anything that is not an Indian mobile is shown as it is.
function readablePhone(e164) {
  const m = /^\+91(\d{5})(\d{5})$/.exec(String(e164 || ''));
  return m ? `+91 ${m[1]} ${m[2]}` : String(e164 || '');
}

// The name the authenticator app shows under "CrawlUP": the email when there is one (what the person typed at sign up, or what Google gave us),
// else the business name (the person's own name for a renter) with the phone written readably. Never a lone raw number.
async function labelFor(db, userId) {
  const [[r]] = await db.query(
    `SELECT u.name, u.phone, u.role, u.google_email, a.name AS account_name, g.email AS reg_email
       FROM \`user\` u JOIN \`owner_account\` a ON a.id = u.owner_account_id LEFT JOIN \`owner_registration\` g ON g.user_id = u.id
      WHERE u.id = ? LIMIT 1`,
    [userId]
  );
  if (!r) return ISSUER;
  const email = r.reg_email || r.google_email;
  if (email) return email;
  const who = String(r.role === 'tenant' ? r.name : r.account_name || r.name || '').trim() || 'Account';
  return `${who} (${readablePhone(r.phone)})`;
}

// Only the displayed issuer and label are decided here. The secret and the check are untouched.
function otpauthUri(label, secret) {
  return `otpauth://totp/${encodeURIComponent(ISSUER)}:${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&digits=6&period=30`;
}

// Gives a user a new unconfirmed secret and returns what the setup screen needs. Used by sign up, "turn on the app" and the admin reset.
async function startSetup(db, userId, userPublicId, _phone, minutes) {
  const secret = totp.newSecret();
  await db.query(
    'UPDATE `user` SET `totp_secret` = ?, `totp_confirmed_at` = NULL, `last_totp_step` = NULL WHERE `id` = ?',
    [totp.seal(secret), userId]
  );
  // A new app (first set up, or a reset after a lost phone) ends the old recovery codes and every trusted browser.
  await db.query('DELETE FROM `user_backup_code` WHERE `user_id` = ?', [userId]);
  await db.query('DELETE FROM `trusted_device` WHERE `user_id` = ?', [userId]);
  const label = await labelFor(db, userId);
  return { setup_token: signSetupToken(userPublicId, minutes), secret, otpauth_uri: otpauthUri(label, secret), account_label: label, issuer: ISSUER };
}

async function ownRow(context) {
  const [[row]] = await pool.query(
    'SELECT `id`, `public_id`, `phone`, `role`, `totp_secret`, `totp_confirmed_at`, `two_factor_method`, `whatsapp_status`, `password_hash` FROM `user` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1',
    [context.userId, context.ownerAccountId]
  );
  if (!row) throw authError(401, 'unauthorized');
  return row;
}

// A signed in person starts turning the app on. Refused when it is already on: turn it off first.
async function setupForSelf(context) {
  const row = await ownRow(context);
  if (row.totp_confirmed_at) throw authError(409, 'the authenticator app is already on');
  return startSetup(pool, row.id, row.public_id, row.phone, SETUP_MINUTES);
}

const withTotp = (method) => (method === 'whatsapp_otp' || method === 'both' ? 'both' : 'totp');
const withoutTotp = (method) => (method === 'both' ? 'whatsapp_otp' : method === 'whatsapp_otp' ? 'whatsapp_otp' : null);

// The first right code from the app switches it on (it becomes a second step of the sign in) and returns the 8 recovery codes once.
async function confirmForSelf(context, body, ctx) {
  const code = body && typeof body.code === 'string' ? body.code.trim() : '';
  const row = await ownRow(context);
  const key = `s:${row.public_id.replace(/-/g, '').slice(0, 16)}`;
  await loginThrottle.assertNotLocked(key);
  if (!row.totp_secret) throw authError(409, 'start the authenticator setup first');
  if (row.totp_confirmed_at) throw authError(409, 'the authenticator app is already on');
  let step = null;
  try { step = totp.verify(totp.open(row.totp_secret), code); } catch (_e) { step = null; }
  if (step === null) {
    await loginThrottle.recordFailure(key);
    // 400, not 401: the client signs the user out on any 401 from a signed in call.
    throw authError(400, 'that code is not right, check the app and try again');
  }
  const method = row.role === 'tenant' ? row.two_factor_method : withTotp(row.two_factor_method);
  const [res] = await pool.query(
    'UPDATE `user` SET `totp_confirmed_at` = UTC_TIMESTAMP(), `last_totp_step` = ?, `two_factor_method` = ? WHERE `id` = ? AND `totp_confirmed_at` IS NULL',
    [step, method, row.id]
  );
  if (res.affectedRows !== 1) throw authError(409, 'the authenticator app is already on');
  await loginThrottle.reset(key);
  const backup_codes = await security.regenerateBackupCodes(row.id);
  await audit.record(ctx, { action: ACTIONS.AUTH_AUTHENTICATOR_ON, entityType: 'user', entityPublicId: row.public_id, summary: 'Turned on the authenticator app' });
  return { enabled: true, two_factor_method: method, backup_codes };
}

// Turning it off needs the current password (a stolen open session cannot do it) and is refused when the app is the only way to recover a
// password for a number that is not on WhatsApp.
async function disableForSelf(context, body, ctx) {
  const row = await ownRow(context);
  if (!row.totp_secret && !row.totp_confirmed_at) throw authError(409, 'the authenticator app is not on');
  await loginThrottle.assertNotLocked(row.phone);
  const current = body && typeof body.password === 'string' ? body.password : '';
  if (!current || current.length > 200) throw authError(400, 'your password is required to turn the authenticator app off');
  if (!row.password_hash || !(await compareValue(current, row.password_hash))) {
    await loginThrottle.recordFailure(row.phone);
    // 403, not 401: the client signs the user out on any 401 from a signed in call.
    throw authError(403, 'the password is not right');
  }
  await loginThrottle.reset(row.phone);
  if (row.whatsapp_status === 'unavailable') throw authError(409, 'your number is not on WhatsApp, so the authenticator app is how you recover your password. Keep it on.');
  const method = row.role === 'tenant' ? row.two_factor_method : withoutTotp(row.two_factor_method);
  await withTransaction(async (conn) => {
    await conn.query('UPDATE `user` SET `totp_secret` = NULL, `totp_confirmed_at` = NULL, `last_totp_step` = NULL, `two_factor_method` = ? WHERE `id` = ?', [method, row.id]);
    await conn.query('DELETE FROM `user_backup_code` WHERE `user_id` = ?', [row.id]);
    await conn.query('DELETE FROM `trusted_device` WHERE `user_id` = ?', [row.id]);
  });
  await audit.record(ctx, { action: ACTIONS.AUTH_AUTHENTICATOR_OFF, entityType: 'user', entityPublicId: row.public_id, summary: 'Turned off the authenticator app' });
  return { enabled: false, two_factor_method: method };
}

module.exports = { startSetup, setupForSelf, confirmForSelf, disableForSelf, otpauthUri, labelFor, readablePhone, ISSUER };
