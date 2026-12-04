'use strict';

const { randomUUID } = require('crypto');
const pool = require('../../db/pool');
const { normalizePhone } = require('../../utils/phone');
const { hashValue, compareValue } = require('../../utils/hash');
const totp = require('../platform/totp');
const { signToken } = require('./token.service');
const { signSetupToken } = require('./setupToken');
const { authError } = require('./errors');
const loginThrottle = require('./loginThrottle.service');
const security = require('./security.service');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { invalidateUser: invalidateAuthUser } = require('../../middleware/authCache');

const MAX_PASSWORD_ACCOUNTS = 10;
const MAX_PASSWORD_LENGTH = 200;
const MAX_PASSWORD_BYTES = 72;

const USER_ACCOUNT_SELECT = `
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
      u.signup_pending AS signup_pending,
      u.google_sub   AS google_sub,
      u.google_email AS google_email,
      u.whatsapp_status AS whatsapp_status,
      a.id           AS aid,
      a.public_id    AS apub,
      a.name         AS aname,
      a.plan         AS plan,
      a.status       AS astatus
    FROM \`user\` u
    JOIN \`owner_account\` a ON a.id = u.owner_account_id
    WHERE u.status = 'active'
      AND a.status = 'active'
`;

function toMatch(r) {
  return {
    user: {
      id: r.uid, public_id: r.upub, role: r.role, name: r.uname, phone: r.phone, password_hash: r.password_hash,
      totp_secret: r.totp_secret, totp_confirmed_at: r.totp_confirmed_at, last_totp_step: r.last_totp_step,
      two_factor_method: r.two_factor_method, signup_pending: Number(r.signup_pending) === 1,
      google_sub: r.google_sub, google_email: r.google_email, whatsapp_status: r.whatsapp_status,
    },
    account: { id: r.aid, public_id: r.apub, name: r.aname, plan: r.plan, status: r.astatus },
  };
}

// Active people of active accounts, found by phone, by Google subject id or by public id. The owner app, password and reset paths never see a
// tenant (roles default to owner and staff); the tenant app asks for roles: ['tenant']. A person whose sign up is not finished
// (signup_pending) is left out unless includePending is set.
async function resolveActiveUsers({ phone, googleSub, userPublicId, roles, requirePassword, includePending } = {}, db = pool) {
  let sql = USER_ACCOUNT_SELECT;
  const params = [];
  if (phone) { sql += ' AND u.phone = ?'; params.push(phone); }
  if (googleSub) { sql += ' AND u.google_sub = ?'; params.push(googleSub); }
  if (userPublicId) { sql += ' AND u.public_id = ?'; params.push(userPublicId); }
  if (!phone && !googleSub && !userPublicId) return [];
  const wanted = roles && roles.length > 0 ? roles : ['owner', 'staff'];
  sql += ` AND u.role IN (${wanted.map(() => '?').join(',')})`;
  params.push(...wanted);
  if (requirePassword) sql += ' AND u.password_hash IS NOT NULL';
  if (!includePending) sql += ' AND u.signup_pending = 0';
  sql += ' ORDER BY a.id ASC';
  const [rows] = await db.query(sql, params);
  return rows.map(toMatch);
}

const resolveActiveUsersByPhone = (phone, opts = {}, db = pool) => resolveActiveUsers({ ...opts, phone }, db);

// The second steps a person switched on. A renter has none: a renter signs in with a password (or Google) only.
// WhatsApp is a second step only when the person chose it, and it is the only place a login can cost a WhatsApp message.
const whatsappAllowed = (m) => m.user.role !== 'tenant' && (m.user.two_factor_method === 'whatsapp_otp' || m.user.two_factor_method === 'both');
const totpAllowed = (m) => m.user.role !== 'tenant' && (m.user.two_factor_method === 'totp' || m.user.two_factor_method === 'both');
function secondFactorsOf(m) {
  const out = [];
  if (whatsappAllowed(m)) out.push('whatsapp_otp');
  if (totpAllowed(m) && m.user.totp_confirmed_at && m.user.totp_secret) out.push('totp');
  return out;
}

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

// When a second step was finished with "Trust this device", the answer carries _trust (the cookie token). The controller turns it into the
// cookie and removes it from the body.
async function withTrust(result, match, opts, ctx) {
  if (opts && opts.trustDevice === true) {
    const token = await security.trustDevice(match.user.id, opts.deviceToken, ctx);
    return { ...result, _trust: token };
  }
  return result;
}

