'use strict';

// Configurable monthly charge heads (the columns of the Master Sheet), per property.
//
// A head is a label and a billing mode. It never holds money itself:
//   fixed_monthly     billed every month. The amount of a unit is a tenancy_extra row (tenancy_extra.charge_head_id), so the ordinary monthly charge
//                     generation, payment allocation, reversal and move out handle it. The head's default amount fills that row for a unit.
//   variable_monthly  the owner types the amount of each unit each month on the sheet (water, a shared bill). Also a tenancy_extra, kept switched
//                     off (active = 0) so nothing is auto billed; the sheet writes the month's charge.
//   meter_ocr         the amount comes from the Utilities module (meter reading, scanned bill). Read only on the sheet; only the code
//                     electricity, water or gas can be a meter head, because that is how a utility charge finds its column.
// The head with code "rent" is the tenancy rent itself: it can be renamed but never switched off or changed.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const ist = require('../../utils/ist');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { UUID } = require('../../middleware/requestId');
const { n, notFound, pathId, rupees, unitLabel, today } = require('../tenancy/common');
const ledger = require('../tenancy/ledger');

const MODES = ['fixed_monthly', 'variable_monthly', 'meter_ocr'];
const METER_CODES = ['electricity', 'water', 'gas'];
const MAX_HEADS = 12;
const MAX_PAISE = 100000000000; // Rs 1,000,000,000: far above any real monthly charge, below BIGINT

const DEFAULT_HEADS = [
  { code: 'rent', label: 'Rent', billing_mode: 'fixed_monthly', sort_order: 1 },
  { code: 'electricity', label: 'Electricity', billing_mode: 'meter_ocr', sort_order: 2 },
  { code: 'water', label: 'Water', billing_mode: 'variable_monthly', sort_order: 3 },
  { code: 'maintenance', label: 'Maintenance / WiFi', billing_mode: 'fixed_monthly', sort_order: 4 },
];

function onlyFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
}

// An id that arrives in a JSON body: not a UUID is a 400 "<field> is invalid", a UUID nobody owns is a 404 later.
function bodyId(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) throw propError(400, `${field} is invalid`);
  return value.toLowerCase();
}

function cleanLabel(value) {
  if (typeof value !== 'string') throw propError(400, 'label is required');
  const s = value.trim().replace(/\s+/g, ' ');
  if (s.length < 1 || s.length > 60) throw propError(400, 'label must be 1 to 60 characters');
  if (/[<>]/.test(s)) throw propError(400, 'label must not contain angle brackets');
  return s;
}

function cleanPaise(value, name, { allowNull = true } = {}) {
  if (value === null) {
    if (allowNull) return null;
    throw propError(400, `${name} is required`);
  }
  if (!Number.isInteger(value) || value < 0 || value > MAX_PAISE) throw propError(400, `${name} must be a whole number of paise, 0 or more`);
  return value;
}

function slug(label) {
  return label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'charge';
}

function serializeHead(r) {
  return {
    public_id: r.public_id,
    code: r.code,
    label: r.label,
    billing_mode: r.billing_mode,
    default_amount_paise: r.default_amount_paise === null || r.default_amount_paise === undefined ? null : n(r.default_amount_paise),
    sort_order: n(r.sort_order),
    is_active: n(r.is_active) === 1,
    is_rent: r.code === 'rent',
  };
}

