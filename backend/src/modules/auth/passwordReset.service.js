'use strict';

// Forgot password, for owners and staff (the owner app) and for renters (the tenant app, audience 'tenant').
//   start   The person gives the phone. If WhatsApp can reach it, ONE code is sent there (this is one of only four places a WhatsApp message is
//           made, see otpFlow.service.js). If Meta said earlier or now that the number is not on WhatsApp, the answer is method 'authenticator':
//           the 6 digit code of their Google Authenticator app (or a recovery code) is the proof, and nothing is sent.
//   reset   The code and the new password in one call. A right code sets the new password for every active login of that phone in that app
//           (the same person), ends their other sessions and trusted browsers, and clears the lockout.
// The answer of start never says whether the phone has an account: an unknown phone gets the same shape, nothing is sent and the same limits apply.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { normalizePhone } = require('../../utils/phone');
const { hashValue } = require('../../utils/hash');
const totp = require('../platform/totp');
const loginThrottle = require('./loginThrottle.service');
const otp = require('./otpFlow.service');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { authError } = require('./errors');
const authService = require('./auth.service');
const security = require('./security.service');
const authCache = require('../../middleware/authCache');

const isTenant = (opts) => Boolean(opts && opts.audience === 'tenant');

async function eligible(phone, opts) {
  const all = await authService.resolveActiveUsersByPhone(phone, isTenant(opts) ? { roles: ['tenant'] } : {});
  return isTenant(opts) ? require('../tenantapp/access.service').onlyEnabledTenants(all) : all;
}

const hasApp = (m) => Boolean(m.user.totp_secret);

async function start(rawPhone, req, opts = {}) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(400, 'invalid phone');
  const people = await eligible(phone, opts);
  const userId = people.length === 1 ? people[0].user.id : null;
  const base = { requested: true };

  // Nobody here: the same answer, the same limit, nothing sent.
  if (people.length === 0) {
    const sent = await otp.sendCode({ phone, purpose: 'reset_password', deliver: false, ctx: req });
    return { ...base, method: 'whatsapp_otp', expiresInSeconds: sent.expiresInSeconds, resendAfterSeconds: sent.resendAfterSeconds };
  }

  const whatsappFine = people.some((m) => m.user.whatsapp_status !== 'unavailable');
  const app = people.some(hasApp);
  if (!whatsappFine) {
    if (!app) throw authError(422, 'WhatsApp cannot reach this number and no authenticator app is set up. Please contact support.', 'no_recovery_method');
    return { ...base, method: 'authenticator', expiresInSeconds: 0 };
  }
  try {
    const sent = await otp.sendCode({ phone, purpose: 'reset_password', userId, ctx: req });
    return { ...base, method: 'whatsapp_otp', ...sent, ...(app ? { alternative: 'authenticator' } : {}) };
  } catch (err) {
    if (!(err instanceof otp.OtpDeliveryError)) throw err;
    if (err.kind === 'undeliverable') await pool.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` IN (?)", [people.map((m) => m.user.id)]);
    if (err.kind !== 'failed' && app) return { ...base, method: 'authenticator', reason: err.kind === 'undeliverable' ? 'whatsapp_unavailable' : 'whatsapp_not_configured', expiresInSeconds: 0 };
    if (err.kind !== 'failed') throw authError(422, 'WhatsApp cannot reach this number and no authenticator app is set up. Please contact support.', 'no_recovery_method');
    throw authError(503, app ? 'could not send the WhatsApp code, try again or use your authenticator app' : 'could not send the WhatsApp code, please try again in a minute', 'otp_send_failed');
  }
}

// An app code (a newer time step than the last one used) or one recovery code, for any of these people. Returns the matches it proved.
async function appProof(people, code) {
  const proved = [];
  const backup = security.normalizeBackupCode(code);
  if (backup) {
    const found = await security.findBackupCode(people.filter(hasApp), backup);
    // Only one code is ever spent, and only when it names exactly one person.
    if (found.length === 1 && (await security.spendBackupCode(found[0].rowId))) proved.push(found[0].m);
    return proved;
  }
  if (!/^\d{6}$/.test(code)) return proved;
  for (const m of people) {
    if (!hasApp(m)) continue;
    let step = null;
    try { step = totp.verify(totp.open(m.user.totp_secret), code); } catch (_e) { step = null; }
    if (step === null) continue;
    if (m.user.last_totp_step !== null && m.user.last_totp_step !== undefined && step <= Number(m.user.last_totp_step)) continue;
    const [res] = await pool.query('UPDATE `user` SET `last_totp_step` = ? WHERE `id` = ? AND (`last_totp_step` IS NULL OR `last_totp_step` < ?)', [step, m.user.id, step]);
    if (res.affectedRows === 1) proved.push(m);
  }
  return proved;
}

async function reset(rawPhone, code, newPassword, ctx, opts = {}) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(400, 'invalid phone');
  authService.checkNewPassword(newPassword);
  const key = `reset:${phone}`;
  await loginThrottle.assertNotLocked(key);
  const bad = () => authError(401, 'invalid or expired code');
  if (typeof code !== 'string' || code.length > 20) { await loginThrottle.recordFailure(key); throw bad(); }

  const people = await eligible(phone, opts);
  let targets = [];
  if (people.length > 0) {
    // The WhatsApp code first (it is the one that was sent), then the app: either one proves the phone.
    const byWhatsapp = /^\d{6}$/.test(code) && (await otp.checkCode({ phone, purpose: 'reset_password', code }));
    targets = byWhatsapp ? people : await appProof(people, code.trim());
  } else if (/^\d{6}$/.test(code)) {
    // Keeps the attempt counting of an unknown phone the same as a known one.
    await otp.checkCode({ phone, purpose: 'reset_password', code });
  }
  if (targets.length === 0) { await loginThrottle.recordFailure(key); throw bad(); }

  const hash = await hashValue(newPassword);
  await withTransaction(async (conn) => {
    for (const m of targets) {
      await conn.query('UPDATE `user` SET `password_hash` = ?, `password_changed_at` = UTC_TIMESTAMP() WHERE `id` = ?', [hash, m.user.id]);
      await conn.query('DELETE FROM `trusted_device` WHERE `user_id` = ?', [m.user.id]);
    }
  });
  for (const m of targets) {
    authCache.invalidateUser(m.user.public_id);
    await audit.record({ ...ctx, ownerAccountId: m.account.id, actorUserId: m.user.id, actorRole: m.user.role }, {
      action: ACTIONS.AUTH_PASSWORD_RESET, entityType: 'user', entityPublicId: m.user.public_id, summary: 'Reset the password with a verification code',
    });
  }
  await loginThrottle.reset(key);
  await loginThrottle.reset(phone);
  return { reset: true };
}

module.exports = { start, reset };
