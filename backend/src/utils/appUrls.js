'use strict';

// One place that decides which address tenants are sent to. Rules:
//   - The marketing site (crawlup.in, www.crawlup.in) is NEVER used: /pay, /join and /login-tenant do not exist there.
//   - TENANT_APP_URL may be a bare origin, ".../my" or ".../login-tenant"; only its origin matters, so a login link never becomes
//     ".../login-tenant/login-tenant" and a deep link never ".../login-tenant/my/room".
//   - APP_BASE_URL (pay links, /join) is the fallback, then the live default.

const DEFAULT_ORIGIN = 'https://tenant.crawlup.in';
const MARKETING_HOSTS = new Set(['crawlup.in', 'www.crawlup.in']);

function isMarketingUrl(value) {
  try { return MARKETING_HOSTS.has(new URL(String(value)).hostname.toLowerCase()); } catch (_e) { return false; }
}

function originOf(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (MARKETING_HOSTS.has(u.hostname.toLowerCase())) return null;
    return u.origin;
  } catch (_e) { return null; }
}

// Reads the config on every call so a value saved in Platform > Settings (or changed in a test) applies at once.
function tenantOrigin() {
  const config = require('../config/env');
  return originOf(config.TENANT_APP_URL) || originOf(config.APP_BASE_URL) || DEFAULT_ORIGIN;
}

// The app address used for /join and /pay: APP_BASE_URL first (it may carry a base path, so only the origin is used), then the tenant app URL.
function webOrigin() {
  const config = require('../config/env');
  return originOf(config.APP_BASE_URL) || originOf(config.TENANT_APP_URL) || DEFAULT_ORIGIN;
}

const last10 = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);

// https://tenant.crawlup.in/login-tenant?phone=9876503436 (no phone: the bare login address).
function buildTenantLoginUrl(phone) {
  const d = last10(phone);
  return `${tenantOrigin()}/login-tenant${d.length === 10 ? `?phone=${d}` : ''}`;
}

// https://tenant.crawlup.in/my/room . path has no leading slash requirement.
function buildTenantAppDeepLink(path = '') {
  const p = String(path).replace(/^\/+/, '').replace(/^(my|login-tenant)(\/|$)/, '');
  return `${tenantOrigin()}/my${p ? `/${p}` : ''}`;
}

module.exports = { tenantOrigin, webOrigin, buildTenantLoginUrl, buildTenantAppDeepLink, isMarketingUrl, DEFAULT_ORIGIN };
