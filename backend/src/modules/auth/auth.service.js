'use strict';

const { randomUUID } = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { DEV_OTP_ENABLED, DEV_SIGNUP_ENABLED } = require('../../config/env');
const { normalizePhone } = require('../../utils/phone');
const { hashValue, compareValue } = require('../../utils/hash');
const { createOtp } = require('./otp.service');
const totp = require('../platform/totp');
const { signToken } = require('./token.service');
const { authError } = require('./errors');
const { newPublicId } = require('../../utils/ids');
const loginThrottle = require('./loginThrottle.service');
const security = require('./security.service');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { invalidateUser: invalidateAuthUser } = require('../../middleware/authCache');

const MAX_OTP_ATTEMPTS = 5;
const MAX_PASSWORD_ACCOUNTS = 10;
const MAX_PASSWORD_LENGTH = 200;
const MAX_PASSWORD_BYTES = 72;

async function resolveActiveUsersByPhone(phone, { roles, requirePassword } = {}, db = pool) {
  let sql = `
    SELECT
      u.id           AS uid,
      u.public_id    AS upub,
      u.role         AS role,
      u.name         AS uname,
      u.phone        AS phone,
      u.password_hash AS password_hash,
      u.totp_secret  AS totp_secret,
      u.totp_confirmed_at AS totp_confirmed_at,
      u.last_totp_step AS last_totp_step,
      u.two_factor_method AS two_factor_method,
      a.id           AS aid,
      a.public_id    AS apub,
      a.name         AS aname,
      a.plan         AS plan,
      a.status       AS astatus
    FROM \`user\` u
    JOIN \`owner_account\` a ON a.id = u.owner_account_id
    WHERE u.phone = ?
      AND u.status = 'active'
      AND a.status = 'active'
  `;
  const params = [phone];

  if (roles && roles.length > 0) {
    sql += ` AND u.role IN (${roles.map(() => '?').join(',')})`;
    params.push(...roles);
  }

  if (requirePassword) {
    sql += ' AND u.password_hash IS NOT NULL';
  }

  sql += ' ORDER BY a.id ASC';

  const [rows] = await db.query(sql, params);
  return rows.map(r => ({
    user: {
      id:            r.uid,
      public_id:     r.upub,
      role:          r.role,
      name:          r.uname,
      phone:         r.phone,
      password_hash: r.password_hash,
      totp_secret:   r.totp_secret,
      totp_confirmed_at: r.totp_confirmed_at,
      last_totp_step: r.last_totp_step,
      two_factor_method: r.two_factor_method,
    },
    account: {
      id:        r.aid,
      public_id: r.apub,
      name:      r.aname,
      plan:      r.plan,
      status:    r.astatus,
    },
  }));
}

// The owner's chosen second factor (NULL = not chosen: the app if there is one, as before). 'totp' refuses WhatsApp, 'whatsapp_otp' refuses the app.
const whatsappAllowed = (m) => m.user.two_factor_method === 'whatsapp_otp' || m.user.two_factor_method === 'both';
const totpAllowed = (m) => m.user.two_factor_method !== 'whatsapp_otp';
// A trusted browser may skip the code for a person who finished a second factor: the app, or WhatsApp.
const canTrust = (m) => Boolean(m.user.totp_confirmed_at) || whatsappAllowed(m);

function publicUser(user) {
  return { public_id: user.public_id, name: user.name, role: user.role };
}

function publicAccount(account) {
  return { public_id: account.public_id, name: account.name };
}

function loginResult({ user, account }) {
  return { token: signToken(user, account), user: publicUser(user), account: publicAccount(account) };
}

// A sign in is recorded against the account and the user who signed in. The phone number is never stored.
function recordLogin(baseCtx, { user, account }, action, summary) {
  return audit.record(
    { ...baseCtx, ownerAccountId: account.id, actorUserId: user.id, actorRole: user.role },
    { action, entityType: 'user', entityPublicId: user.public_id, summary }
  );
}

function accountChoices(matches) {
  return matches.map(m => ({
    public_id: m.account.public_id,
    name:      m.account.name,
    role:      m.user.role,
  }));
}

function checkAccountId(value) {
  if (value !== undefined && value !== null && (typeof value !== 'string' || value.length > 36)) {
    throw authError(400, 'invalid account id');
  }
}

