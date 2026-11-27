'use strict';

const svc = require('./auth.service');
const authn = require('./authenticator.service');
const security = require('./security.service');
const waOtp = require('./whatsappOtp.service');
const { IS_PRODUCTION } = require('../../config/env');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { contextFromRequest } = require('../audit/audit.service');

function handleError(err, res, next, req) {
  if (err.status && err.publicMessage) {
    if (req && err.status >= 400) {
      res.locals.sysLogged = true;
      logSystemEvent(req, { source: 'auth', level: err.status >= 500 ? 'error' : 'warn', code: 'auth.failed', status: err.status, message: err.publicMessage });
    }
    const body = { error: err.publicMessage };
    if (err.accounts) body.accounts = err.accounts;
    return res.status(err.status).json(body);
  }
  return next(err);
}

async function requestOtp(req, res, next) {
  try {
    const result = await svc.requestOtp(req.body.phone, security.deviceCookie(req));
    return res.json({ requested: true, ...result });
  } catch (err) {
    return handleError(err, res, next, req);
  }
}

async function verifyOtp(req, res, next) {
  try {
    const { phone, code, ownerAccountPublicId, trust_device: trustDevice } = req.body;
    const opts = { trustDevice: trustDevice === true, deviceToken: security.deviceCookie(req) };
    const { _trust: trustToken, ...result } = await svc.verifyOtpAndLogin(phone, code, ownerAccountPublicId, contextFromRequest(req), opts);
    if (trustToken) security.setDeviceCookie(res, trustToken, secure(req));
    return res.json(result);
  } catch (err) {
    return handleError(err, res, next, req);
  }
}

async function sendWhatsappOtp(req, res, next) {
  try { return res.json(await waOtp.sendLoginOtp(req.body.phone, req)); } catch (err) { return handleError(err, res, next, req); }
}

async function verifyWhatsappOtp(req, res, next) {
  try {
    const { phone, code, ownerAccountPublicId, trust_device: trustDevice } = req.body;
    const opts = { trustDevice: trustDevice === true, deviceToken: security.deviceCookie(req) };
    const { _trust: trustToken, ...result } = await waOtp.verifyLoginOtp(phone, code, ownerAccountPublicId, contextFromRequest(req), opts);
    if (trustToken) security.setDeviceCookie(res, trustToken, secure(req));
    return res.json(result);
  } catch (err) { return handleError(err, res, next, req); }
}

async function setTwoFactorMethod(req, res, next) {
  try { return res.json(await security.setTwoFactorMethod(req.context, req.body.method, contextFromRequest(req))); } catch (err) { return handleError(err, res, next, req); }
}

// Secure cookies in production and on any https request (behind the proxy, trust proxy makes req.secure true).
const secure = (req) => IS_PRODUCTION || req.secure === true;

async function loginTrusted(req, res, next) {
  try {
    const { phone, ownerAccountPublicId } = req.body;
    return res.json(await svc.loginTrusted(phone, ownerAccountPublicId, security.deviceCookie(req), contextFromRequest(req)));
  } catch (err) {
    return handleError(err, res, next, req);
  }
}

async function securityOverview(req, res, next) {
  try { return res.json(await security.overview(req.context)); } catch (err) { return handleError(err, res, next, req); }
}

async function regenerateBackupCodes(req, res, next) {
  try { return res.status(201).json(await security.regenerateForSelf(req.context, contextFromRequest(req))); } catch (err) { return handleError(err, res, next, req); }
}

async function revokeDevices(req, res, next) {
  try {
    const result = await security.revokeForSelf(req.context, contextFromRequest(req));
    security.clearDeviceCookie(res, secure(req));
    return res.json(result);
  } catch (err) { return handleError(err, res, next, req); }
}

async function loginPassword(req, res, next) {
  try {
    const { phone, password, ownerAccountPublicId, code, trust_device: trustDevice } = req.body;
    const opts = { code, trustDevice: trustDevice === true, deviceToken: security.deviceCookie(req) };
    const { _trust: trustToken, ...result } = await svc.loginPassword(phone, password, ownerAccountPublicId, contextFromRequest(req), opts);
    if (trustToken) security.setDeviceCookie(res, trustToken, secure(req));
    return res.json(result);
  } catch (err) {
    return handleError(err, res, next, req);
  }
}

async function setPassword(req, res, next) {
  try {
    const result = await svc.setPassword(req.context, req.body, contextFromRequest(req));
    return res.json(result);
  } catch (err) {
    return handleError(err, res, next, req);
  }
}

async function me(req, res, next) {
  try {
    const result = await svc.getMe(req.context);
    return res.json(result);
  } catch (err) {
    return handleError(err, res, next, req);
  }
}

async function register(req, res, next) {
  try { return res.status(201).json(await authn.register(req.body, { passwordRequired: true })); } catch (err) { return handleError(err, res, next, req); }
}

async function registerConfirm(req, res, next) {
  try { return res.json(await authn.confirm(req.body, contextFromRequest(req))); } catch (err) { return handleError(err, res, next, req); }
}

async function authenticatorSetup(req, res, next) {
  try { return res.status(201).json(await authn.setupForSelf(req.context)); } catch (err) { return handleError(err, res, next, req); }
}

module.exports = { sendWhatsappOtp, verifyWhatsappOtp, setTwoFactorMethod, loginTrusted, securityOverview, regenerateBackupCodes, revokeDevices, requestOtp, verifyOtp, loginPassword, setPassword, me, register, registerConfirm, authenticatorSetup };