async function findProperty(db, owner, publicId, { body = false } = {}) {
  const id = body ? bodyId(publicId, 'property_id') : pathId(publicId, 'property');
  const [[p]] = await db.query('SELECT `id`, `public_id`, `name` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [id, owner]);
  if (!p) throw notFound('property');
  return p;
}

// Makes the default heads of a property when it has none yet (a property made after the migration). Safe to call on every read.
async function ensureHeads(db, owner, propertyId) {
  const [[have]] = await db.query('SELECT COUNT(*) AS c FROM `property_charge_head` WHERE `property_id` = ? AND `owner_account_id` = ?', [propertyId, owner]);
  if (n(have.c) > 0) return;
  for (const d of DEFAULT_HEADS) {
    await db.query(
      'INSERT INTO `property_charge_head` (`public_id`, `owner_account_id`, `property_id`, `code`, `label`, `billing_mode`, `sort_order`) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE `id` = `id`',
      [newPublicId(), owner, propertyId, d.code, d.label, d.billing_mode, d.sort_order]
    );
  }
}

async function loadHeads(db, owner, propertyId, { activeOnly = false } = {}) {
  const [rows] = await db.query(
    `SELECT * FROM \`property_charge_head\` WHERE \`property_id\` = ? AND \`owner_account_id\` = ?${activeOnly ? ' AND `is_active` = 1' : ''} ORDER BY \`sort_order\`, \`id\``,
    [propertyId, owner]
  );
  return rows;
}

// GET /properties/:propertyId/charge-heads
async function listHeads(owner, propertyPublicId) {
  const p = await findProperty(pool, owner, propertyPublicId);
  await ensureHeads(pool, owner, p.id);
  const heads = await loadHeads(pool, owner, p.id);
  return { property: { public_id: p.public_id, name: p.name }, charge_heads: heads.map(serializeHead) };
}

// POST /properties/:propertyId/charge-heads { label, billing_mode?, default_amount_paise? }
async function createHead(owner, propertyPublicId, body, ctx) {
  onlyFields(body, ['label', 'billing_mode', 'default_amount_paise', 'code']);
  const label = cleanLabel(body.label);
  const mode = body.billing_mode === undefined ? 'fixed_monthly' : body.billing_mode;
  if (!MODES.includes(mode)) throw propError(400, `billing_mode must be one of: ${MODES.join(', ')}`);
  const amount = body.default_amount_paise === undefined ? null : cleanPaise(body.default_amount_paise, 'default_amount_paise');
  const p = await findProperty(pool, owner, propertyPublicId);
  return withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [p.id, owner]);
    await ensureHeads(conn, owner, p.id);
    const heads = await loadHeads(conn, owner, p.id);
    if (heads.length >= MAX_HEADS) throw propError(409, `a property can have at most ${MAX_HEADS} charge columns`);
    if (heads.some((h) => h.label.toLowerCase() === label.toLowerCase())) throw propError(409, 'a column with this name already exists');
    const base = slug(body.code !== undefined ? String(body.code) : label);
    const taken = new Set(heads.map((h) => h.code));
    let code = base;
    for (let i = 2; taken.has(code); i += 1) code = `${base.slice(0, 26)}_${i}`;
    if (mode === 'meter_ocr' && !METER_CODES.includes(code)) throw propError(400, 'only electricity, water and gas can come from meter readings');
    const order = heads.reduce((m, h) => Math.max(m, n(h.sort_order)), 0) + 1;
    const publicId = newPublicId();
    await conn.query(
      'INSERT INTO `property_charge_head` (`public_id`, `owner_account_id`, `property_id`, `code`, `label`, `billing_mode`, `default_amount_paise`, `sort_order`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [publicId, owner, p.id, code, label, mode, amount, order]
    );
    await audit.recordStrict(ctx, {
      action: ACTIONS.CHARGE_HEAD_CREATE, entityType: 'charge_head', entityPublicId: publicId, propertyPublicId: p.public_id,
      summary: `Added charge column ${audit.quote(label)} (${mode.replace('_', ' ')}) to ${audit.quote(p.name)}`,
      changes: { label: { from: null, to: label }, billing_mode: { from: null, to: mode } },
    }, conn);
    const [[row]] = await conn.query('SELECT * FROM `property_charge_head` WHERE `public_id` = ?', [publicId]);
    return { charge_head: serializeHead(row) };
  });
}