// The step after a right first factor (a password, or a Google sign in) for one chosen person:
//   sign up not finished       { registration_required, setup_token }  (a renter invited by the owner finishes here)
//   no second step switched on the person is signed in. Nothing is sent. This is every routine login.
//   second step, trusted browser  signed in
//   second step, new browser   { second_factor_required, methods, challenge }: the client asks which, and only then is a code made or checked
async function finishFirstFactor(chosen, { how, action }, ctx, opts = {}) {
  if (chosen.user.signup_pending) {
    return { registration_required: true, setup_token: signSetupToken(chosen.user.public_id), role: chosen.user.role, google_linked: Boolean(chosen.user.google_sub) };
  }
  const methods = secondFactorsOf(chosen);
  let summary = how;
  if (methods.length > 0) {
    const trusted = (await security.trustedMatches([chosen], opts.deviceToken)).length > 0;
    if (!trusted) return require('./secondFactor.service').challengeFor(chosen, methods);
    summary = `${how} from a trusted device`;
  }
  return completeLogin(chosen, action, summary, ctx);
}

async function completeLogin(chosen, action, summary, ctx) {
  if (chosen.user.role === 'tenant') await require('../tenantapp/access.service').markTenantSignedIn(chosen.user.public_id);
  await recordLogin(ctx, chosen, action, summary);
  return loginResult(chosen);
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

  const forTenant = opts.audience === 'tenant';
  let candidates = await resolveActiveUsersByPhone(phone, { roles: forTenant ? ['tenant'] : ['owner', 'staff'], requirePassword: true, includePending: forTenant });
  // A tenant only while the owner keeps the app switched on and the tenant is not archived.
  if (forTenant) candidates = await require('../tenantapp/access.service').onlyEnabledTenants(candidates);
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

  // Only a correct password gets this far. A person who switched a second step on is asked for it only after the password, so a stranger
  // learns nothing, and a WhatsApp message is never made for a wrong password.
  await loginThrottle.reset(phone);
  return finishFirstFactor(matched[0], { how: 'Signed in with a password', action: ACTIONS.AUTH_LOGIN_PASSWORD }, ctx, opts);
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
      u.two_factor_method, u.google_sub IS NOT NULL AS has_google, u.google_email,
      a.public_id AS apub, a.name AS aname, a.plan, a.status AS astatus
    FROM \`user\` u
    JOIN \`owner_account\` a ON a.id = u.owner_account_id
    WHERE u.id = ? AND a.id = ?
    LIMIT 1`,
    [context.userId, context.ownerAccountId]
  );

  if (!row) throw authError(404, 'user not found');

  // The same phone number on the other side of the product. A host who also rents a place somewhere (a tenant login with an open stay) is told
  // linked.tenant, and a renter whose phone also signs in as a host or team member is told linked.host. The apps show an "Open ... view" link from it.
  // Nothing is shared between the two logins: each side still needs its own password.
  const linked = { host: false, tenant: false };
  if (row.phone) {
    if (row.role === 'tenant') {
      const [[h]] = await pool.query("SELECT 1 AS x FROM `user` u JOIN `owner_account` a ON a.id = u.owner_account_id WHERE u.`phone` = ? AND u.`role` IN ('owner','staff') AND u.`status` = 'active' AND a.`status` = 'active' LIMIT 1", [row.phone]);
      linked.host = Boolean(h);
    } else {
      const [[t]] = await pool.query(
        "SELECT 1 AS x FROM `user` u JOIN `owner_account` a ON a.id = u.owner_account_id JOIN `tenant` te ON te.user_id = u.id AND te.owner_account_id = u.owner_account_id WHERE u.`phone` = ? AND u.`role` = 'tenant' AND u.`status` = 'active' AND a.`status` = 'active' AND te.`status` = 'active' AND te.`app_access` IN ('invited','active') AND EXISTS (SELECT 1 FROM `tenancy` ty WHERE ty.`tenant_id` = te.`id` AND ty.`owner_account_id` = te.`owner_account_id` AND ty.`status` = 'active') LIMIT 1",
        [row.phone]
      );
      linked.tenant = Boolean(t);
    }
  }

  return {
    linked,
    user:    {
      public_id: row.upub, name: row.uname, role: row.role, phone: row.phone,
      has_password: Number(row.has_password) === 1, has_authenticator: Number(row.has_authenticator) === 1,
      two_factor_method: row.two_factor_method || null,
      google: { linked: Number(row.has_google) === 1, email: row.google_email || null },
    },
    account: { public_id: row.apub, name: row.aname, plan: row.plan, status: row.astatus },
    // Set only for a read only support session: the owner app shows the red banner from it.
    ...(context.impersonated ? { support_session: { read_only: true, account_name: row.aname, expires_at: context.supportExpiresAt } } : {}),
  };
}

module.exports = {
  loginPassword, setPassword, getMe,
  // shared with the other auth services
  resolveActiveUsers, resolveActiveUsersByPhone, loginResult, recordLogin, checkNewPassword, accountChoices, checkAccountId, withTrust,
  whatsappAllowed, totpAllowed, secondFactorsOf, secondFactorOk, finishFirstFactor, completeLogin, MAX_PASSWORD_LENGTH,
};
