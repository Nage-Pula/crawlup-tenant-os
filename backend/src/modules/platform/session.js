'use strict';

// Platform tokens and read only support sessions. A platform token carries padm and scope "platform" and no apub, so the normal app
// (requireAuth) refuses it. A support token is a normal owner shaped token plus an imp claim naming a platform_impersonation row,
// which requireAuth checks on every call (open, not ended, not expired, admin still active) and limits to GET.

const jwt = require('jsonwebtoken');
const pool = require('../../db/pool');
const { isUuid } = require('../../utils/ids');

const secret = () => process.env.JWT_SECRET;
const env = (name, fallback) => process.env[name] === undefined || process.env[name] === '' ? fallback : process.env[name];
const intEnv = (name, fallback, min, max) => {
  const n = parseInt(env(name, ''), 10);
  return Number.isInteger(n) ? Math.min(Math.max(n, min), max) : fallback;
};

const enabled = () => process.env.PLATFORM_ADMIN_ENABLED === 'true';
const actAsEnabled = () => process.env.PLATFORM_ACT_AS_ENABLED === 'true';
const impersonationMinutes = () => intEnv('PLATFORM_IMPERSONATION_MINUTES', 30, 5, 120);
const tokenMinutes = () => intEnv('PLATFORM_TOKEN_MINUTES', 60, 5, 480);

function signAdminToken(admin) {
  return jwt.sign({ sub: admin.public_id, padm: true, scope: 'platform' }, secret(), { expiresIn: `${tokenMinutes()}m` });
}

function signSupportToken({ userPublicId, accountPublicId, sessionPublicId, expiresAtSeconds }) {
  return jwt.sign({ sub: userPublicId, apub: accountPublicId, role: 'owner', imp: sessionPublicId, exp: expiresAtSeconds }, secret());
}

function verify(token) {
  return jwt.verify(token, secret());
}

// The open session of a support token, or null. Also closes it when it has run out.
async function loadSession(sessionPublicId, accountPublicId, userPublicId) {
  if (!isUuid(sessionPublicId)) return null;
  const [[row]] = await pool.query(
    `SELECT s.id, s.admin_id, s.account_id, s.user_id, s.mode, s.expires_at, s.ended_at, ad.status AS admin_status,
            a.public_id AS apub, u.public_id AS upub
       FROM \`platform_impersonation\` s
       JOIN \`platform_admin\` ad ON ad.id = s.admin_id
       JOIN \`owner_account\` a ON a.id = s.account_id
       JOIN \`user\` u ON u.id = s.user_id
      WHERE s.public_id = ? LIMIT 1`, [sessionPublicId.toLowerCase()]);
  if (!row || row.ended_at || row.admin_status !== 'active') return null;
  if (row.apub !== accountPublicId || row.upub !== userPublicId) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

module.exports = { enabled, actAsEnabled, impersonationMinutes, tokenMinutes, signAdminToken, signSupportToken, verify, loadSession };
