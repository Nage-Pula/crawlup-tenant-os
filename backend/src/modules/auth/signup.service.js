'use strict';

// Sign up of an owner (a new account on a 30 day trial) and the registration of a renter the owner switched the app on for.
//
// Owner:   1. (optional) Google sign in (google.verify gives a google_ticket)  2. the form (name, business, phone, city, password, the ticket)  3. the phone is
//          proved ONCE: a WhatsApp code, or, when the number is not on WhatsApp, the authenticator app  4. signed in. The app then asks whether to
//          turn on Google Authenticator now; "no" leaves it under Integrations. Google is optional (mobile + password + WhatsApp code is enough).
// Renter:  the owner's invitation made the login (signup_pending). Signing in with the invitation password answers registration_required, then the
//          same steps 3 and 4 run, plus a Google account and a password of the renter's own.
// WhatsApp is billed per message: exactly one code is sent here (the verify), and none at any later login.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { normalizePhone } = require('../../utils/phone');
const { hashValue } = require('../../utils/hash');
const { newPublicId } = require('../../utils/ids');
const totp = require('../platform/totp');
const loginThrottle = require('./loginThrottle.service');
const otp = require('./otpFlow.service');
const google = require('./google.service');
const { ACTIONS } = require('../audit/actions');
const { authError } = require('./errors');
const authService = require('./auth.service');
const security = require('./security.service');
const authenticator = require('./authenticator.service');
const { signSetupToken, readSetupToken, SETUP_MINUTES } = require('./setupToken');

const PUBLIC_FIELDS = ['name', 'business_name', 'phone', 'email', 'city', 'expected_properties', 'accept_terms', 'password', 'google_ticket'];
const ADMIN_FIELDS = ['name', 'business_name', 'phone', 'email', 'city', 'expected_properties', 'accept_terms', 'password'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function text(value, field, min, max) {
  if (typeof value !== 'string') throw authError(400, `${field} is required`);
  const v = value.replace(/\s+/g, ' ').trim();
  if (v.length < min) throw authError(400, `${field} is required`);
  if (v.length > max) throw authError(400, `${field} is too long`);
  return v;
}

// lenient (the public form): property name, city, email and number of properties are optional, so a host can sign up with a name, a mobile
// number and a password. Missing ones get quiet defaults (the admin form still asks for all of them).
function clean(body, allowed, { passwordRequired, needEmail, lenient = false }) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw authError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw authError(400, `field not allowed: ${k.slice(0, 40)}`);
  const phone = normalizePhone(body.phone);
  if (!phone) throw authError(400, 'invalid phone');
  const props = lenient && (body.expected_properties === undefined || body.expected_properties === null || body.expected_properties === '') ? 1 : Number(body.expected_properties);
  if (!Number.isInteger(props) || props < 1 || props > 10000) throw authError(400, 'number of properties must be a whole number from 1 to 10000');
  if (body.accept_terms !== true) throw authError(400, 'please accept the terms to continue');
  if (passwordRequired || body.password !== undefined) authService.checkNewPassword(body.password);
  let email = null;
  if (needEmail || (lenient && typeof body.email === 'string' && body.email.trim() !== '')) {
    email = text(body.email, 'email', 3, 190).toLowerCase();
    if (!EMAIL.test(email)) throw authError(400, 'invalid email');
  }
  const name = text(body.name, 'name', 2, 100);
  const given = (v) => typeof v === 'string' && v.trim() !== '';
  return {
    phone, email, props, password: body.password === undefined ? null : body.password, name,
    business: lenient && !given(body.business_name) ? `${name.slice(0, 80)}'s property` : text(body.business_name, 'business name', 2, 150),
    city: lenient && !given(body.city) ? '' : text(body.city, 'city', 2, 100),
  };
}

