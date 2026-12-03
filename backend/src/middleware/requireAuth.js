'use strict';

const pool = require('../db/pool');
const { verifyToken } = require('../modules/auth/token.service');
const authCache = require('./authCache');

const { isUuid } = require('../utils/ids');

// Brick PA1: a read only support session (token with an imp claim). It sees what the owner sees, through GET routes only, and never
// anything that is a secret: pay link tokens, UPI links, screenshots, document text, scans and import files. UPI ids in any answer
// are replaced. Every call, allowed or refused, lands in platform_audit with the route (no ids, no query) and the status.
const SUPPORT_BLOCKED = /\/(screenshot|document-text|pay-links|upi-link|ocr)(\/|$)|\/imports\/[0-9a-f-]{36}/i;
const SUPPORT_HIDDEN_KEYS = new Set(['upi_vpa', 'default_upi_vpa', 'upi_payee_name', 'payee_name']);

function redact(value, depth = 0) {
  if (value === null || typeof value !== 'object' || depth > 12) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SUPPORT_HIDDEN_KEYS.has(k) && v ? '[hidden in the support view]' : redact(v, depth + 1);
  return out;
}

function auditSupportCall(req, res, support) {
  res.on('finish', () => {
    const route = req.route ? `${req.baseUrl || ''}${req.route.path}` : 'unmatched';
    require('../modules/platform/audit').recordSoft(null, {
      adminId: support.admin_id, action: res.statusCode === 403 ? 'impersonation.denied' : 'impersonation.request', targetAccountId: support.account_id,
      meta: { session_id: req.context && req.context.supportSessionId, method: req.method, route: route.slice(0, 160), status: res.statusCode },
    });
  });
}

async function loadActiveState(userPublicId, accountPublicId) {
  const cached = authCache.get(userPublicId, accountPublicId);
  if (cached) return cached;

  const [[row]] = await pool.query(
    `SELECT u.id AS uid, a.id AS aid, u.role AS role, u.status AS ustatus, a.status AS astatus,
            UNIX_TIMESTAMP(u.password_changed_at) AS pca
       FROM \`user\` u
       JOIN \`owner_account\` a ON a.id = u.owner_account_id
      WHERE u.public_id = ? AND a.public_id = ?
      LIMIT 1`,
    [userPublicId, accountPublicId]
  );
  if (!row || row.ustatus !== 'active' || row.astatus !== 'active') return null;

  const state = { userId: row.uid, accountId: row.aid, role: row.role, passwordChangedAt: row.pca === null ? null : Number(row.pca) };
  authCache.set(userPublicId, accountPublicId, state);
  return state;
}

// A valid token is not enough: the user and the owner account must still be active.
// The token carries only public ids. The internal ids and the role come from the database, so a role change applies within the
// cache window. A token from before Brick S1 still carried numeric uid and aid claims: those sessions are refused (a clean 401),
// and the person signs in again.
async function requireAuth(req, res, next) {
  const header = req.headers['authorization'];
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const token = header.slice(7);
  let payload;
  try {
    payload = verifyToken(token);
  } catch (_err) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  // A scoped token (a second step challenge, a setup link, a Google ticket) is never a session, even though it shares the secret.
  if ('scp' in payload || !isUuid(payload.sub) || !isUuid(payload.apub) || 'uid' in payload || 'aid' in payload) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  try {
    let support = null;
    if (payload.imp !== undefined) {
      support = await require('../modules/platform/session').loadSession(payload.imp, payload.apub.toLowerCase(), payload.sub.toLowerCase());
      if (!support) return res.status(401).json({ error: 'unauthorized' });
    }
    const state = await loadActiveState(payload.sub.toLowerCase(), payload.apub.toLowerCase());
    if (!state) return res.status(401).json({ error: 'unauthorized' });
    if (support) {
      req.context = {
        ownerAccountId: state.accountId, ownerAccountPublicId: payload.apub.toLowerCase(), userId: state.userId, userPublicId: payload.sub.toLowerCase(), role: state.role,
        impersonated: true, supportSessionId: String(payload.imp).toLowerCase(), supportExpiresAt: new Date(support.expires_at).toISOString(),
      };
      auditSupportCall(req, res, support);
      const path = req.originalUrl.split('?')[0];
      if (!['GET', 'HEAD'].includes(req.method)) return res.status(403).json({ error: 'forbidden: this is a read only support view' });
      if (SUPPORT_BLOCKED.test(path)) return res.status(403).json({ error: 'forbidden: not available in the support view' });
      const send = res.json.bind(res);
      res.json = (body) => send(redact(body));
      return next();
    }

    // A password change ends every session that was signed in before it. iat is in whole seconds, as is password_changed_at.
    if (state.passwordChangedAt !== null && !(payload.iat >= state.passwordChangedAt)) {
      return res.status(401).json({ error: 'unauthorized' });
    }

    req.context = {
      ownerAccountId:       state.accountId,
      ownerAccountPublicId: payload.apub.toLowerCase(),
      userId:               state.userId,
      userPublicId:         payload.sub.toLowerCase(),
      role:                 state.role,
    };
    req.sessionToken = { payload, state };
    slideSession(res, payload, state);
    return next();
  } catch (err) {
    return next(err);
  }
}

// Keeps a person who is using the app signed in: once a token is a sixth of the idle time old, the answer carries a fresh one in
// X-Refreshed-Token (same sign in start, so the hard end SESSION_MAX_HOURS still applies). A person who stops for the idle time is
// signed out when the last token expires. Support (read only) sessions are never refreshed.
function slideSession(res, payload, state) {
  const { SESSION_IDLE_MINUTES } = require('../config/env');
  const now = Math.floor(Date.now() / 1000);
  if (now - payload.iat < (SESSION_IDLE_MINUTES * 60) / 6) return;
  const fresh = freshToken(payload, state);
  if (fresh) res.set('X-Refreshed-Token', fresh);
}

// A new token with the same sign in start, or null when the hard end (SESSION_MAX_HOURS) has passed. Used by the sliding header and by
// POST /auth/refresh, so both follow one rule.
function freshToken(payload, state) {
  const { SESSION_MAX_HOURS } = require('../config/env');
  const now = Math.floor(Date.now() / 1000);
  const start = Number.isInteger(payload.ls) ? payload.ls : payload.iat;
  if (now - start >= SESSION_MAX_HOURS * 3600) return null;
  return require('../modules/auth/token.service').signToken(
    { public_id: payload.sub.toLowerCase(), role: state.role },
    { public_id: payload.apub.toLowerCase() },
    start
  );
}

module.exports = {
  requireAuth,
  freshToken,
  clearAuthCache: authCache.clear,
  invalidateAuthUser: authCache.invalidateUser,
};
