'use strict';

const pool = require('../../db/pool');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { parseUpiVpa } = require('../../utils/upiVpa');

function accountError(status, message) {
  const err = new Error(message);
  err.status = status;
  err.publicMessage = message;
  return err;
}

// Strict field map: only these two fields can change, everything else (name, plan, status, ids) is a 400.
// A trimmed empty string or null clears the value.
const OWNER_FIELDS = {
  allow_tenant_edit: (val, name) => {
    if (typeof val !== 'boolean') throw accountError(400, `${name} must be true or false`);
    return val ? 1 : 0;
  },
  default_upi_vpa: (val, name) => parseUpiVpa(val, name, (message) => accountError(400, message)),
  payee_name: (val, name) => {
    if (val === null) return null;
    if (typeof val !== 'string') throw accountError(400, `${name} must be a string`);
    const out = val.trim();
    if (out.length === 0) return null;
    if (out.length > 100) throw accountError(400, `${name} must be at most 100 characters`);
    return out;
  },
};

async function loadAccount(ownerAccountId) {
  const [[row]] = await pool.query(
    'SELECT `public_id`, `name`, `plan`, `status`, `default_upi_vpa`, `payee_name`, `allow_tenant_edit` FROM `owner_account` WHERE `id` = ? LIMIT 1',
    [ownerAccountId]
  );
  return row || null;
}

// The UPI details are the owner's business: staff and tenants never see them.
function serialize(row, role) {
  const out = { public_id: row.public_id, name: row.name, plan: row.plan, status: row.status };
  if (role === 'owner') {
    out.default_upi_vpa = row.default_upi_vpa || null;
    out.payee_name = row.payee_name || null;
    out.allow_tenant_edit = Boolean(row.allow_tenant_edit);
  }
  return out;
}

async function getAccount(ownerAccountId, role) {
  const row = await loadAccount(ownerAccountId);
  return { account: row ? serialize(row, role) : null };
}

async function updateAccount(ownerAccountId, body, ctx) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw accountError(400, 'request body must be a JSON object');
  const data = {};
  for (const key of Object.keys(body)) {
    if (!Object.prototype.hasOwnProperty.call(OWNER_FIELDS, key)) throw accountError(400, `field not allowed: ${key.slice(0, 60)}`);
  }
  for (const key of Object.keys(body)) {
    if (body[key] !== undefined) data[key] = OWNER_FIELDS[key](body[key], key);
  }

  const existing = await loadAccount(ownerAccountId);
  if (!existing) throw accountError(404, 'not found');
  const keys = Object.keys(data);
  if (keys.length > 0) {
    const sets = keys.map((k) => `\`${k}\` = ?`).join(', ');
    await pool.query(`UPDATE \`owner_account\` SET ${sets} WHERE \`id\` = ?`, [...keys.map((k) => data[k]), ownerAccountId]);
  }
  const updated = await loadAccount(ownerAccountId);
  const changes = audit.diffFields(existing, updated, keys);
  if (audit.hasChanges(changes)) {
    await audit.record(ctx, {
      action: ACTIONS.ACCOUNT_UPDATE, entityType: 'owner_account', entityPublicId: updated.public_id,
      summary: `Updated account settings: ${Object.keys(changes).join(', ')}`, changes,
    });
  }
  return { account: serialize(updated, 'owner') };
}

module.exports = { getAccount, updateAccount };
