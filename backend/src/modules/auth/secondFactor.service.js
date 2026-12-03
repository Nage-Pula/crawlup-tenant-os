'use strict';

// The optional second step after a right password (or a right Google sign in), for a person who switched one on in Integrations.
//   challenge   a 10 minute token that says "this person already passed the first step". Nothing can be sent or checked without it, so a stranger
//               can never make a WhatsApp message cost money, and a wrong password never reaches this file.
//   send        only for method whatsapp_otp, and only when the person picks it: makes and sends one WhatsApp code. The authenticator app needs no send.
//   verify      the WhatsApp code, the app code, or a recovery code. A wrong try counts toward the same lockout as a wrong password.

const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../config/env');
const { isUuid } = require('../../utils/ids');
const loginThrottle = require('./loginThrottle.service');
const otp = require('./otpFlow.service');
const { ACTIONS } = require('../audit/actions');
const { authError } = require('./errors');

const SCOPE = 'mfa';
const MINUTES = 10;
const METHODS = ['whatsapp_otp', 'totp'];

function challengeFor(m, methods) {
  const challenge = jwt.sign({ mu: m.user.public_id, ma: m.account.public_id, scp: SCOPE }, JWT_SECRET, { expiresIn: `${MINUTES}m` });
  return { second_factor_required: true, methods, challenge, expires_in_seconds: MINUTES * 60 };
}

const expired = () => authError(401, 'that sign in expired, please start again');

async function load(challenge) {
  const auth = require('./auth.service');
  let p;
  try { p = jwt.verify(String(challenge || ''), JWT_SECRET); } catch (_e) { throw expired(); }
  if (!p || p.scp !== SCOPE || !isUuid(p.mu)) throw expired();
  const [m] = await auth.resolveActiveUsers({ userPublicId: p.mu.toLowerCase(), roles: ['owner', 'staff'] });
  if (!m || m.account.public_id !== p.ma) throw expired();
  const methods = auth.secondFactorsOf(m);
  if (methods.length === 0) throw expired();
  return { m, methods };
}

function pick(method, methods) {
  if (!METHODS.includes(method) || !methods.includes(method)) throw authError(400, 'that way of confirming is not switched on for this account');
  return method;
}

async function send(challenge, method, req) {
  const { m, methods } = await load(challenge);
  pick(method, methods);
  if (method !== 'whatsapp_otp') throw authError(400, 'the authenticator app needs no code to be sent');
  const phone = m.user.phone;
  await loginThrottle.assertNotLocked(phone);
  try {
    const sent = await otp.sendCode({ phone, purpose: 'second_factor', userId: m.user.id, ctx: req });
    return { sent: true, method: 'whatsapp_otp', ...sent };
  } catch (err) {
    if (!(err instanceof otp.OtpDeliveryError)) throw err;
    // The number cannot get WhatsApp: the app is the way in, when there is one.
    if (methods.includes('totp') && err.kind !== 'failed') return { sent: false, method: 'whatsapp_otp', fallback: 'totp', message: 'WhatsApp is not available for this number, use your authenticator app.' };
    throw authError(503, methods.includes('totp') ? 'could not send the WhatsApp code, try again or use your authenticator app' : 'could not send the WhatsApp code, please try again in a minute', 'otp_send_failed');
  }
}

async function verify(challenge, method, code, ctx, opts = {}) {
  const auth = require('./auth.service');
  const { m, methods } = await load(challenge);
  pick(method, methods);
  await loginThrottle.assertNotLocked(m.user.phone);
  let ok = false;
  if (typeof code === 'string') {
    ok = method === 'totp'
      ? await auth.secondFactorOk(m, code)
      : await otp.checkCode({ phone: m.user.phone, purpose: 'second_factor', code, userId: m.user.id });
  }
  if (!ok) {
    await loginThrottle.recordFailure(m.user.phone);
    throw authError(401, 'invalid or expired code');
  }
  await loginThrottle.reset(m.user.phone);
  const how = method === 'totp' ? 'Signed in with a second step: authenticator app' : 'Signed in with a second step: WhatsApp code';
  const result = await auth.completeLogin(m, ACTIONS.AUTH_LOGIN_SECOND_FACTOR, how, ctx);
  return auth.withTrust(result, m, opts, ctx);
}

module.exports = { challengeFor, send, verify };
