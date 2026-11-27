'use strict';

// Plan limits (Brick POL1). The unit limit of an account: its own limits_json.max_units when the platform admin set one, otherwise the
// default of the plan: Free 10, Pro 100, Trial and Enterprise unlimited. A unit is a bed of a room with beds, or a whole unit
// (flat, shop, office, house), counted whether occupied or not. Only new creates that cross the limit are refused: reading, payments,
// receipts and everything for an existing tenant stay open, even for an account that is over its limit.

const { propError } = require('../properties/errors');

const DEFAULT_LIMITS = Object.freeze({ free: 10, pro: 100 });
const BED_BASES = "('per_bed', 'per_desk')";

async function usage(db, ownerAccountId) {
  const [[row]] = await db.query(
    `SELECT
       (SELECT COUNT(*) FROM \`bed\` b JOIN \`room\` r ON r.id = b.room_id AND r.owner_account_id = b.owner_account_id
         WHERE b.owner_account_id = ? AND r.status = 'active' AND r.rent_basis IN ${BED_BASES})
       + (SELECT COUNT(*) FROM \`room\` r WHERE r.owner_account_id = ? AND r.status = 'active' AND r.rent_basis NOT IN ${BED_BASES}) AS used`,
    [ownerAccountId, ownerAccountId]
  );
  return Number(row.used);
}

async function limitOf(db, ownerAccountId) {
  const [[a]] = await db.query('SELECT `plan`, `limits_json` FROM `owner_account` WHERE `id` = ? LIMIT 1', [ownerAccountId]);
  if (!a) return { plan: null, limit: null };
  const own = a.limits_json ? (typeof a.limits_json === 'string' ? JSON.parse(a.limits_json) : a.limits_json) : {};
  const override = Number.isInteger(own.max_units) && own.max_units > 0 ? own.max_units : null;
  const limit = override !== null ? override : (DEFAULT_LIMITS[a.plan] === undefined ? null : DEFAULT_LIMITS[a.plan]);
  return { plan: a.plan, limit };
}

async function status(db, ownerAccountId) {
  const { plan, limit } = await limitOf(db, ownerAccountId);
  return { plan, limit, used: await usage(db, ownerAccountId) };
}

// Throws 403 PLAN_LIMIT_REACHED when adding this many units would go over the limit. adding 0 asks "is the account already over?".
async function assertCanAdd(db, ownerAccountId, adding) {
  const { plan, limit } = await limitOf(db, ownerAccountId);
  if (limit === null) return;
  const used = await usage(db, ownerAccountId);
  if (used + adding > limit) {
    throw propError(403, `your ${plan} plan allows ${limit} units and ${used} are in use`, { code: 'PLAN_LIMIT_REACHED', used, limit, plan });
  }
}

module.exports = { usage, limitOf, status, assertCanAdd, DEFAULT_LIMITS };
