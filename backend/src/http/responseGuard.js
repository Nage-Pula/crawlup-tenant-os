'use strict';

const { isUuid } = require('../utils/ids');

// TEST ONLY. Walks every JSON response and fails the request when an id-like key (id, *_id, *Id) holds a number or a string
// that is not a UUID. It exists so that a numeric database id can never slip into a response unnoticed. It is on when
// NODE_ENV is test or RESPONSE_ID_GUARD is true, and it can never be switched on in production.
//
// Allowed: null, a UUID, and the literal "all" in property_id (the dashboard scope). Nothing else is allowed.

const ID_KEY = /^(id|.+_id|.+Id)$/;
const ALLOWED_LITERALS = { property_id: new Set(['all']) };

// Ids that belong to Meta, not to our database. They are strings, so a numeric database id under the same name still fails.
const META_VALUES = { message_id: /^wamid\./, waba_id: /^\d{5,32}$/, phone_number_id: /^\d{5,32}$/, app_id: /^\d{5,32}$/, config_id: /^\d{5,32}$/ };

function enabled(isProduction) {
  if (isProduction) return false;
  return process.env.NODE_ENV === 'test' || process.env.RESPONSE_ID_GUARD === 'true';
}

function findLeak(value, path, depth) {
  if (value === null || typeof value !== 'object' || depth > 12) return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const leak = findLeak(value[i], `${path}[${i}]`, depth + 1);
      if (leak) return leak;
    }
    return null;
  }
  for (const [key, v] of Object.entries(value)) {
    if (ID_KEY.test(key) && v !== null && v !== undefined && typeof v !== 'object') {
      const literal = (ALLOWED_LITERALS[key] && ALLOWED_LITERALS[key].has(v)) || (META_VALUES[key] && typeof v === 'string' && META_VALUES[key].test(v));
      if (!literal && !isUuid(v)) return `${path}.${key}`;
    }
    const leak = findLeak(v, `${path}.${key}`, depth + 1);
    if (leak) return leak;
  }
  return null;
}

function responseIdGuard(isProduction) {
  return function guard(req, res, next) {
    if (!enabled(isProduction)) return next();
    const original = res.json.bind(res);
    res.json = (body) => {
      const leak = findLeak(body, '$', 0);
      if (leak) {
        console.error(`response id guard: ${req.method} ${req.originalUrl.split('?')[0]} leaks a non UUID id at ${leak}`);
        res.status(500);
        return original({ error: `response id guard: ${leak}` });
      }
      return original(body);
    };
    return next();
  };
}

module.exports = { responseIdGuard, findLeak };