// Makes (or, for a sign up that was never finished, restarts) the account, its owner and the registration record.
// pending: the person must still prove the phone (the public form). The platform admin opening an account for a host vouches for it: not pending.
async function createOwner(d, { pending, googleProfile }) {
  const passwordHash = d.password === null ? null : await hashValue(d.password);
  return withTransaction(async (conn) => {
    const [owners] = await conn.query(
      "SELECT u.id, u.public_id, u.signup_pending, r.id AS reg_id, r.owner_account_id FROM `user` u LEFT JOIN `owner_registration` r ON r.user_id = u.id WHERE u.phone = ? AND u.role = 'owner' FOR UPDATE",
      [d.phone]
    );
    const unfinished = owners.find((o) => o.reg_id && Number(o.signup_pending) === 1);
    if (owners.length > 0 && !unfinished) throw authError(409, 'this phone is already registered, please sign in');
    if (owners.length > 1) throw authError(409, 'this phone is already registered, please sign in');
    const gsub = googleProfile ? googleProfile.sub : null;
    const gemail = googleProfile ? googleProfile.email : null;

    let userId; let userPublicId; let accountId;
    if (unfinished) {
      userId = unfinished.id; userPublicId = unfinished.public_id; accountId = unfinished.owner_account_id;
      await conn.query('UPDATE `owner_account` SET `name` = ? WHERE `id` = ?', [d.business, accountId]);
      await conn.query(
        'UPDATE `user` SET `name` = ?, `google_sub` = ?, `google_email` = ?, `google_linked_at` = IF(? IS NULL, NULL, UTC_TIMESTAMP()), `password_hash` = COALESCE(?, `password_hash`), `password_changed_at` = IF(? IS NULL, `password_changed_at`, UTC_TIMESTAMP()) WHERE `id` = ?',
        [d.name, gsub, gemail, gsub, passwordHash, passwordHash, userId]
      );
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
        "INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `password_hash`, `password_changed_at`, `status`, `signup_pending`, `google_sub`, `google_email`, `google_linked_at`) VALUES (?, ?, 'owner', ?, ?, ?, IF(? IS NULL, NULL, UTC_TIMESTAMP()), 'active', ?, ?, ?, IF(? IS NULL, NULL, UTC_TIMESTAMP()))",
        [userPublicId, accountId, d.name, d.phone, passwordHash, passwordHash, pending ? 1 : 0, gsub, gemail, gsub]
      );
      userId = usr.insertId;
      await conn.query(
        'INSERT INTO `owner_registration` (`public_id`, `owner_account_id`, `user_id`, `contact_name`, `business_name`, `email`, `city`, `expected_properties`, `terms_accepted_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [newPublicId(), accountId, userId, d.name, d.business, d.email, d.city, d.props]
      );
    }
    return { userId, userPublicId, accountId };
  });
}

// POST /auth/register (public). Mobile + password is enough (the WhatsApp code that follows proves the number). A google_ticket is optional: when
// given, the Google account is linked and its verified email is the account email (a typed email is then refused); without it the typed email,
// if any, is kept.
async function registerOwner(body) {
  const withGoogle = Boolean(body && body.google_ticket);
  const ticket = withGoogle ? google.readTicket(body.google_ticket) : null;
  if (withGoogle && body.email !== undefined && body.email !== '') throw authError(400, 'field not allowed: email');
  const d = clean(body, PUBLIC_FIELDS, { passwordRequired: true, needEmail: false, lenient: true });
  if (ticket) {
    d.email = ticket.email;
    const [taken] = await pool.query("SELECT 1 AS x FROM `user` WHERE `google_sub` = ? AND `role` = 'owner' AND `signup_pending` = 0 LIMIT 1", [ticket.sub]);
    if (taken.length > 0) throw authError(409, 'this Google account already has a CrawlUP account, please sign in with Google');
  }
  if (d.email === null) d.email = '';
  const made = await createOwner(d, { pending: true, googleProfile: ticket });
  return {
    setup_token: signSetupToken(made.userPublicId, SETUP_MINUTES), account_name: d.business, phone: d.phone,
    whatsapp_available: otp.isWhatsappConfigured() || require('../../config/env').IS_DEV, next: 'verify_phone',
  };
}

// The platform admin opens an account for a host (a call, a visit): same account, no Google and no phone proof, and the admin gets the QR.
async function registerByAdmin(body) {
  const d = clean(body, ADMIN_FIELDS, { passwordRequired: false, needEmail: true });
  const made = await createOwner(d, { pending: false, googleProfile: null });
  const setup = await authenticator.startSetup(pool, made.userId, made.userPublicId, d.phone, SETUP_MINUTES);
  return { ...setup, account_name: d.business };
}

// The unfinished person a setup token names, with the account active.
async function loadPending(token) {
  const publicId = readSetupToken(token);
  const [[row]] = await pool.query(
    "SELECT u.id, u.public_id, u.role, u.phone, u.name, u.password_hash, u.signup_pending, u.google_sub, u.totp_secret, u.two_factor_method FROM `user` u JOIN `owner_account` a ON a.id = u.owner_account_id WHERE u.public_id = ? AND u.status = 'active' AND a.status = 'active' LIMIT 1",
    [publicId]
  );
  if (!row || Number(row.signup_pending) !== 1) throw authError(401, 'setup link expired, start again');
  return row;
}