async function requestOtp(rawPhone, deviceToken) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(400, 'invalid phone');

  // A phone whose accounts all use an authenticator app, or that chose WhatsApp, has no code to text here: the app makes the code, or the
  // client asks /send-whatsapp-otp. "methods" lists what this phone may use, the first is the one to show.
  const known = await resolveActiveUsersByPhone(phone);
  const viaWhatsapp = known.some(whatsappAllowed);
  if (known.length > 0 && (viaWhatsapp || known.every(m => m.user.totp_secret))) {
    // A browser that was trusted for 30 days signs in without the code: the client then calls login-trusted.
    const trusted = await security.trustedMatches(known.filter(canTrust), deviceToken);
    if (trusted.length > 0) return { method: 'trusted', expiresInSeconds: 0 };
    const methods = [];
    if (viaWhatsapp) methods.push('whatsapp_otp');
    if (known.some(m => m.user.totp_secret && totpAllowed(m))) methods.push('totp');
    return { method: viaWhatsapp ? 'whatsapp_otp' : 'authenticator', methods, expiresInSeconds: 0 };
  }

  const { code, expiresInSeconds } = await createOtp(phone);

  const result = { method: 'sms', expiresInSeconds };
  if (DEV_OTP_ENABLED) {
    result.devCode = code;
    // Development only: the code is also printed in the backend terminal, like an SMS would arrive.
    console.log(`\n[DEV OTP] ${phone}  ->  ${code}  (valid ${expiresInSeconds / 60} min)\n`);
  }
  return result;
}

// Sign in with the 6 digit code of an authenticator app. Returns the chosen { user, account }, or null when none of the phone's accounts
// uses an app AND the phone also has accounts that do not (so the texted code path can still run). A wrong code counts toward the same
// lockout as password login. A code is accepted once: its time step must be newer than the last one used.
async function verifyAuthenticatorLogin(phone, code, ownerAccountPublicId) {
  const all = await resolveActiveUsersByPhone(phone);
  // A secret that was handed out but not yet confirmed counts too: the first right code confirms it (a new staff member, a reset).
  const withApp = all.filter(m => m.user.totp_secret && totpAllowed(m));
  if (withApp.length === 0) return null;

  const key = `totp:${phone}`;
  await loginThrottle.assertNotLocked(key);

  const matched = [];
  for (const m of withApp) {
    let secret;
    try { secret = totp.open(m.user.totp_secret); } catch (_e) { continue; }
    const step = totp.verify(secret, code);
    if (step !== null && (m.user.last_totp_step === null || m.user.last_totp_step === undefined || step > Number(m.user.last_totp_step))) {
      matched.push({ m, step });
    }
  }
  let candidates = matched;
  if (ownerAccountPublicId) candidates = matched.filter(x => x.m.account.public_id === ownerAccountPublicId);

  if (candidates.length === 0) {
    await loginThrottle.recordFailure(key);
    if (withApp.length < all.length) return null;
    throw authError(401, 'invalid or expired code');
  }
  if (candidates.length > 1) {
    const err = authError(409, 'multiple accounts');
    err.accounts = accountChoices(candidates.map(x => x.m));
    throw err;
  }
  const { m, step } = candidates[0];
  const [res] = await pool.query(
    'UPDATE `user` SET `last_totp_step` = ? WHERE `id` = ? AND (`last_totp_step` IS NULL OR `last_totp_step` < ?)',
    [step, m.user.id, step]
  );
  if (res.affectedRows !== 1) throw authError(401, 'invalid or expired code');
  await pool.query('UPDATE `user` SET `totp_confirmed_at` = COALESCE(`totp_confirmed_at`, UTC_TIMESTAMP()) WHERE `id` = ?', [m.user.id]);
  await loginThrottle.reset(key);
  return m;
}

// Recovery code sign in. Same lockout as the app code. The code is spent only once the login is certain; several accounts and no id is a
// 409 with the list and nothing spent.
async function verifyBackupLogin(phone, backupCode, ownerAccountPublicId) {
  const all = await resolveActiveUsersByPhone(phone);
  const withApp = all.filter(m => m.user.totp_confirmed_at && totpAllowed(m));
  if (withApp.length === 0) throw authError(401, 'invalid or expired code');

  const key = `totp:${phone}`;
  await loginThrottle.assertNotLocked(key);

  let found = await security.findBackupCode(withApp, backupCode);
  if (ownerAccountPublicId) found = found.filter(x => x.m.account.public_id === ownerAccountPublicId);
  if (found.length === 0) {
    await loginThrottle.recordFailure(key);
    throw authError(401, 'invalid or expired code');
  }
  if (found.length > 1) {
    const err = authError(409, 'multiple accounts');
    err.accounts = accountChoices(found.map(x => x.m));
    throw err;
  }
  if (!(await security.spendBackupCode(found[0].rowId))) throw authError(401, 'invalid or expired code');
  await loginThrottle.reset(key);
  return found[0].m;
}

