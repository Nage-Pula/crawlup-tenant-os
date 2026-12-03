'use strict';

const { authError } = require('./errors');
const svc = require('./auth.service');
const authn = require('./authenticator.service');
const security = require('./security.service');
const signup = require('./signup.service');
const reset = require('./passwordReset.service');
const second = require('./secondFactor.service');
const googleAuth = require('./googleAuth.service');
const google = require('./google.service');
const otp = require('./otpFlow.service');
const { IS_PRODUCTION } = require('../../config/env');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { contextFromRequest } = require('../audit/audit.service');

function handleError(err, res, next, req) {
  if (err.status && err.publicMessage) {
    if (req && err.status >= 400) {
      res.locals.sysLogged = true;
      logSystemEvent(req, { source: 'auth', level: err.status >= 500 ? 'error' : 'warn', code: err.code ? `auth.${err.code}` : 'auth.failed', status: err.status, message: err.publicMessage });
    }
    const body = { error: err.publicMessage };
    if (err.accounts) body.accounts = err.accounts;
    if (err.code) body.code = err.code;
    return res.status(err.status).json(body);
  }
  return next(err);
}

// The tenant app sends audience: 'tenant'. Anything else (or nothing) is the owner app. An unknown value is not an error: it is the owner path.
const audienceOf = (req) => (req.body && req.body.audience === 'tenant' ? 'tenant' : 'owner');

// Secure cookies in production and on any https request (behind the proxy, trust proxy makes req.secure true).
const secure = (req) => IS_PRODUCTION || req.secure === true;

// A handler that signs a person in: the trust token (when "Trust this device" was ticked) becomes a cookie and never reaches the body.
function loginHandler(fn) {
  return async (req, res, next) => {
    try {
      const { _trust: trustToken, ...result } = await fn(req);
      if (trustToken) security.setDeviceCookie(res, trustToken, secure(req));
      return res.json(result);
    } catch (err) { return handleError(err, res, next, req); }
  };
}

const plain = (fn, status = 200) => async (req, res, next) => {
  try { return res.status(status).json(await fn(req)); } catch (err) { return handleError(err, res, next, req); }
};

const opts = (req) => ({ trustDevice: req.body.trust_device === true, deviceToken: security.deviceCookie(req), audience: audienceOf(req) });

const config = plain(() => ({ google: google.publicConfig(), whatsapp: { configured: otp.isWhatsappConfigured() } }));

const loginPassword = loginHandler((req) => {
  const { phone, password, ownerAccountPublicId } = req.body;
  return svc.loginPassword(phone, password, ownerAccountPublicId, contextFromRequest(req), opts(req));
});

const secondFactorSend = plain((req) => second.send(req.body.challenge, req.body.method, req));
const secondFactorVerify = loginHandler((req) => second.verify(req.body.challenge, req.body.method, req.body.code, contextFromRequest(req), opts(req)));

const googleVerify = plain((req) => googleAuth.verify(req.body));
const googleLogin = loginHandler((req) => googleAuth.login(req.body, contextFromRequest(req), opts(req)));
const googleLink = plain((req) => googleAuth.link(req.context, req.body, contextFromRequest(req)));

const forgotStart = plain((req) => reset.start(req.body.phone, req, { audience: audienceOf(req) }));
const forgotReset = plain((req) => reset.reset(req.body.phone, req.body.code, req.body.password, contextFromRequest(req), { audience: audienceOf(req) }));

const register = plain((req) => signup.registerOwner(req.body), 201);
const signupSendCode = plain((req) => signup.sendCode(req.body, req));
const signupUseAuthenticator = plain((req) => signup.useAuthenticator(req.body), 201);
const signupConfirm = plain((req) => signup.confirm(req.body, contextFromRequest(req)));

const setTwoFactorMethod = plain((req) => security.setTwoFactorMethod(req.context, req.body.method, contextFromRequest(req)));
const setPassword = plain((req) => svc.setPassword(req.context, req.body, contextFromRequest(req)));
const authenticatorSetup = plain((req) => authn.setupForSelf(req.context), 201);
const authenticatorConfirm = plain((req) => authn.confirmForSelf(req.context, req.body, contextFromRequest(req)));
const authenticatorDisable = plain((req) => authn.disableForSelf(req.context, req.body, contextFromRequest(req)));
const securityOverview = plain((req) => security.overview(req.context));
const regenerateBackupCodes = plain((req) => security.regenerateForSelf(req.context, contextFromRequest(req)), 201);
// Silent session refresh: needs a valid session token (requireAuth), answers a fresh one. A support (read only) token never gets one,
// and a session past its hard end gets a 401, so the browser signs out.
const refresh = plain((req) => {
  const { freshToken } = require('../../middleware/requireAuth');
  const t = req.sessionToken;
  const token = t && freshToken(t.payload, t.state);
  if (!token) throw authError(401, 'unauthorized');
  return { token };
});
const me = plain((req) => svc.getMe(req.context));

async function revokeDevices(req, res, next) {
  try {
    const result = await security.revokeForSelf(req.context, contextFromRequest(req));
    security.clearDeviceCookie(res, secure(req));
    return res.json(result);
  } catch (err) { return handleError(err, res, next, req); }
}

module.exports = {
  config, loginPassword, secondFactorSend, secondFactorVerify, googleVerify, googleLogin, googleLink, forgotStart, forgotReset, register,
  signupSendCode, signupUseAuthenticator, signupConfirm, setTwoFactorMethod, setPassword, authenticatorSetup, authenticatorConfirm,
  authenticatorDisable, securityOverview, regenerateBackupCodes, revokeDevices, me, refresh,
};
