'use strict';

// Sign in with Google (Google Identity Services). The browser gets a signed ID token (a JWT) from Google and sends it here as "credential".
// This file checks it: RS256 signature against Google's published keys, issuer, audience (our client id) and expiry, and that Google
// verified the email. What identifies a person is the Google subject id ("sub"), never the email: an email alone never grants access to an account.
//
// Without GOOGLE_CLIENT_ID (Platform > Settings, or .env) Google is simply off: isConfigured() is false, the app hides the button and the
// routes answer 503 google_not_configured. GOOGLE_CLIENT_SECRET is stored for a future server side code flow; the ID token flow does not need it.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../../config/env');
const { authError } = require('./errors');

const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const TICKET_SCOPE = 'google_ticket';
const TICKET_MINUTES = 20;

const rt = () => require('../../config/runtimeSettings');
const clientId = () => String(rt().get('GOOGLE_CLIENT_ID') || '').trim();
const isConfigured = () => clientId().length > 0;

let jwksCache = { keys: null, at: 0 };
let fetchJwks = async () => {
  const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new Error(`google keys status=${res.status}`);
  return res.json();
};
// Tests give their own keys here, so nothing calls Google.
function setJwksFetcher(fn) { fetchJwks = fn || fetchJwks; jwksCache = { keys: null, at: 0 }; }

async function keyFor(kid) {
  if (!jwksCache.keys || Date.now() - jwksCache.at > 3600 * 1000 || !jwksCache.keys.some((k) => k.kid === kid)) {
    const doc = await fetchJwks();
    jwksCache = { keys: Array.isArray(doc && doc.keys) ? doc.keys : [], at: Date.now() };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === kid);
  return jwk ? crypto.createPublicKey({ key: jwk, format: 'jwk' }) : null;
}

// Resolves { sub, email, name }. Every failure is the same 401, so a caller learns nothing about why.
async function verifyCredential(credential) {
  if (typeof credential !== 'string' || credential.length === 0) throw authError(400, 'credential is required');
  if (!isConfigured()) throw authError(503, 'Sign in with Google is not available yet', 'google_not_configured');
  const bad = () => authError(401, 'that Google sign in could not be verified, please try again', 'google_invalid');
  if (credential.length < 20 || credential.length > 4000) throw bad();
  let key;
  try {
    const decoded = jwt.decode(credential, { complete: true });
    if (!decoded || !decoded.header || decoded.header.alg !== 'RS256' || typeof decoded.header.kid !== 'string') throw bad();
    key = await keyFor(decoded.header.kid);
  } catch (err) {
    if (err && err.status) throw err;
    throw bad();
  }
  if (!key) throw bad();
  let payload;
  try {
    payload = jwt.verify(credential, key, { algorithms: ['RS256'], audience: clientId(), issuer: ISSUERS });
  } catch (_e) { throw bad(); }
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 64) throw bad();
  if (payload.email_verified !== true && payload.email_verified !== 'true') throw bad();
  if (typeof payload.email !== 'string' || !payload.email) throw bad();
  return { sub: payload.sub, email: String(payload.email).toLowerCase().slice(0, 190), name: typeof payload.name === 'string' ? payload.name.slice(0, 100) : '' };
}

// A short lived proof that this browser just signed in with that Google account. Sign up needs it; it carries its own claim names, so it can
// never be used as a session token.
function signTicket(profile) {
  return jwt.sign({ gs: profile.sub, ge: profile.email, gn: profile.name, scp: TICKET_SCOPE }, JWT_SECRET, { expiresIn: `${TICKET_MINUTES}m` });
}

function readTicket(token) {
  let p;
  try { p = jwt.verify(String(token || ''), JWT_SECRET); } catch (_e) { throw authError(401, 'your Google sign in expired, please sign in with Google again', 'google_invalid'); }
  if (!p || p.scp !== TICKET_SCOPE || typeof p.gs !== 'string') throw authError(401, 'your Google sign in expired, please sign in with Google again', 'google_invalid');
  return { sub: p.gs, email: p.ge, name: p.gn };
}

const publicConfig = () => ({ enabled: isConfigured(), oauthClient: isConfigured() ? clientId() : null });

module.exports = { isConfigured, verifyCredential, signTicket, readTicket, publicConfig, setJwksFetcher };