async function findHead(db, owner, publicId, { lock = false } = {}) {
  const id = pathId(publicId, 'charge head');
  const [[h]] = await db.query(
    `SELECT h.*, p.public_id AS property_public_id, p.name AS property_name FROM \`property_charge_head\` h
       JOIN \`property\` p ON p.id = h.property_id AND p.owner_account_id = h.owner_account_id
      WHERE h.\`public_id\` = ? AND h.\`owner_account_id\` = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [id, owner]
  );
  if (!h) throw notFound('charge head');
  return h;
}

// PATCH /charge-heads/:id { label?, billing_mode?, default_amount_paise?, sort_order?, is_active? }
async function updateHead(owner, headPublicId, body, ctx) {
  onlyFields(body, ['label', 'billing_mode', 'default_amount_paise', 'sort_order', 'is_active']);
  if (Object.keys(body).length === 0) throw propError(400, 'nothing to change');
  return withTransaction(async (conn) => {
    const h = await findHead(conn, owner, headPublicId, { lock: true });
    const sets = []; const vals = []; const changes = {};
    if (body.label !== undefined) {
      const label = cleanLabel(body.label);
      const [[dup]] = await conn.query('SELECT 1 AS x FROM `property_charge_head` WHERE `property_id` = ? AND LOWER(`label`) = LOWER(?) AND `id` <> ? LIMIT 1', [h.property_id, label, h.id]);
      if (dup) throw propError(409, 'a column with this name already exists');
      if (label !== h.label) { sets.push('`label` = ?'); vals.push(label); changes.label = { from: h.label, to: label }; }
    }
    if (body.billing_mode !== undefined) {
      if (!MODES.includes(body.billing_mode)) throw propError(400, `billing_mode must be one of: ${MODES.join(', ')}`);
      if (h.code === 'rent' && body.billing_mode !== 'fixed_monthly') throw propError(409, 'Rent is the tenancy rent and is always billed monthly');
      if (body.billing_mode === 'meter_ocr' && !METER_CODES.includes(h.code)) throw propError(400, 'only electricity, water and gas can come from meter readings');
      if (body.billing_mode !== h.billing_mode) {
        sets.push('`billing_mode` = ?'); vals.push(body.billing_mode); changes.billing_mode = { from: h.billing_mode, to: body.billing_mode };
      }
    }
    if (body.default_amount_paise !== undefined) {
      if (h.code === 'rent') throw propError(409, 'Rent comes from each tenancy, there is no default amount');
      const a = cleanPaise(body.default_amount_paise, 'default_amount_paise');
      if (a !== (h.default_amount_paise === null ? null : n(h.default_amount_paise))) {
        sets.push('`default_amount_paise` = ?'); vals.push(a); changes.default_amount_paise = { from: h.default_amount_paise === null ? null : n(h.default_amount_paise), to: a };
      }
    }
    if (body.sort_order !== undefined) {
      if (!Number.isInteger(body.sort_order) || body.sort_order < 0 || body.sort_order > 1000) throw propError(400, 'sort_order must be a whole number from 0 to 1000');
      if (body.sort_order !== n(h.sort_order)) { sets.push('`sort_order` = ?'); vals.push(body.sort_order); changes.sort_order = { from: n(h.sort_order), to: body.sort_order }; }
    }
    if (body.is_active !== undefined) {
      if (typeof body.is_active !== 'boolean') throw propError(400, 'is_active must be true or false');
      if (h.code === 'rent' && !body.is_active) throw propError(409, 'The Rent column can not be switched off');
      if (body.is_active !== (n(h.is_active) === 1)) { sets.push('`is_active` = ?'); vals.push(body.is_active ? 1 : 0); changes.is_active = { from: n(h.is_active) === 1, to: body.is_active }; }
    }
    if (sets.length > 0) {
      await conn.query(`UPDATE \`property_charge_head\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...vals, h.id, owner]);
      await audit.recordStrict(ctx, {
        action: ACTIONS.CHARGE_HEAD_UPDATE, entityType: 'charge_head', entityPublicId: h.public_id, propertyPublicId: h.property_public_id,
        summary: `Changed charge column ${audit.quote(h.label)} of ${audit.quote(h.property_name)}: ${Object.keys(changes).join(', ')}`, changes,
      }, conn);
    }
    const [[row]] = await conn.query('SELECT * FROM `property_charge_head` WHERE `id` = ?', [h.id]);
    return { charge_head: serializeHead(row) };
  });
}

// The recurring amount of every active unit (tenancy) of the property for one head.
async function listUnitDefaults(owner, headPublicId) {
  const h = await findHead(pool, owner, headPublicId);
  const [rows] = await pool.query(
    `SELECT ty.public_id AS tenancy_public_id, te.name AS tenant_name, r.name AS room_name, b.label AS bed_label,
            x.amount_paise, x.active
       FROM \`tenancy\` ty
       JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
       JOIN \`room\` r ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
       LEFT JOIN \`bed\` b ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id
       LEFT JOIN \`tenancy_extra\` x ON x.tenancy_id = ty.id AND x.owner_account_id = ty.owner_account_id AND x.charge_head_id = ?
      WHERE ty.owner_account_id = ? AND ty.property_id = ? AND ty.status = 'active'
      ORDER BY r.name, b.label, ty.id`,
    [h.id, owner, h.property_id]
  );
  return {
    charge_head: serializeHead(h),
    units: rows.map((r) => ({
      tenancy_id: r.tenancy_public_id, tenant_name: r.tenant_name, unit_label: unitLabel(r.room_name, r.bed_label),
      amount_paise: r.amount_paise === null || r.amount_paise === undefined || (n(r.active) !== 1 && h.billing_mode === 'fixed_monthly') ? null : n(r.amount_paise),
    })),
  };
}

