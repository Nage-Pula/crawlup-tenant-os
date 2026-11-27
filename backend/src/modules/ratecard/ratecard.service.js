'use strict';

// The owner's rate card (Brick D1): rent per bed by sharing type, the monthly extras a new tenancy starts with, and the helpers
// that turn the card into values for a new room or a new tenancy.
//
// Rule A: nothing here has a value until the owner sets it. A helper that finds nothing returns null, and the caller never invents one.
// Rule B: what the card fills in is only a starting value. The caller still accepts an explicit value from the request.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('../properties/errors');
const { propertyRepo } = require('../properties/properties.repo');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { newPublicId } = require('../../utils/ids');

const SHARING_ORDER = ['single', 'double', 'triple', 'four'];
const SHARING_BEDS = { single: 1, double: 2, triple: 3, four: 4 };
const RATE_CARD_TYPES = ['pg', 'hostel'];
const MAX_PAISE = 100000000000; // 1,000 crore rupees: far above any rent, keeps every sum a safe integer
const MAX_RECURRING = 20;

function plainObject(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  return body;
}

function onlyFields(body, allowed) {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
  }
}

function amount(value, name) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAISE) throw propError(400, `${name} must be a whole number of paise above 0`);
  return value;
}

async function loadProperty(ownerAccountId, propertyPublicId) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  return property;
}

// Sharing rents

function serializeSharing(rows) {
  const by = new Map(rows.map((r) => [r.sharing_type, Number(r.rent_paise)]));
  return SHARING_ORDER.filter((t) => by.has(t)).map((t) => ({ sharing_type: t, beds: SHARING_BEDS[t], rent_paise: by.get(t) }));
}

async function sharingRows(ownerAccountId, propertyId, db = pool) {
  const [rows] = await db.query('SELECT `sharing_type`, `rent_paise` FROM `sharing_rent` WHERE `owner_account_id` = ? AND `property_id` = ?', [ownerAccountId, propertyId]);
  return rows;
}

async function getSharingRents(ownerAccountId, propertyPublicId) {
  const property = await loadProperty(ownerAccountId, propertyPublicId);
  const applicable = RATE_CARD_TYPES.includes(property.type);
  return { applicable, sharing_rents: applicable ? serializeSharing(await sharingRows(ownerAccountId, property.id)) : [] };
}

// Replaces the whole set: a type that is not in the request loses its rent (the card falls back to "not set").
async function putSharingRents(ownerAccountId, propertyPublicId, body, ctx) {
  const property = await loadProperty(ownerAccountId, propertyPublicId);
  if (!RATE_CARD_TYPES.includes(property.type)) throw propError(400, 'rent by sharing type is only for PG and hostel properties');
  const input = plainObject(body);
  onlyFields(input, ['sharing_rents']);
  if (!Array.isArray(input.sharing_rents)) throw propError(400, 'sharing_rents must be an array');
  if (input.sharing_rents.length > SHARING_ORDER.length) throw propError(400, 'sharing_rents can hold at most 4 entries');
  const next = new Map();
  for (const entry of input.sharing_rents) {
    const e = plainObject(entry);
    onlyFields(e, ['sharing_type', 'rent_paise']);
    if (!SHARING_ORDER.includes(e.sharing_type)) throw propError(400, `sharing_type must be one of: ${SHARING_ORDER.join(', ')}`);
    if (next.has(e.sharing_type)) throw propError(400, `sharing_type ${e.sharing_type} is listed twice`);
    next.set(e.sharing_type, amount(e.rent_paise, 'rent_paise'));
  }

  return withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [property.id, ownerAccountId]);
    const before = new Map((await sharingRows(ownerAccountId, property.id, conn)).map((r) => [r.sharing_type, Number(r.rent_paise)]));
    for (const type of SHARING_ORDER) {
      if (!next.has(type) && before.has(type)) {
        await conn.query('DELETE FROM `sharing_rent` WHERE `owner_account_id` = ? AND `property_id` = ? AND `sharing_type` = ?', [ownerAccountId, property.id, type]);
      } else if (next.has(type) && before.get(type) !== next.get(type)) {
        if (before.has(type)) {
          await conn.query('UPDATE `sharing_rent` SET `rent_paise` = ? WHERE `owner_account_id` = ? AND `property_id` = ? AND `sharing_type` = ?', [next.get(type), ownerAccountId, property.id, type]);
        } else {
          await conn.query('INSERT INTO `sharing_rent` (`public_id`, `owner_account_id`, `property_id`, `sharing_type`, `rent_paise`) VALUES (?, ?, ?, ?, ?)', [newPublicId(), ownerAccountId, property.id, type, next.get(type)]);
        }
      }
    }
    const changes = {};
    for (const type of SHARING_ORDER) {
      const from = before.has(type) ? before.get(type) : null;
      const to = next.has(type) ? next.get(type) : null;
      if (from !== to) changes[`${type}_rent_paise`] = { from, to };
    }
    if (Object.keys(changes).length > 0) {
      await audit.recordStrict(ctx, {
        action: ACTIONS.SHARING_RENT_UPDATE, entityType: 'sharing_rent', entityPublicId: property.public_id, propertyPublicId: property.public_id,
        summary: `Changed rent by sharing type of ${audit.quote(property.name)}: ${Object.keys(changes).map((k) => k.replace('_rent_paise', '')).join(', ')}`, changes,
      }, conn);
    }
    return { applicable: true, sharing_rents: serializeSharing(await sharingRows(ownerAccountId, property.id, conn)) };
  });
}

