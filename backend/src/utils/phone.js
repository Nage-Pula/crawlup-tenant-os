'use strict';

// Indian mobile numbers only by default: 10 digits starting with 6, 7, 8 or 9, stored as +91XXXXXXXXXX.
// The seeded demo phones are accepted outside production. ALLOW_INTERNATIONAL_PHONES=true accepts any E.164 number.

// +910000000099 is the owner of the development stress data (npm run seed:stress).
const DEMO_PHONES = new Set(['+910000000001', '+910000000002', '+910000000099']);
const INDIAN_MOBILE = /^[6-9]\d{9}$/;

function defaultOptions() {
  const { IS_PRODUCTION, ALLOW_INTERNATIONAL_PHONES } = require('../config/env');
  return { allowDemo: !IS_PRODUCTION, allowInternational: ALLOW_INTERNATIONAL_PHONES };
}

function normalizePhone(raw, options) {
  if (typeof raw !== 'string') return null;
  const opts = options || defaultOptions();
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 30) return null;
  if (!/^\+?[\d\s\-()]+$/.test(trimmed)) return null;

  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');

  let national = null;
  if (!hasPlus && digits.length === 10) national = digits;
  else if (digits.length === 12 && digits.startsWith('91')) national = digits.slice(2);

  if (national !== null) {
    const e164 = '+91' + national;
    if (INDIAN_MOBILE.test(national)) return e164;
    if (opts.allowDemo && DEMO_PHONES.has(e164)) return e164;
  }

  if (opts.allowInternational && hasPlus && /^[1-9]\d{9,14}$/.test(digits)) return '+' + digits;
  return null;
}

function isValidPhone(raw, options) {
  return normalizePhone(raw, options) !== null;
}

module.exports = { normalizePhone, isValidPhone, DEMO_PHONES };
