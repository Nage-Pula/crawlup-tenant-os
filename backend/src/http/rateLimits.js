'use strict';

const crypto = require('node:crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { verifyToken } = require('../modules/auth/token.service');
const { isUuid } = require('../utils/ids');

// Rate limits that work for a building where 30 people share one WiFi address.
//  * The general API limiter counts a signed in person by their user id, not by IP. Only an unsigned call is counted by IP.
//  * The login limiters count by IP plus the phone (or the second step challenge), so one flatmate who mistypes does not lock the others
//    out, and a second, wider per IP ceiling still stops one address from trying thousands of phones.
//  * Reads that the login screen and the session need on every load (/auth/config, /auth/me, /auth/refresh) are not login attempts and
//    are never counted by the login limiters.
// The IP is req.ip: with trust proxy set (TRUST_PROXY_HOPS=1) it is the client address nginx saw, never 127.0.0.1.

const tooMany = (_req, res) => res.status(429).json({ error: 'too many requests, please try again later' });

// The user id of a valid session token, or null. A scoped token (second step, setup link) is not a session.
function sessionUser(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  try {
    const p = verifyToken(header.slice(7));
    if ('scp' in p || !isUuid(p.sub)) return null;
    return String(p.sub).toLowerCase();
  } catch (_err) { return null; }
}

const ipOf = (req) => ipKeyGenerator(req.ip || '0.0.0.0');

// Per user for a signed in call (userMax), per IP for an unsigned one (ipMax).
function createApiLimiter({ userMax, ipMax, windowMs }) {
  return rateLimit({
    windowMs,
    limit: (req) => (sessionUser(req) ? userMax : ipMax),
    keyGenerator: (req) => { const u = sessionUser(req); return u ? `u:${u}` : `ip:${ipOf(req)}`; },
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: tooMany,
  });
}

// Who is trying: the phone, the email, or the second step challenge (hashed). Empty when the body names none.
function identityOf(req) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const raw = b.phone || b.email || b.username || b.challenge || '';
  if (!raw) return '';
  return crypto.createHash('sha256').update(String(raw).trim().toLowerCase()).digest('hex').slice(0, 16);
}

// Two limiters for the login mutations: per IP and identity (authMax), and per IP alone (ipCeiling).
function createAuthLimiters({ authMax, ipCeiling, windowMs }) {
  const common = { windowMs, standardHeaders: 'draft-7', legacyHeaders: false, handler: tooMany };
  return [
    rateLimit({ ...common, limit: authMax, keyGenerator: (req) => `${ipOf(req)}|${identityOf(req)}` }),
    rateLimit({ ...common, limit: ipCeiling, keyGenerator: (req) => ipOf(req) }),
  ];
}

module.exports = { createApiLimiter, createAuthLimiters, sessionUser };
