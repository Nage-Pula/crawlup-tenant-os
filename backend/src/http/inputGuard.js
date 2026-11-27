'use strict';

const { isUuid } = require('../utils/ids');

// Ids that arrive from outside must be UUIDs, otherwise the answer is 400 "<field> is invalid".
//   Query string: every field whose name ends in _id or Id (property_id, tenant_id, tenancy_id ...). property_id may also be the word
//                 "all" (every property). A repeated parameter, an empty one or an object is invalid too.
//   JSON body:    camelCase fields ending in Id (ownerAccountPublicId on the login routes). The snake_case ids of the other bodies
//                 (tenant_id, room_id, bed_id, meter_group_id ...) are checked by each field map, right after its "field not allowed"
//                 rule, so that a forbidden id still gets the clearer answer "field not allowed: owner_account_id".
// Whether a valid id belongs to the caller is for the service to decide, and it answers 404 for everyone else's ids.

const QUERY_ID = /(_id|Id)$/;
const BODY_ID = /[a-z]Id$/;
const MAX_DEPTH = 4;

function scanBody(value, depth) {
  if (value === null || typeof value !== 'object' || depth > MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < Math.min(value.length, 200); i += 1) {
      const bad = scanBody(value[i], depth + 1);
      if (bad) return bad;
    }
    return null;
  }
  for (const [key, v] of Object.entries(value)) {
    if (BODY_ID.test(key)) {
      if (v !== undefined && v !== null && !isUuid(v)) return key.slice(0, 60);
    } else {
      const bad = scanBody(v, depth + 1);
      if (bad) return bad;
    }
  }
  return null;
}

function scanQuery(query) {
  for (const [key, v] of Object.entries(query || {})) {
    if (!QUERY_ID.test(key)) continue;
    if (isUuid(v) || (key === 'property_id' && v === 'all')) continue;
    return key.slice(0, 60);
  }
  return null;
}

function inputIdGuard(req, res, next) {
  const bad = scanQuery(req.query) || scanBody(req.body, 0);
  if (bad) return res.status(400).json({ error: `${bad} is invalid` });
  return next();
}

module.exports = { inputIdGuard };