// Sets (or clears, with null or 0) the recurring amount of one unit for a head, on an open transaction with the tenancy locked.
// A fixed head makes a tenancy_extra that bills every month from the current month. A variable head keeps a switched off extra that only
// carries the amount the sheet last used.
async function applyUnitDefault(conn, ctx, owner, head, t, amountPaise) {
  const todayDate = today();
  const [[x]] = await conn.query('SELECT * FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `charge_head_id` = ? ORDER BY `id` LIMIT 1 FOR UPDATE', [t.id, owner, head.id]);
  const fixed = head.billing_mode === 'fixed_monthly';
  const on = amountPaise !== null && amountPaise > 0;
  if (x) {
    if (fixed && !on) {
      await conn.query('UPDATE `tenancy_extra` SET `active` = 0, `end_date` = ? WHERE `id` = ? AND `owner_account_id` = ?', [ist.maxDate(x.start_date, ist.addDays(ist.monthStart(todayDate), -1)), x.id, owner]);
      return 'stopped';
    }
    const amount = on ? amountPaise : n(x.amount_paise);
    await conn.query('UPDATE `tenancy_extra` SET `amount_paise` = ?, `name` = ?, `active` = ?, `end_date` = NULL WHERE `id` = ? AND `owner_account_id` = ?', [amount, head.label, fixed ? 1 : 0, x.id, owner]);
  } else if (on) {
    await conn.query(
      'INSERT INTO `tenancy_extra` (`public_id`, `owner_account_id`, `tenancy_id`, `name`, `amount_paise`, `prorate`, `active`, `start_date`, `end_date`, `charge_head_id`) VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL, ?)',
      [newPublicId(), owner, t.id, head.label, amountPaise, fixed ? 1 : 0, ist.monthStart(todayDate), head.id]
    );
  } else return 'none';
  if (fixed) {
    await ledger.generateCharges(conn, ctx, t, todayDate);
    await ledger.settleCredit(conn, owner, t.id);
  }
  return on ? 'set' : 'cleared';
}