// When the person ticked "Trust this device for 30 days", the answer carries _trust (the cookie token). The controller turns it into the
// cookie and removes it from the body.
async function withTrust(result, match, opts, ctx) {
  if (opts && opts.trustDevice === true) {
    const token = await security.trustDevice(match.user.id, opts.deviceToken, ctx);
    return { ...result, _trust: token };
  }
  return result;
}

// Sign in with the phone alone from a browser that was trusted for 30 days (an authenticator or recovery code login with the box ticked).
// Anything else, a missing, expired, revoked or other person's cookie, is the same generic 401 and the client asks for the code.
async function loginTrusted(rawPhone, ownerAccountPublicId, deviceToken, ctx) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(401, 'invalid or expired code');
  checkAccountId(ownerAccountPublicId);
  const all = await resolveActiveUsersByPhone(phone);
  let trusted = await security.trustedMatches(all.filter(canTrust), deviceToken);
  if (ownerAccountPublicId) trusted = trusted.filter(m => m.account.public_id === ownerAccountPublicId);
  if (trusted.length === 0) throw authError(401, 'invalid or expired code');
  if (trusted.length > 1) {
    const err = authError(409, 'multiple accounts');
    err.accounts = accountChoices(trusted);
    throw err;
  }
  await recordLogin(ctx, trusted[0], ACTIONS.AUTH_LOGIN_TRUSTED, 'Signed in from a trusted device');
  return loginResult(trusted[0]);
}

