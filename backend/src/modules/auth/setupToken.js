'use strict';

// The short lived token of an unfinished sign up or authenticator setup. It has its own claim names (su, scp), so it can never be used as a
// normal session token.

const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../config/env');
const { isUuid } = require('../../utils/ids');
const { authError } = require('./errors');

const SETUP_SCOPE = 'totp_setup';
const SETUP_MINUTES = 30;

function signSetupToken(userPublicId, minutes = SETUP_MINUTES) {
  return jwt.sign({ su: userPublicId, scp: SETUP_SCOPE }, JWT_SECRET, { expiresIn: `${minutes}m` });
}

function readSetupToken(token) {
  let payload;
  try { payload = jwt.verify(String(token || ''), JWT_SECRET); } catch (_e) { throw authError(401, 'setup link expired, start again'); }
  if (!payload || payload.scp !== SETUP_SCOPE || !isUuid(payload.su)) throw authError(401, 'setup link expired, start again');
  return payload.su.toLowerCase();
}

module.exports = { signSetupToken, readSetupToken, SETUP_MINUTES };
