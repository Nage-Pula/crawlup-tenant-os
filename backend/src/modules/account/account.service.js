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

// Strict field map: only these fields can change, everything else (name, plan, status, ids) is a 400.
// A trimmed empty string or null clears the value.
const OWNER_FIELDS = {
  allow_tenant_edit: (val, name) => {
    if (typeof val !== 'boolean') throw accountError(400, `${name} must be true or false`);
    return val ? 1 : 0;
  },
  reminder_enabled: (val, name) => {
    if (typeof val !== 'boolean') throw accountError(400, `${name} must be true or false`);
    return val ? 1 : 0;
  },
  // Up to three whole days before the due date (1 to 30), each smaller than the one before: [3, 1] is "3 days before, then 1 day before". [] is none.
  reminder_pre_days: (val, name) => {
    if (!Array.isArray(val) || val.length > 3) throw accountError(400, `${name} must be a list of at most 3 whole numbers of days`);
    for (let i = 0; i < val.length; i += 1) {
      if (!Number.isInteger(val[i]) || val[i] < 1 || val[i] > 30) throw accountError(400, `${name} days must be whole numbers from 1 to 30`);
      if (i > 0 && val[i] >= val[i - 1]) throw accountError(400, `${name} must go from the most days before the due date to the fewest`);
    }
    return val.join(',');
  },
  reminder_due_count: (val, name) => {
    if (!Number.isInteger(val) || val < 0 || val > 6) throw accountError(400, `${name} must be a whole number from 0 to 6`);
    return val;
  },
  reminder_after_daily: (val, name) => {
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
    'SELECT `public_id`, `name`, `plan`, `status`, `default_upi_vpa`, `payee_name`, `allow_tenant_edit`, `reminder_enabled`, `reminder_pre_days`, `reminder_due_count`, `reminder_after_daily` FROM `owner_account` WHERE `id` = ? LIMIT 1',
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
    out.reminders = {
      enabled: Boolean(row.reminder_enabled),
      pre_days: String(row.reminder_pre_days || '').split(',').filter(Boolean).map(Number),
      due_count: Number(row.reminder_due_count),
      after_daily: Boolean(row.reminder_after_daily),
    };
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