// The code is checked first and consumed only once the login is certain.
//   wrong code                              attempts + 1, 401
//   correct code, no account for the phone  consumed (stops probing), 401
//   correct code, one account               consumed, login
//   correct code, several accounts, no id   409 with the account list, NOT consumed, no attempt counted
//   id that is not one of the phone's       attempts + 1, generic 401, NOT consumed
//   id that is one of the phone's           consumed, login
// Database changes are committed before an error is thrown, so attempt counts are never rolled back.
async function verifyOtpAndLogin(rawPhone, code, ownerAccountPublicId, ctx, opts = {}) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(400, 'invalid phone');
  checkAccountId(ownerAccountPublicId);
  const backup = security.normalizeBackupCode(code);
  if (typeof code !== 'string' || (!/^\d{6}$/.test(code) && !backup)) throw authError(401, 'invalid or expired code');

  const invalid = () => authError(401, 'invalid or expired code');

  // A recovery code (ABCD-EFGH) signs in once instead of the 6 digit app code.
  if (backup) {
    const viaBackup = await verifyBackupLogin(phone, backup, ownerAccountPublicId);
    const left = await security.remainingBackupCodes(viaBackup.user.id);
    await recordLogin(ctx, viaBackup, ACTIONS.AUTH_LOGIN_BACKUP_CODE, `Signed in with a recovery code (${left} left)`);
    return withTrust(loginResult(viaBackup), viaBackup, opts, ctx);
  }

  const viaApp = await verifyAuthenticatorLogin(phone, code, ownerAccountPublicId);
  if (viaApp) {
    await recordLogin(ctx, viaApp, ACTIONS.AUTH_LOGIN_OTP, 'Signed in with an authenticator code');
    return withTrust(loginResult(viaApp), viaApp, opts, ctx);
  }

  const outcome = await withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      'SELECT `id`, `code_hash`, `attempts` FROM `otp_code` WHERE `phone` = ? AND `consumed_at` IS NULL AND `expires_at` > UTC_TIMESTAMP() ORDER BY `id` DESC LIMIT 1 FOR UPDATE',
      [phone]
    );
    if (!row) return { error: invalid() };

    const attempts = row.attempts + 1;
    const countAttempt = () => conn.query('UPDATE `otp_code` SET `attempts` = ? WHERE `id` = ?', [attempts, row.id]);
    const consume = () => conn.query(
      'UPDATE `otp_code` SET `attempts` = ?, `consumed_at` = UTC_TIMESTAMP() WHERE `id` = ?',
      [attempts, row.id]
    );

    if (attempts > MAX_OTP_ATTEMPTS) {
      await consume();
      return { error: invalid() };
    }

    const match = await compareValue(code, row.code_hash);
    if (!match) {
      await countAttempt();
      return { error: invalid() };
    }

    let matches = await resolveActiveUsersByPhone(phone, {}, conn);
    // Development only (needs NODE_ENV=development, ALLOW_DEV_OTP=true and ALLOW_DEV_SIGNUP=true, never set in production):
    // a new phone with a correct code gets a trial owner account, so anyone can try the app.
    if (matches.length === 0 && DEV_SIGNUP_ENABLED) {
      const [acc] = await conn.query(
        "INSERT INTO `owner_account` (`public_id`, `name`, `plan`, `status`) VALUES (?, ?, 'trial', 'active')",
        [newPublicId(), 'My Property']
      );
      await conn.query(
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`) VALUES (?, ?, 'owner', ?, ?, 'active')",
        [newPublicId(), acc.insertId, 'New Owner', phone]
      );
      matches = await resolveActiveUsersByPhone(phone, {}, conn);
    }
    if (matches.length === 0) {
      await consume();
      return { error: authError(401, 'no account for this phone') };
    }

    let chosen;
    if (ownerAccountPublicId) {
      chosen = matches.find(m => m.account.public_id === ownerAccountPublicId);
      if (!chosen) {
        await countAttempt();
        return { error: invalid() };
      }
    } else if (matches.length === 1) {
      chosen = matches[0];
    } else {
      const err = authError(409, 'multiple accounts');
      err.accounts = accountChoices(matches);
      return { error: err };
    }

    await consume();
    return { chosen };
  });

  if (outcome.error) throw outcome.error;
  await recordLogin(ctx, outcome.chosen, ACTIONS.AUTH_LOGIN_OTP, 'Signed in with a one time code');
  return loginResult(outcome.chosen);
}

let dummyHash = null;
async function dummyCompare(password) {
  if (!dummyHash) dummyHash = await hashValue(randomUUID());
  await compareValue(password, dummyHash);
}

// Password login. Order matters: lockout check, then the password is verified against the phone's accounts,
// and only a correct password can ever lead to the 409 account list.
async function loginPassword(rawPhone, password, ownerAccountPublicId, ctx, opts = {}) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(401, 'invalid credentials');
  checkAccountId(ownerAccountPublicId);

  await loginThrottle.assertNotLocked(phone);

  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw authError(401, 'invalid credentials');
  }

  let candidates = await resolveActiveUsersByPhone(phone, { roles: ['owner', 'staff'], requirePassword: true });
  if (ownerAccountPublicId) {
    candidates = candidates.filter(m => m.account.public_id === ownerAccountPublicId);
  }
  candidates = candidates.slice(0, MAX_PASSWORD_ACCOUNTS);

  if (candidates.length === 0) {
    await dummyCompare(password);
    await loginThrottle.recordFailure(phone);
    throw authError(401, 'invalid credentials');
  }

  const matched = [];
  for (const candidate of candidates) {
    if (await compareValue(password, candidate.user.password_hash)) matched.push(candidate);
  }

  if (matched.length === 0) {
    await loginThrottle.recordFailure(phone);
    throw authError(401, 'invalid credentials');
  }

  if (matched.length > 1) {
    const err = authError(409, 'multiple accounts');
    err.accounts = accountChoices(matched);
    throw err;
  }

  // A person with an authenticator app also needs the app code (or a recovery code), unless this browser was trusted for 30 days.
  // Only a correct password gets this far, so asking for the code reveals nothing to someone who does not know the password.
  const chosen = matched[0];
  let how = 'Signed in with a password';
  if (chosen.user.totp_confirmed_at) {
    const trusted = (await security.trustedMatches([chosen], opts.deviceToken)).length > 0;
    if (trusted) {
      how = 'Signed in with a password from a trusted device';
    } else {
      if (opts.code === undefined || opts.code === null || opts.code === '') return { totp_required: true };
      if (!(await secondFactorOk(chosen, opts.code))) {
        await loginThrottle.recordFailure(phone);
        throw authError(401, 'invalid or expired code');
      }
      how = 'Signed in with a password and an authenticator code';
    }
  }

  await loginThrottle.reset(phone);
  await recordLogin(ctx, chosen, ACTIONS.AUTH_LOGIN_PASSWORD, how);
  return chosen.user.totp_confirmed_at ? withTrust(loginResult(chosen), chosen, opts, ctx) : loginResult(chosen);
}

// The app code (6 digits, newer time step than the last one used) or one unused recovery code, checked for one known user.
async function secondFactorOk(m, code) {
  if (typeof code !== 'string') return false;
  const backup = security.normalizeBackupCode(code);
  if (backup) {
    const found = await security.findBackupCode([m], backup);
    return found.length === 1 && (await security.spendBackupCode(found[0].rowId));
  }
  if (!/^\d{6}$/.test(code)) return false;
  let step = null;
  try { step = totp.verify(totp.open(m.user.totp_secret), code); } catch (_e) { step = null; }
  if (step === null) return false;
  if (m.user.last_totp_step !== null && m.user.last_totp_step !== undefined && step <= Number(m.user.last_totp_step)) return false;
  const [res] = await pool.query('UPDATE `user` SET `last_totp_step` = ? WHERE `id` = ? AND (`last_totp_step` IS NULL OR `last_totp_step` < ?)', [step, m.user.id, step]);
  return res.affectedRows === 1;
}

function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw authError(400, 'password must be at least 8 characters');
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw authError(400, 'password is too long');
  }
}

// Sets or changes the password of the signed in user.
//   no password yet  -> allowed with the normal token
//   has a password   -> currentPassword is required and must match. Wrong attempts count in the same
//                       login_throttle lockout as password login (5 in 15 minutes locks the phone for 15 minutes).
// The change ends all other sessions (password_changed_at), so a fresh token for this session is returned.
async function setPassword(context, body, ctx) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  checkNewPassword(input.password);

  const [[row]] = await pool.query(
    `SELECT u.id AS uid, u.public_id AS upub, u.role AS role, u.name AS uname, u.phone AS phone, u.password_hash AS password_hash,
            a.id AS aid, a.public_id AS apub, a.name AS aname
       FROM \`user\` u
       JOIN \`owner_account\` a ON a.id = u.owner_account_id
      WHERE u.id = ? AND a.id = ?
      LIMIT 1`,
    [context.userId, context.ownerAccountId]
  );
  if (!row) throw authError(401, 'unauthorized');

  if (row.password_hash) {
    await loginThrottle.assertNotLocked(row.phone);
    const current = input.currentPassword;
    if (typeof current !== 'string' || current.length === 0 || current.length > MAX_PASSWORD_LENGTH) {
      throw authError(400, 'current password is required');
    }
    if (!(await compareValue(current, row.password_hash))) {
      await loginThrottle.recordFailure(row.phone);
      // 403, not 401: the client signs the user out on any 401 from a signed in call.
      throw authError(403, 'current password is incorrect');
    }
    await loginThrottle.reset(row.phone);
  }

  const hash = await hashValue(input.password);
  await pool.query(
    'UPDATE `user` SET `password_hash` = ?, `password_changed_at` = UTC_TIMESTAMP() WHERE `id` = ?',
    [hash, row.uid]
  );
  invalidateAuthUser(row.upub);

  await audit.record(ctx, {
    action: ACTIONS.AUTH_PASSWORD_SET, entityType: 'user', entityPublicId: row.upub,
    summary: row.password_hash ? 'Changed own password' : 'Set a password',
  });

  const user = { id: row.uid, public_id: row.upub, role: row.role, name: row.uname };
  const account = { id: row.aid, public_id: row.apub, name: row.aname };
  return { updated: true, token: signToken(user, account) };
}

