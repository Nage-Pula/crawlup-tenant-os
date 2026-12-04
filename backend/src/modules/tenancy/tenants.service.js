'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { UUID } = require('../../middleware/requestId');
const { newPublicId } = require('../../utils/ids');
const { parseBody, queryText, queryEnum, queryUuid, queryLimit, single } = require('./validate');
const { n, notFound, pathId, iso, today, TENANCY_SELECT, serializeTenancy, dueTotals, emptyDue } = require('./common');
const ledger = require('./ledger');

const TENANT_COLUMNS = ['name', 'phone', 'email', 'id_proof_type', 'id_last4', 'business_name', 'gstin', 'notes', 'external_ref', 'gender', 'date_of_birth', 'emergency_contact_name', 'emergency_contact_phone', 'occupation', 'company_or_college', 'work_shift', 'vehicle_number', 'home_address', 'is_primary_contact', 'id_proof_status'];
// Personal and tax values are never written to the audit trail: the change is logged, the value is not.
const HIDDEN_IN_AUDIT = new Set(['phone', 'email', 'id_last4', 'gstin', 'notes', 'date_of_birth', 'emergency_contact_name', 'emergency_contact_phone', 'home_address']);

function duplicateTenantError(err) {
  return propError(409, /external_ref/.test(err.message || '') ? 'a tenant with this external_ref already exists' : 'a tenant with this phone number already exists');
}

function serializeTenant(row) {
  return {
    public_id:     row.public_id,
    name:          row.name,
    phone:         row.phone,
    email:         row.email || null,
    id_proof_type: row.id_proof_type || null,
    id_last4:      row.id_last4 || null,
    business_name: row.business_name || null,
    gstin:         row.gstin || null,
    notes:         row.notes || null,
    external_ref:  row.external_ref || null,
    gender:        row.gender || null,
    date_of_birth: row.date_of_birth ? (row.date_of_birth instanceof Date ? row.date_of_birth.toISOString().slice(0, 10) : String(row.date_of_birth).slice(0, 10)) : null,
    emergency_contact_name:  row.emergency_contact_name || null,
    emergency_contact_phone: row.emergency_contact_phone || null,
    occupation:    row.occupation || null,
    company_or_college: row.company_or_college || null,
    work_shift:    row.work_shift || null,
    vehicle_number: row.vehicle_number || null,
    home_address:  row.home_address || null,
    is_primary_contact: Number(row.is_primary_contact) === 1,
    id_proof_status: row.id_proof_status || 'pending',
    onboarded_via_form: Boolean(row.onboarded_at),
    onboarded_at:  row.onboarded_at ? iso(row.onboarded_at) : null,
    status:        row.status,
    created_at:    iso(row.created_at),
    updated_at:    iso(row.updated_at),
  };
}

async function findTenant(ownerAccountId, publicId, db = pool) {
  const [[row]] = await db.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  return row || null;
}

function tenantChanges(before, after, fields) {
  const out = {};
  for (const f of fields) {
    const a = before[f] === undefined ? null : before[f];
    const b = after[f] === undefined ? null : after[f];
    if (a === b) continue;
    out[f] = HIDDEN_IN_AUDIT.has(f) ? { from: '[redacted]', to: '[redacted]' } : { from: a, to: b };
  }
  return out;
}

// A name made only of digits and phone punctuation is almost always a phone number or a rent amount typed in the wrong box.
// New names and changed names are refused; an existing bad name can still be saved unchanged, edited, or deleted.
const DIGITS_ONLY = /^[\d\s+().-]+$/;
function assertNameLooksLikeAName(name) {
  if (typeof name === 'string' && DIGITS_ONLY.test(name)) throw propError(400, 'name looks like a number, not a name. Did you type a phone number or an amount in the Name box?');
}