// The rent for a sharing type, or null when the owner has not set one. Never a guess.
async function sharingRentFor(ownerAccountId, propertyId, sharingType, db = pool) {
  const [[row]] = await db.query('SELECT `rent_paise` FROM `sharing_rent` WHERE `owner_account_id` = ? AND `property_id` = ? AND `sharing_type` = ? LIMIT 1', [ownerAccountId, propertyId, sharingType]);
  return row ? Number(row.rent_paise) : null;
}

// Monthly extras

const BASES = ['per_bed', 'per_unit'];

function serializeCharge(row) {
  return { public_id: row.public_id, name: row.name, amount_paise: Number(row.amount_paise), basis: row.basis, prorate: Number(row.prorate) === 1, active: Number(row.active) === 1 };
}

function cleanName(value) {
  if (typeof value !== 'string' || value.trim().length === 0) throw propError(400, 'name is required and must be a non-empty string');
  const out = value.trim();
  if (out.length > 60) throw propError(400, 'name must be at most 60 characters');
  if (/[<>]/.test(out)) throw propError(400, 'name must not contain angle brackets');
  return out;
}

function cleanBasis(value) {
  if (!BASES.includes(value)) throw propError(400, `basis must be one of: ${BASES.join(', ')}`);
  return value;
}

function cleanBool(value, name) {
  if (typeof value !== 'boolean') throw propError(400, `${name} must be true or false`);
  return value;
}

async function listRecurring(ownerAccountId, propertyPublicId) {
  const property = await loadProperty(ownerAccountId, propertyPublicId);
  return { recurring_charges: (await activeDefaults(ownerAccountId, property.id)).map(serializeCharge) };
}

async function activeDefaults(ownerAccountId, propertyId, db = pool) {
  const [rows] = await db.query('SELECT * FROM `recurring_charge_default` WHERE `owner_account_id` = ? AND `property_id` = ? AND `active` = 1 ORDER BY `id`', [ownerAccountId, propertyId]);
  return rows;
}

async function createRecurring(ownerAccountId, propertyPublicId, body, ctx) {
  const property = await loadProperty(ownerAccountId, propertyPublicId);
  const input = plainObject(body);
  onlyFields(input, ['name', 'amount_paise', 'basis', 'prorate']);
  const name = cleanName(input.name);
  const amountPaise = amount(input.amount_paise, 'amount_paise');
  const basis = cleanBasis(input.basis);
  const prorate = input.prorate === undefined ? true : cleanBool(input.prorate, 'prorate');
  return withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [property.id, ownerAccountId]);
    if ((await activeDefaults(ownerAccountId, property.id, conn)).length >= MAX_RECURRING) throw propError(409, `a property can have at most ${MAX_RECURRING} monthly extras`);
    const publicId = newPublicId();
    await conn.query(
      'INSERT INTO `recurring_charge_default` (`public_id`, `owner_account_id`, `property_id`, `name`, `amount_paise`, `basis`, `prorate`) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [publicId, ownerAccountId, property.id, name, amountPaise, basis, prorate ? 1 : 0]
    );
    await audit.recordStrict(ctx, {
      action: ACTIONS.RECURRING_CHARGE_UPDATE, entityType: 'recurring_charge', entityPublicId: publicId, propertyPublicId: property.public_id,
      summary: `Added monthly extra ${audit.quote(name)} to ${audit.quote(property.name)}`,
      changes: { name: { from: null, to: name }, amount_paise: { from: null, to: amountPaise }, basis: { from: null, to: basis }, prorate: { from: null, to: prorate } },
    }, conn);
    const [[row]] = await conn.query('SELECT * FROM `recurring_charge_default` WHERE `public_id` = ?', [publicId]);
    return { recurring_charge: serializeCharge(row) };
  });
}

async function findCharge(ownerAccountId, property, chargePublicId, conn) {
  const [[row]] = await conn.query(
    'SELECT * FROM `recurring_charge_default` WHERE `public_id` = ? AND `owner_account_id` = ? AND `property_id` = ? AND `active` = 1 LIMIT 1 FOR UPDATE',
    [chargePublicId, ownerAccountId, property.id]
  );
  if (!row) throw propError(404, 'recurring charge not found');
  return row;
}