async function getMe(context) {
  const [[row]] = await pool.query(
    `SELECT
      u.public_id AS upub, u.name AS uname, u.role, u.phone, u.password_hash IS NOT NULL AS has_password, u.totp_confirmed_at IS NOT NULL AS has_authenticator,
      a.public_id AS apub, a.name AS aname, a.plan, a.status AS astatus
    FROM \`user\` u
    JOIN \`owner_account\` a ON a.id = u.owner_account_id
    WHERE u.id = ? AND a.id = ?
    LIMIT 1`,
    [context.userId, context.ownerAccountId]
  );

  if (!row) throw authError(404, 'user not found');

  return {
    user:    { public_id: row.upub, name: row.uname, role: row.role, phone: row.phone, has_password: Number(row.has_password) === 1, has_authenticator: Number(row.has_authenticator) === 1 },
    account: { public_id: row.apub, name: row.aname, plan: row.plan, status: row.astatus },
    // Set only for a read only support session: the owner app shows the red banner from it.
    ...(context.impersonated ? { support_session: { read_only: true, account_name: row.aname, expires_at: context.supportExpiresAt } } : {}),
  };
}

module.exports = {
  requestOtp, verifyOtpAndLogin, loginTrusted, loginPassword, setPassword, getMe,
  // shared with authenticator.service.js
  resolveActiveUsersByPhone, loginResult, recordLogin, checkNewPassword, accountChoices, checkAccountId, withTrust, whatsappAllowed,
};