async function createTenant(ownerAccountId, body, ctx) {
  const data = parseBody('tenant', 'create', body);
  assertNameLooksLikeAName(data.name);
  try {
    return await withTransaction(async (conn) => {
      const columns = Object.keys(data);
      const [res] = await conn.query(
        `INSERT INTO \`tenant\` (\`public_id\`, \`owner_account_id\`, ${columns.map((c) => `\`${c}\``).join(', ')}) VALUES (?, ?, ${columns.map(() => '?').join(', ')})`,
        [newPublicId(), ownerAccountId, ...columns.map((c) => data[c])]
      );
      const [[row]] = await conn.query('SELECT * FROM `tenant` WHERE `id` = ?', [res.insertId]);
      await audit.record(ctx, {
        action: ACTIONS.TENANT_CREATE, entityType: 'tenant', entityPublicId: row.public_id,
        summary: `Added tenant ${audit.quote(row.name)}`,
        changes: { name: { from: null, to: row.name }, status: { from: null, to: 'active' } },
      }, conn);
      return serializeTenant(row);
    });
  } catch (err) {
    if (isDuplicate(err)) throw duplicateTenantError(err);
    throw err;
  }
}

// The open tenancies of a set of tenants (by internal id), with what they still owe.
async function openTenancyMap(ownerAccountId, tenantIds, todayDate) {
  const map = new Map();
  if (tenantIds.length === 0) return map;
  const [rows] = await pool.query(
    `${TENANCY_SELECT} WHERE t.owner_account_id = ? AND t.status = 'active' AND t.tenant_id IN (${tenantIds.map(() => '?').join(',')}) ORDER BY t.id DESC`,
    [ownerAccountId, ...tenantIds]
  );
  const dues = await dueTotals(ownerAccountId, rows.map((r) => r.id), todayDate);
  for (const r of rows) {
    const list = map.get(r.tenant_id) || [];
    list.push({ ...serializeTenancy(r), ...(dues.get(r.id) || emptyDue()) });
    map.set(r.tenant_id, list);
  }
  return map;
}

async function listTenants(ownerAccountId, query) {
  const q = queryText(query.q, 'q', 100);
  const status = queryEnum(query.status, 'status', ['active', 'archived']);
  const propertyId = queryUuid(query.property_id, 'property_id');
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');

  const where = ['te.`owner_account_id` = ?'];
  const params = [ownerAccountId];
  if (status) { where.push('te.`status` = ?'); params.push(status); }
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(te.`name` LIKE ? OR te.`business_name` LIKE ? OR te.`phone` LIKE ?)');
    params.push(like, like, like);
  }
  if (propertyId) {
    const [[prop]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyId, ownerAccountId]);
    if (!prop) throw notFound('property');
    where.push('EXISTS (SELECT 1 FROM `tenancy` ty WHERE ty.`tenant_id` = te.`id` AND ty.`owner_account_id` = te.`owner_account_id` AND ty.`property_id` = ?)');
    params.push(prop.id);
  }
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[cursor]] = await pool.query('SELECT `id` FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), ownerAccountId]);
    if (!cursor) throw propError(400, 'before is not a valid cursor');
    where.push('te.`id` < ?');
    params.push(cursor.id);
  }

  const [rows] = await pool.query(`SELECT te.* FROM \`tenant\` te WHERE ${where.join(' AND ')} ORDER BY te.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  const open = await openTenancyMap(ownerAccountId, page.map((r) => r.id), today());
  return {
    tenants: page.map((r) => {
      const tenancies = open.get(r.id) || [];
      return {
        ...serializeTenant(r),
        app_access: r.app_access || 'not_enabled',
        login_link_sent_at: r.login_link_sent_at ? new Date(r.login_link_sent_at).toISOString() : null,
        current_tenancy: tenancies[0] || null,
        overdue_paise:   tenancies.reduce((s, x) => s + x.overdue_paise, 0),
        pending_paise:   tenancies.reduce((s, x) => s + x.pending_paise, 0),
      };
    }),
    next_cursor: rows.length > limit ? page[page.length - 1].public_id : null,
  };
}

async function getTenant(ownerAccountId, tenantPublicId) {
  const row = await findTenant(ownerAccountId, pathId(tenantPublicId, 'tenant'));
  if (!row) throw notFound('tenant');
  const todayDate = today();
  const [all] = await pool.query(`${TENANCY_SELECT} WHERE t.owner_account_id = ? AND t.tenant_id = ? ORDER BY t.id DESC`, [ownerAccountId, row.id]);
  const dues = await dueTotals(ownerAccountId, all.map((r) => r.id), todayDate);
  const tenancies = all.map((r) => ({ ...serializeTenancy(r), ...(dues.get(r.id) || emptyDue()) }));
  let credit = 0;
  for (const r of all) credit += (await ledger.creditPool(pool, ownerAccountId, r.id)).total;
  const open = tenancies.filter((t) => t.status === 'active');
  return {
    tenant: serializeTenant(row),
    current_tenancy: open[0] || null,
    tenancies,
    overdue_paise: tenancies.reduce((s, t) => s + t.overdue_paise, 0),
    pending_paise: tenancies.reduce((s, t) => s + t.pending_paise, 0),
    credit_paise: credit,
  };
}

async function updateTenant(ownerAccountId, tenantPublicId, body, ctx) {
  const publicId = pathId(tenantPublicId, 'tenant');
  const data = parseBody('tenant', 'update', body);
  try {
    return await withTransaction(async (conn) => {
      const [[before]] = await conn.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [publicId, ownerAccountId]);
      if (!before) throw notFound('tenant');
      if (data.name !== undefined && data.name !== before.name) assertNameLooksLikeAName(data.name);
      const columns = Object.keys(data);
      if (columns.length > 0) {
        await conn.query(
          `UPDATE \`tenant\` SET ${columns.map((c) => `\`${c}\` = ?`).join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`,
          [...columns.map((c) => data[c]), before.id, ownerAccountId]
        );
      }
      const [[after]] = await conn.query('SELECT * FROM `tenant` WHERE `id` = ?', [before.id]);
      const changes = tenantChanges(before, after, TENANT_COLUMNS.filter((c) => columns.includes(c)));
      if (audit.hasChanges(changes)) {
        await audit.record(ctx, {
          action: ACTIONS.TENANT_UPDATE, entityType: 'tenant', entityPublicId: publicId,
          summary: `Updated tenant ${audit.quote(after.name)}: ${Object.keys(changes).join(', ')}`, changes,
        }, conn);
      }
      return serializeTenant(after);
    });
  } catch (err) {
    if (isDuplicate(err)) throw duplicateTenantError(err);
    throw err;
  }
}

// Owner only. A tenant who still lives somewhere can not be archived.
async function setArchived(ownerAccountId, tenantPublicId, archived, ctx) {
  const publicId = pathId(tenantPublicId, 'tenant');
  return withTransaction(async (conn) => {
    const [[row]] = await conn.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [publicId, ownerAccountId]);
    if (!row) throw notFound('tenant');
    const target = archived ? 'archived' : 'active';
    if (row.status === target) return serializeTenant(row);
    if (archived) {
      const [[open]] = await conn.query('SELECT COUNT(*) AS cnt FROM `tenancy` WHERE `tenant_id` = ? AND `owner_account_id` = ? AND `status` = \'active\'', [row.id, ownerAccountId]);
      if (n(open.cnt) > 0) throw propError(409, 'this tenant has an active tenancy, end it before archiving the tenant');
    }
    await conn.query('UPDATE `tenant` SET `status` = ? WHERE `id` = ? AND `owner_account_id` = ?', [target, row.id, ownerAccountId]);
    await audit.record(ctx, {
      action: archived ? ACTIONS.TENANT_ARCHIVE : ACTIONS.TENANT_UPDATE, entityType: 'tenant', entityPublicId: publicId,
      summary: `${archived ? 'Archived' : 'Restored'} tenant ${audit.quote(row.name)}`,
      changes: { status: { from: row.status, to: target } },
    }, conn);
    const [[after]] = await conn.query('SELECT * FROM `tenant` WHERE `id` = ?', [row.id]);
    return serializeTenant(after);
  });
}

module.exports = { createTenant, listTenants, getTenant, updateTenant, setArchived, findTenant, serializeTenant };
