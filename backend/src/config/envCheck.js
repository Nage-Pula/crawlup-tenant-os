'use strict';

const fs = require('fs');
const path = require('path');

// Everything production must have, checked in one place and returned as a list of problems. A problem names the variable and the
// rule, NEVER the value, so the list is safe to print in a journal or a terminal.

const PLACEHOLDER_SECRETS = new Set([
  'change_me_to_a_long_random_string',
  'change_me',
  'changeme',
  'secret',
  'jwt_secret',
  'your_jwt_secret',
  'your_secret_here',
]);

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

function jwtSecretProblem(value) {
  const v = String(value || '');
  if (v.length < 32) return 'must be at least 32 random characters';
  const lowered = v.trim().toLowerCase();
  if (PLACEHOLDER_SECRETS.has(lowered) || lowered.startsWith('change_me')) return 'is still a placeholder value';
  return null;
}

function parseUrl(raw) {
  try {
    return new URL(String(raw));
  } catch {
    return null;
  }
}

function checkProductionEnv(env, { fileExists = (p) => fs.existsSync(p) } = {}) {
  const problems = [];
  const add = (name, why) => problems.push(`${name}: ${why}`);
  const has = (name) => String(env[name] || '').trim() !== '';

  // Secrets and the database
  for (const name of ['DB_HOST', 'DB_USER', 'DB_NAME', 'DB_PASSWORD']) if (!has(name)) add(name, 'is required');
  // The key that encrypts the runtime settings vault: 64 hex characters, or 32 bytes in base64. Losing it makes the stored settings unreadable.
  if (!has('APP_ENCRYPTION_KEY')) add('APP_ENCRYPTION_KEY', 'is required (32 bytes: 64 hex characters, made with openssl rand -hex 32)');
  else if (!/^[0-9a-fA-F]{64}$/.test(String(env.APP_ENCRYPTION_KEY).trim()) && Buffer.from(String(env.APP_ENCRYPTION_KEY).trim(), 'base64').length !== 32) add('APP_ENCRYPTION_KEY', 'must be 32 bytes (64 hex characters or base64)');
  if (!has('JWT_SECRET')) add('JWT_SECRET', 'is required');
  else {
    const why = jwtSecretProblem(env.JWT_SECRET);
    if (why) add('JWT_SECRET', why);
  }

  // The database connection must be encrypted unless the database is on this same machine.
  const dbHost = String(env.DB_HOST || '').trim().toLowerCase();
  const ssl = String(env.DB_SSL || '').trim().toLowerCase() === 'true';
  if (dbHost && !LOOPBACK_HOSTS.has(dbHost) && !ssl) add('DB_SSL', 'must be true when DB_HOST is not this machine (the connection would be unencrypted)');
  if (ssl) {
    if (dbHost && !LOOPBACK_HOSTS.has(dbHost) && /^[0-9.]+$|^\[?[0-9a-f:]+\]?$/.test(dbHost) && /[.:]/.test(dbHost)) add('DB_HOST', 'must be a host name (the RDS endpoint), not an IP address, so the database certificate can be checked against it');
    // DB_SSL_REJECT_UNAUTHORIZED=false is the documented quick start (encrypted, not verified): src/db/ssl.js honours it, so the CA is not demanded.
    const quickStart = String(env.DB_SSL_REJECT_UNAUTHORIZED || '').trim().toLowerCase() === 'false';
    if (has('DB_SSL_CA') && !fileExists(env.DB_SSL_CA)) add('DB_SSL_CA', 'points to a file that does not exist');
    else if (!has('DB_SSL_CA') && !quickStart) add('DB_SSL_CA', 'is required when DB_SSL=true (path to the database CA bundle, so the server certificate is verified; or set DB_SSL_REJECT_UNAUTHORIZED=false as a quick start)');
  }

  // Web origins: the API accepts the browser app and nothing else.
  const base = has('APP_BASE_URL') ? parseUrl(env.APP_BASE_URL) : null;
  // APP_BASE_URL now lives in Platform > Settings (the database). A value still in .env is checked; none is fine.
  if (!has('APP_BASE_URL')) { /* set in the vault */ }
  else if (!base || base.protocol !== 'https:') add('APP_BASE_URL', 'must be a full https URL');
  else if (base.search || base.hash) add('APP_BASE_URL', 'must not contain a query or a fragment');

  // One or more exact https origins (the owner app, and the company site whose lead form calls the API). The app origin must be one of them.
  const origins = String(env.CORS_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
  if (origins.length === 0) add('CORS_ORIGINS', 'is required (the app origin, plus the company site origin if its forms call this API)');
  else if (origins.some((o) => o.includes('*'))) add('CORS_ORIGINS', 'must not contain a wildcard');
  else if (origins.some((o) => !/^https:\/\/[^/]+$/.test(o))) add('CORS_ORIGINS', 'must be https origins only: scheme and host, no path');
  else if (base && base.protocol === 'https:' && !origins.includes(base.origin)) add('CORS_ORIGINS', 'must include the origin of APP_BASE_URL (scheme and host only, no path)');

  // One proxy (Nginx, or Passenger on cPanel) in front by default.
  if (has('TRUST_PROXY_HOPS') && !/^\d+$/.test(String(env.TRUST_PROXY_HOPS).trim())) add('TRUST_PROXY_HOPS', 'must be a whole number (1 with Nginx in front)');

  // Where payment screenshots go.
  const driver = has('STORAGE_DRIVER') ? String(env.STORAGE_DRIVER).trim() : 'local';
  if (driver !== 'local' && driver !== 's3') add('STORAGE_DRIVER', 'must be local or s3');
  else if (driver === 's3') {
    if (!has('S3_BUCKET')) add('S3_BUCKET', 'is required when STORAGE_DRIVER=s3');
    else if (!BUCKET.test(String(env.S3_BUCKET).trim())) add('S3_BUCKET', 'is not a valid bucket name');
    if (!has('AWS_REGION')) add('AWS_REGION', 'is required when STORAGE_DRIVER=s3 (for example ap-south-1)');
    else if (!REGION.test(String(env.AWS_REGION).trim())) add('AWS_REGION', 'is not a valid region name');
  } else if (!has('STORAGE_DIR')) add('STORAGE_DIR', 'is required when STORAGE_DRIVER is local');
  else if (!path.isAbsolute(String(env.STORAGE_DIR))) add('STORAGE_DIR', 'must be an absolute path');

  // The one time code must come from an SMS provider, never from the API response.
  if (String(env.ALLOW_DEV_OTP || '').trim().toLowerCase() === 'true') add('ALLOW_DEV_OTP', 'must not be true in production (it would hand out login codes)');

  return problems;
}

function formatProblems(problems) {
  return `Refusing to start in production. Fix these environment variables (values are never printed):\n${problems.map((p) => `  - ${p}`).join('\n')}`;
}

module.exports = { checkProductionEnv, formatProblems, jwtSecretProblem };
