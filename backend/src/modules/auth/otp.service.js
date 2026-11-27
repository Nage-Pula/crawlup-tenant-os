'use strict';

const { randomInt } = require('crypto');
const pool = require('../../db/pool');
const { hashValue } = require('../../utils/hash');
const config = require('../../config/env');
const { authError } = require('./errors');

function generateCode() {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

async function createOtp(phone) {
  const [[recent]] = await pool.query(
    'SELECT COUNT(*) AS cnt FROM `otp_code` WHERE `phone` = ? AND `created_at` > UTC_TIMESTAMP() - INTERVAL 60 SECOND',
    [phone]
  );
  if (recent.cnt > 0) {
    throw authError(429, 'too many otp requests, try again shortly');
  }

  const [[hourly]] = await pool.query(
    'SELECT COUNT(*) AS cnt FROM `otp_code` WHERE `phone` = ? AND `created_at` > UTC_TIMESTAMP() - INTERVAL 1 HOUR',
    [phone]
  );
  if (hourly.cnt >= 5) {
    throw authError(429, 'too many otp requests, try again shortly');
  }

  const code = generateCode();
  const codeHash = await hashValue(code);

  await pool.query(
    'INSERT INTO `otp_code` (`phone`, `code_hash`, `expires_at`, `created_at`) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE, UTC_TIMESTAMP())',
    [phone, codeHash, config.OTP_EXP_MINUTES]
  );

  return { code, expiresInSeconds: config.OTP_EXP_MINUTES * 60 };
}

module.exports = { createOtp };