// PUT /charge-heads/:id/unit-default { tenancy_id, amount_paise | null }
async function setUnitDefault(owner, headPublicId, body, ctx) {
  onlyFields(body, ['tenancy_id', 'amount_paise']);
  if (body.amount_paise === undefined) throw propError(400, 'amount_paise is required (use null to clear)');
  const amount = cleanPaise(body.amount_paise, 'amount_paise');
  const tenancyPublicId = bodyId(body.tenancy_id, 'tenancy_id');
  return withTransaction(async (conn) => {
    const h = await findHead(conn, owner, headPublicId);
    if (h.code === 'rent') throw propError(409, 'Rent comes from the tenancy: change it with Change rent');
    if (n(h.is_active) !== 1) throw propError(409, 'this column is switched off');
    if (h.billing_mode === 'meter_ocr') throw propError(409, 'this column comes from meter readings in Utilities');
    const t = await ledger.lockTenancy(conn, owner, 'public_id', tenancyPublicId);
    if (!t || t.property_id !== h.property_id) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'this tenancy has ended');
    const outcome = await applyUnitDefault(conn, ctx, owner, h, t, amount);
    await audit.recordStrict(ctx, {
      action: ACTIONS.CHARGE_HEAD_UNIT_DEFAULT, entityType: 'charge_head', entityPublicId: h.public_id, propertyPublicId: h.property_public_id,
      summary: `${audit.quote(h.label)} for a unit of ${audit.quote(h.property_name)} ${amount ? `set to ${rupees(amount)} a month` : 'cleared'}`,
      changes: { amount_paise: { from: null, to: amount } },
    }, conn);
    return { tenancy_id: t.public_id, amount_paise: outcome === 'stopped' || outcome === 'cleared' || outcome === 'none' ? null : amount };
  });
}

// POST /charge-heads/:id/apply-default: gives every active unit without an amount the head's default amount.
async function applyDefaultToUnits(owner, headPublicId, ctx) {
  const h0 = await findHead(pool, owner, headPublicId);
  if (h0.code === 'rent' || h0.billing_mode === 'meter_ocr') throw propError(409, 'this column has no recurring default to apply');
  if (!h0.default_amount_paise || n(h0.default_amount_paise) <= 0) throw propError(409, 'set a default amount for this column first');
  const [ids] = await pool.query("SELECT `id` FROM `tenancy` WHERE `owner_account_id` = ? AND `property_id` = ? AND `status` = 'active' ORDER BY `id`", [owner, h0.property_id]);
  let applied = 0;
  for (const row of ids) {
    await withTransaction(async (conn) => {
      const h = await findHead(conn, owner, headPublicId);
      const t = await ledger.lockTenancy(conn, owner, 'id', row.id);
      if (!t || t.status !== 'active') return;
      const [[have]] = await conn.query('SELECT 1 AS x FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `charge_head_id` = ? AND (`active` = 1 OR `amount_paise` > 0) AND `end_date` IS NULL LIMIT 1', [t.id, h.id]);
      if (have) return;
      await applyUnitDefault(conn, ctx, owner, h, t, n(h.default_amount_paise));
      applied += 1;
    });
  }
  await audit.record(ctx, {
    action: ACTIONS.CHARGE_HEAD_UNIT_DEFAULT, entityType: 'charge_head', entityPublicId: h0.public_id, propertyPublicId: h0.property_public_id,
    summary: `Applied the default ${rupees(n(h0.default_amount_paise))} of ${audit.quote(h0.label)} to ${applied} unit${applied === 1 ? '' : 's'} of ${audit.quote(h0.property_name)}`,
    changes: { units: { from: null, to: applied } },
  });
  return { applied };
}

module.exports = {
  MODES, METER_CODES, DEFAULT_HEADS,
  ensureHeads, loadHeads, serializeHead, findProperty, findHead, applyUnitDefault,
  listHeads, createHead, updateHead, listUnitDefaults, setUnitDefault, applyDefaultToUnits,
  onlyFields, cleanPaise, bodyId, MAX_PAISE,
};