// POST /auth/signup/send-code. The one WhatsApp message of a sign up. A number Meta cannot reach (or a server with no WhatsApp yet) is not an error:
// the answer is the authenticator app instead, so the person can still finish.
async function sendCode(body, req) {
  const u = await loadPending(body && body.setup_token);
  try {
    const sent = await otp.sendCode({ phone: u.phone, purpose: 'verify_phone', userId: u.id, ctx: req });
    return { method: 'whatsapp_otp', ...sent };
  } catch (err) {
    if (!(err instanceof otp.OtpDeliveryError)) throw err;
    if (err.kind === 'failed') throw authError(503, 'could not send the WhatsApp code, please try again in a minute, or use the authenticator app', 'otp_send_failed');
    if (err.kind === 'undeliverable') await pool.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` = ?", [u.id]);
    return { method: 'authenticator', reason: err.kind === 'undeliverable' ? 'whatsapp_unavailable' : 'whatsapp_not_configured', ...(await startAuthenticator(u)) };
  }
}

const startAuthenticator = (u) => authenticator.startSetup(pool, u.id, u.public_id, u.phone, SETUP_MINUTES);

// POST /auth/signup/use-authenticator: the person chooses the app themselves, no WhatsApp message is made.
async function useAuthenticator(body) {
  const u = await loadPending(body && body.setup_token);
  return { method: 'authenticator', ...(await startAuthenticator(u)) };
}

// POST /auth/signup/confirm { setup_token, method, code, password?, google_ticket? }. Proves the phone, finishes the sign up and signs the person in.
async function confirm(body, ctx) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const u = await loadPending(input.setup_token);
  const method = input.method === 'authenticator' ? 'authenticator' : input.method === 'whatsapp' ? 'whatsapp' : null;
  if (!method) throw authError(400, 'method must be whatsapp or authenticator');
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  const key = `s:${u.public_id.replace(/-/g, '').slice(0, 16)}`;
  await loginThrottle.assertNotLocked(key);

  // Everything that can be refused for a reason other than the code is checked first, so a code is never spent on a request that would fail anyway.
  let newHash = null;
  if (u.role === 'tenant' || input.password !== undefined) { authService.checkNewPassword(input.password); newHash = await hashValue(input.password); }
  if (!newHash && !u.password_hash) throw authError(400, 'please choose a password');
  let gProfile = null;
  // Google is optional for everyone: the phone code is the proof, and Google can be linked later under Integrations.
  if (!u.google_sub && input.google_ticket) gProfile = google.readTicket(input.google_ticket);

  let step = null;
  if (method === 'authenticator') {
    if (!u.totp_secret) throw authError(409, 'start the authenticator setup first');
    try { step = totp.verify(totp.open(u.totp_secret), code); } catch (_e) { step = null; }
  }
  const right = method === 'authenticator' ? step !== null : await otp.checkCode({ phone: u.phone, purpose: 'verify_phone', code, userId: u.id });
  if (!right) {
    await loginThrottle.recordFailure(key);
    throw authError(401, 'that code is not right, check it and try again');
  }
  await loginThrottle.reset(key);

  await withTransaction(async (conn) => {
    const sets = ['`signup_pending` = 0', '`phone_verified_at` = UTC_TIMESTAMP()'];
    const params = [];
    if (method === 'whatsapp') sets.push("`whatsapp_status` = 'ok'");
    else {
      sets.push('`totp_confirmed_at` = UTC_TIMESTAMP()', '`last_totp_step` = ?');
      params.push(step);
      // The app is on: for an owner or staff member it is a second step of the sign in. A renter signs in with a password only.
      if (u.role !== 'tenant') { sets.push("`two_factor_method` = CASE WHEN `two_factor_method` IN ('whatsapp_otp','both') THEN 'both' ELSE 'totp' END"); }
    }
    if (newHash) { sets.push('`password_hash` = ?', '`password_changed_at` = UTC_TIMESTAMP()'); params.push(newHash); }
    if (gProfile) { sets.push('`google_sub` = ?', '`google_email` = ?', '`google_linked_at` = UTC_TIMESTAMP()'); params.push(gProfile.sub, gProfile.email); }
    await conn.query(`UPDATE \`user\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`signup_pending\` = 1`, [...params, u.id]);
  });
  require('../../middleware/authCache').invalidateUser(u.public_id);

  const [chosen] = await authService.resolveActiveUsers({ userPublicId: u.public_id, roles: [u.role] });
  if (!chosen) throw authError(401, 'setup link expired, start again');
  if (u.role === 'tenant') await require('../tenantapp/access.service').markTenantSignedIn(u.public_id);
  await authService.recordLogin(ctx, chosen, ACTIONS.AUTH_SIGNUP_COMPLETE, method === 'whatsapp' ? 'Finished sign up, phone verified on WhatsApp' : 'Finished sign up, phone verified with the authenticator app');
  const out = { ...authService.loginResult(chosen), next: method === 'whatsapp' && u.role !== 'tenant' ? 'offer_authenticator' : 'done' };
  if (method === 'authenticator') out.backup_codes = await security.regenerateBackupCodes(u.id);
  return out;
}

module.exports = { registerOwner, registerByAdmin, sendCode, useAuthenticator, confirm };