async function updateRecurring(ownerAccountId, propertyPublicId, chargePublicId, body, ctx) {
  const property = await loadProperty(ownerAccountId, propertyPublicId);
  const input = plainObject(body);
  onlyFields(input, ['name', 'amount_paise', 'basis', 'prorate']);
  const data = {};
  if (input.name !== undefined) data.name = cleanName(input.name);
  if (input.amount_paise !== undefined) data.amount_paise = amount(input.amount_paise, 'amount_paise');
  if (input.basis !== undefined) data.basis = cleanBasis(input.basis);
  if (input.prorate !== undefined) data.prorate = cleanBool(input.prorate, 'prorate');
  if (Object.keys(data).length === 0) throw propError(400, 'nothing to change');
  return withTransaction(async (conn) => {
    const row = await findCharge(ownerAccountId, property, chargePublicId, conn);
    const changes = {};
    const sets = [];
    const params = [];
    for (const [key, value] of Object.entries(data)) {
      const from = key === 'prorate' ? Number(row.prorate) === 1 : key === 'amount_paise' ? Number(row.amount_paise) : row[key];
      if (from === value) continue;
      changes[key] = { from, to: value };
      sets.push(`\`${key}\` = ?`);
      params.push(key === 'prorate' ? (value ? 1 : 0) : value);
    }
    if (sets.length > 0) {
      await conn.query(`UPDATE \`recurring_charge_default\` SET ${sets.join(', ')} WHERE \`id\` = ?`, [...params, row.id]);
      await audit.recordStrict(ctx, {
        action: ACTIONS.RECURRING_CHARGE_UPDATE, entityType: 'recurring_charge', entityPublicId: row.public_id, propertyPublicId: property.public_id,
        summary: `Changed monthly extra ${audit.quote(row.name)} of ${audit.quote(property.name)}: ${Object.keys(changes).join(', ')}`, changes,
      }, conn);
    }
    const [[fresh]] = await conn.query('SELECT * FROM `recurring_charge_default` WHERE `id` = ?', [row.id]);
    return { recurring_charge: serializeCharge(fresh) };
  });
}

// A default no tenancy ever copied is removed. One that was copied is switched off, so the history keeps pointing at it.
async function deleteRecurring(ownerAccountId, propertyPublicId, chargePublicId, ctx) {
  const property = await loadProperty(ownerAccountId, propertyPublicId);
  return withTransaction(async (conn) => {
    const row = await findCharge(ownerAccountId, property, chargePublicId, conn);
    const [[used]] = await conn.query('SELECT COUNT(*) AS n FROM `tenancy_extra` WHERE `owner_account_id` = ? AND `recurring_default_id` = ?', [ownerAccountId, row.id]);
    const deactivated = Number(used.n) > 0;
    if (deactivated) await conn.query('UPDATE `recurring_charge_default` SET `active` = 0 WHERE `id` = ?', [row.id]);
    else await conn.query('DELETE FROM `recurring_charge_default` WHERE `id` = ?', [row.id]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.RECURRING_CHARGE_UPDATE, entityType: 'recurring_charge', entityPublicId: row.public_id, propertyPublicId: property.public_id,
      summary: `Removed monthly extra ${audit.quote(row.name)} from ${audit.quote(property.name)}${deactivated ? ' (kept in history, switched off)' : ''}`,
      changes: { name: { from: row.name, to: null } },
    }, conn);
    return { deleted: true, deactivated };
  });
}

// What a new tenancy on this property starts with, from the card. Every field is null (or an empty list) when the owner set nothing.
// monthlyRent is the rent the tenancy will have, for a deposit counted in months. bedBased picks which monthly extras apply:
// a tenancy on a bed gets the per bed ones, a tenancy on a whole unit gets the per unit ones.
async function tenancyDefaults(conn, ownerAccountId, propertyId, { monthlyRent, bedBased }) {
  const [[config]] = await conn.query('SELECT * FROM `property_config` WHERE `property_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyId, ownerAccountId]);
  let deposit = null;
  if (config && config.deposit_mode === 'months' && config.deposit_months > 0 && Number.isSafeInteger(monthlyRent) && monthlyRent > 0) deposit = Number(config.deposit_months) * monthlyRent;
  else if (config && config.deposit_mode === 'fixed' && config.deposit_fixed_paise > 0) deposit = Number(config.deposit_fixed_paise);
  const dueDay = config && config.due_day_default ? Number(config.due_day_default) : null;
  const wanted = bedBased ? 'per_bed' : 'per_unit';
  const extras = (await activeDefaults(ownerAccountId, propertyId, conn))
    .filter((r) => r.basis === wanted)
    .map((r) => ({ recurring_default_id: r.id, default_public_id: r.public_id, name: r.name, amount_paise: Number(r.amount_paise), prorate: Number(r.prorate) === 1 }));
  const lateFee = config && Number(config.late_fee_enabled) === 1
    ? { enabled: true, paise_per_day: Number(config.late_fee_paise_per_day), grace_days: Number(config.late_fee_grace_days) }
    : { enabled: false, paise_per_day: 0, grace_days: 0 };
  return { deposit_expected_paise: deposit, deposit_mode: config ? config.deposit_mode || null : null, due_day: dueDay, extras, late_fee: lateFee };
}

module.exports = {
  SHARING_ORDER, SHARING_BEDS, RATE_CARD_TYPES,
  getSharingRents, putSharingRents, sharingRentFor,
  listRecurring, createRecurring, updateRecurring, deleteRecurring,
  tenancyDefaults, isDuplicate,
};
