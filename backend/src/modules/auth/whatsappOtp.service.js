'use strict';

// Sign in with a 6 digit code sent on WhatsApp.
//   send    makes a code, stores only HMAC-SHA256(pepper, phone:purpose:code), sends it. Max 3 codes per phone per 15 minutes. A phone with no
//           eligible account gets the same answer and the same limit but nothing is sent, so the endpoint does not reveal who has an account.
//   verify  the newest unused, unexpired code is checked. 5 wrong tries lock it. A right code is spent once (used_at) and signs the person in.
// A new code ends every older unused code of that phone.

const crypto = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const config = require('../../config/env');
const { OTP_PEPPER, DEV_OTP_ENABLED } = config;
const { normalizePhone } = require('../../utils/phone');
const { ACTIONS } = require('../audit/actions');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { authError } = require('./errors');
const authService = require('./auth.service');
const { sendWhatsAppOtp } = require('./whatsapp.sender');

const PURPOSE = 'login';
const MAX_PER_WINDOW = 3;
const WINDOW_MINUTES = 15;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 45;

const hashCode = (phone, code) => crypto.createHmac('sha256', OTP_PEPPER).update(`${phone}:${PURPOSE}:${code}`).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const invalid = () => authError(401, 'invalid or expired code');

async function sendLoginOtp(rawPhone, req) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(400, 'invalid phone');

  const [[recent]] = await pool.query(
    'SELECT COUNT(*) AS cnt FROM `auth_otp_code` WHERE `phone_e164` = ? AND `purpose` = ? AND `created_at` > UTC_TIMESTAMP() - INTERVAL ? MINUTE',
    [phone, PURPOSE, WINDOW_MINUTES]
  );
  if (recent.cnt >= MAX_PER_WINDOW) throw authError(429, 'too many otp requests, try again shortly');

  const eligible = (await authService.resolveActiveUsersByPhone(phone)).filter(authService.whatsappAllowed);
  const code = crypto.randomInt(100000, 1000000).toString();
  await pool.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `phone_e164` = ? AND `purpose` = ? AND `used_at` IS NULL', [phone, PURPOSE]);
  const [ins] = await pool.query(
    'INSERT INTO `auth_otp_code` (`user_id`, `phone_e164`, `purpose`, `code_hash`, `expires_at`, `created_at`) VALUES (?, ?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE, UTC_TIMESTAMP())',
    [eligible.length === 1 ? eligible[0].user.id : null, phone, PURPOSE, hashCode(phone, code), config.OTP_EXP_MINUTES]
  );

  const result = { requested: true, method: 'whatsapp_otp', expiresInSeconds: config.OTP_EXP_MINUTES * 60, resendAfterSeconds: RESEND_SECONDS };
  if (eligible.length === 0) return result;

  try {
    await sendWhatsAppOtp(phone, code);
  } catch (err) {
    await pool.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ?', [ins.insertId]);
    logSystemEvent(req, {
      source: 'whatsapp', level: 'error', code: 'whatsapp.otp_send_failed', status: 502, message: String(err && err.message).slice(0, 300),
      ownerAccountId: eligible.length === 1 ? eligible[0].account.id : null,
    });
    throw authError(502, 'could not send the WhatsApp code, try again or use your authenticator app');
  }
  if (DEV_OTP_ENABLED) result.devCode = code;
  return result;
}

// Database changes are committed before an error is thrown, so attempt counts are never rolled back.
//   wrong code                         attempts + 1 (the 5th wrong try locks the code), 401
//   right code, no eligible account    spent, 401
//   right code, several accounts, no id  409 with the list, NOT spent, no attempt counted
//   id that is not one of the phone's  attempts + 1, 401
async function verifyLoginOtp(rawPhone, code, ownerAccountPublicId, ctx, opts = {}) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw authError(400, 'invalid phone');
  authService.checkAccountId(ownerAccountPublicId);
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw invalid();

  const outcome = await withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      'SELECT `id`, `code_hash`, `attempts` FROM `auth_otp_code` WHERE `phone_e164` = ? AND `purpose` = ? AND `used_at` IS NULL AND `expires_at` > UTC_TIMESTAMP() ORDER BY `id` DESC LIMIT 1 FOR UPDATE',
      [phone, PURPOSE]
    );
    if (!row) return { error: invalid() };

    const spend = () => conn.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ?', [row.id]);
    const wrong = async () => {
      const attempts = row.attempts + 1;
      await conn.query('UPDATE `auth_otp_code` SET `attempts` = ?, `used_at` = IF(? >= ?, UTC_TIMESTAMP(), NULL) WHERE `id` = ?', [attempts, attempts, MAX_ATTEMPTS, row.id]);
      return { error: invalid() };
    };

    if (row.attempts >= MAX_ATTEMPTS) { await spend(); return { error: invalid() }; }
    if (!sameHash(hashCode(phone, code), row.code_hash)) return wrong();

    const matches = (await authService.resolveActiveUsersByPhone(phone, {}, conn)).filter(authService.whatsappAllowed);
    if (matches.length === 0) { await spend(); return { error: invalid() }; }

    let chosen;
    if (ownerAccountPublicId) {
      chosen = matches.find(m => m.account.public_id === ownerAccountPublicId);
      if (!chosen) return wrong();
    } else if (matches.length === 1) {
      chosen = matches[0];
    } else {
      const err = authError(409, 'multiple accounts');
      err.accounts = authService.accountChoices(matches);
      return { error: err };
    }
    const [res] = await conn.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `used_at` IS NULL', [row.id]);
    if (res.affectedRows !== 1) return { error: invalid() };
    return { chosen };
  });

  if (outcome.error) throw outcome.error;
  await authService.recordLogin(ctx, outcome.chosen, ACTIONS.AUTH_LOGIN_WHATSAPP_OTP, 'Signed in with a WhatsApp code');
  return authService.withTrust(authService.loginResult(outcome.chosen), outcome.chosen, opts, ctx);
}

module.exports = { sendLoginOtp, verifyLoginOtp, hashCode, MAX_PER_WINDOW, MAX_ATTEMPTS };
