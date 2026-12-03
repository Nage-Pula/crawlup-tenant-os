'use strict';

// One place that makes, sends and checks the 6 digit WhatsApp codes. Every WhatsApp message is billed, so a code is sent ONLY by these flows:
//   verify_phone    signing up (owner or renter) and the phone has to be proved once
//   reset_password  forgot password
//   second_factor   a person who switched WhatsApp on as their second step, after a right password, and only when they pick it
// A routine password login sends nothing. The code is stored only as HMAC-SHA256(pepper, phone:purpose:code).
// A new code ends every older unused code of the same phone and purpose. 5 wrong tries lock a code. A right code is spent once.

const crypto = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const config = require('../../config/env');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { authError } = require('./errors');
const { sendWhatsAppOtp } = require('./whatsapp.sender');

const PURPOSES = ['verify_phone', 'reset_password', 'second_factor'];
const MAX_PER_WINDOW = 3;
const WINDOW_MINUTES = 15;
const MAX_ATTEMPTS = 5;
const RESEND_SECONDS = 45;

const hashCode = (phone, purpose, code) => crypto.createHmac('sha256', config.OTP_PEPPER).update(`${phone}:${purpose}:${code}`).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Why a send did not happen, for the caller to choose the next step:
//   undeliverable   Meta says the number is not on WhatsApp: offer the authenticator app
//   not_configured  this server has no WhatsApp yet: offer the authenticator app
//   failed          anything else (network, Meta outage): ask the person to try again
class OtpDeliveryError extends Error {
  constructor(kind, cause) { super(`otp delivery ${kind}`); this.kind = kind; this.cause = cause; }
}

const isWhatsappConfigured = () => Boolean(config.WHATSAPP.accessToken && config.WHATSAPP.phoneNumberId);

// Makes a code and sends it. deliver:false stores a row but sends nothing (an unknown phone behaves like a known one: same answer, same limit).
// userId (internal) is kept so a code can be tied to the person it was made for. ctx is the Express req or { ownerAccountId } for the log.
// Resolves { expiresInSeconds, resendAfterSeconds, devCode? }. Throws authError 429 over the limit, or OtpDeliveryError.
async function sendCode({ phone, purpose, userId = null, deliver = true, ctx = null }) {
  if (!PURPOSES.includes(purpose)) throw new Error('unknown otp purpose');
  const [[recent]] = await pool.query(
    'SELECT COUNT(*) AS cnt FROM `auth_otp_code` WHERE `phone_e164` = ? AND `purpose` = ? AND `created_at` > UTC_TIMESTAMP() - INTERVAL ? MINUTE',
    [phone, purpose, WINDOW_MINUTES]
  );
  if (recent.cnt >= MAX_PER_WINDOW) throw authError(429, 'too many code requests, try again shortly');

  const code = crypto.randomInt(100000, 1000000).toString();
  await pool.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `phone_e164` = ? AND `purpose` = ? AND `used_at` IS NULL', [phone, purpose]);
  const [ins] = await pool.query(
    'INSERT INTO `auth_otp_code` (`user_id`, `phone_e164`, `purpose`, `code_hash`, `expires_at`, `created_at`) VALUES (?, ?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE, UTC_TIMESTAMP())',
    [userId, phone, purpose, hashCode(phone, purpose, code), config.OTP_EXP_MINUTES]
  );
  const result = { expiresInSeconds: config.OTP_EXP_MINUTES * 60, resendAfterSeconds: RESEND_SECONDS };
  if (!deliver) return result;

  try {
    await sendWhatsAppOtp(phone, code);
  } catch (err) {
    await pool.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ?', [ins.insertId]);
    const kind = err && err.undeliverable ? 'undeliverable' : err && err.notConfigured ? 'not_configured' : 'failed';
    logSystemEvent(ctx, {
      source: 'whatsapp', level: kind === 'failed' ? 'error' : 'warn', code: `whatsapp.otp_${kind}`, status: 502,
      message: String(err && err.message).slice(0, 300), metadata: { purpose },
    });
    throw new OtpDeliveryError(kind, err);
  }
  if (config.DEV_OTP_ENABLED) result.devCode = code;
  return result;
}

// Database changes are committed before an error is thrown, so attempt counts are never rolled back.
// True when code is the newest live code for the phone and purpose (and, when userId is given, was made for that person). The code is spent.
// A wrong code counts an attempt, the 5th locks it.
async function checkCode({ phone, purpose, code, userId = null }) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
  return withTransaction(async (conn) => {
    const [[row]] = await conn.query(
      'SELECT `id`, `user_id`, `code_hash`, `attempts` FROM `auth_otp_code` WHERE `phone_e164` = ? AND `purpose` = ? AND `used_at` IS NULL AND `expires_at` > UTC_TIMESTAMP() ORDER BY `id` DESC LIMIT 1 FOR UPDATE',
      [phone, purpose]
    );
    if (!row) return false;
    if (row.attempts >= MAX_ATTEMPTS) {
      await conn.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ?', [row.id]);
      return false;
    }
    const right = sameHash(hashCode(phone, purpose, code), row.code_hash) && (userId === null || row.user_id === userId);
    if (!right) {
      const attempts = row.attempts + 1;
      await conn.query('UPDATE `auth_otp_code` SET `attempts` = ?, `used_at` = IF(? >= ?, UTC_TIMESTAMP(), NULL) WHERE `id` = ?', [attempts, attempts, MAX_ATTEMPTS, row.id]);
      return false;
    }
    const [res] = await conn.query('UPDATE `auth_otp_code` SET `used_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `used_at` IS NULL', [row.id]);
    return res.affectedRows === 1;
  });
}

module.exports = { sendCode, checkCode, OtpDeliveryError, isWhatsappConfigured, hashCode, MAX_PER_WINDOW, MAX_ATTEMPTS, RESEND_SECONDS };
