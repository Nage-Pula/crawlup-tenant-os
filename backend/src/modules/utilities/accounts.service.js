'use strict';

// Utility accounts (Brick E1): how each utility of a property is charged. The owner chooses; nothing is on until the owner turns it on,
// and nothing is guessed: a method that needs a figure (a rate, a fixed amount, a way the bill arrives) is refused without it.
//
//   submeter  readings times a rate, per unit      fixed  a monthly amount per bed, unit or head
//   govt      the board's own bill, however it arrives (typed in, upload, email forward, BBPS)      off  not charged
//
// One account with no room is the property's setting for that utility (a template, or one shared meter when its scope is "property").
// An account with a room is the meter of that room: it has the readings and the bills of that room.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { newPublicId } = require('../../utils/ids');
const { UUID } = require('../../middleware/requestId');
const { isBedBasis } = require('../../utils/rentBasis');
const { boardFor } = require('./boards');

const TYPES = ['electricity', 'water', 'gas', 'other'];
const METHODS = ['submeter', 'fixed', 'govt', 'off'];
const ARRIVALS = ['manual', 'upload', 'email', 'bbps'];
const SCOPES = ['room', 'bed', 'flat', 'property'];
const BASES = ['per_bed', 'per_unit', 'per_head'];
const SPLITS = ['equal', 'by_reading', 'by_head', 'whole_unit'];
const SHARED_SPLITS = ['equal', 'by_head', 'by_reading'];
const MAX_PAISE = 100000000000;
const MAX_ACCOUNTS = 60;
const FIELDS = ['utility_type', 'label', 'room_id', 'charge_method', 'arrival', 'rate_paise', 'meter_scope', 'fixed_paise', 'fixed_basis', 'split_rule', 'consumer_no', 'biller_name', 'pay_url', 'require_photo', 'active'];
const STORED = ['utility_type', 'label', 'charge_method', 'arrival', 'rate_paise', 'meter_scope', 'fixed_paise', 'fixed_basis', 'split_rule', 'consumer_no', 'biller_name', 'pay_url', 'require_photo', 'active'];

const n = (v) => Number(v);

function enumOf(list, name) {
  return (v) => { if (!list.includes(v)) throw propError(400, `${name} must be one of: ${list.join(', ')}`); return v; };
}
function nullable(rule) { return (v) => (v === null ? null : rule(v)); }
function text(max, name, pattern) {
  return (v) => {
    if (typeof v !== 'string') throw propError(400, `${name} must be a string`);
    const out = v.trim();
    if (out === '') return null;
    if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
    if (/[<>]/.test(out)) throw propError(400, `${name} must not contain angle brackets`);
    if (pattern && !pattern.test(out)) throw propError(400, `${name} has characters that are not allowed`);
    return out;
  };
}
function paise(name) {
  return (v) => { if (!Number.isInteger(v) || v < 1 || v > MAX_PAISE) throw propError(400, `${name} must be a whole number of paise above 0`); return v; };
}
function bool(name) {
  return (v) => { if (typeof v !== 'boolean') throw propError(400, `${name} must be true or false`); return v; };
}
function url(v) {
  if (typeof v !== 'string') throw propError(400, 'pay_url must be a string');
  const out = v.trim();
  if (out === '') return null;
  let u;
  try { u = new URL(out); } catch { throw propError(400, 'pay_url must be a full https address'); }
  if (u.protocol !== 'https:' || out.length > 255) throw propError(400, 'pay_url must be a full https address of at most 255 characters');
  return out;
}

const RULES = {
  utility_type:  enumOf(TYPES, 'utility_type'),
  label:         nullable(text(40, 'label')),
  room_id:       nullable((v) => { if (typeof v !== 'string' || !UUID.test(v)) throw propError(400, 'room_id is invalid'); return v.toLowerCase(); }),
  charge_method: enumOf(METHODS, 'charge_method'),
  arrival:       nullable(enumOf(ARRIVALS, 'arrival')),
  rate_paise:    nullable(paise('rate_paise')),
  meter_scope:   nullable(enumOf(SCOPES, 'meter_scope')),
  fixed_paise:   nullable(paise('fixed_paise')),
  fixed_basis:   nullable(enumOf(BASES, 'fixed_basis')),
  split_rule:    enumOf(SPLITS, 'split_rule'),
  consumer_no:   nullable(text(40, 'consumer_no', /^[A-Za-z0-9 ./-]+$/)),
  biller_name:   nullable(text(60, 'biller_name')),
  pay_url:       nullable(url),
  require_photo: bool('require_photo'),
  active:        bool('active'),
};

function arrivalStatus(a) {
  if (a.charge_method !== 'govt') return null;
  switch (a.arrival) {
    case 'manual': return { state: 'ready', text: 'Ready. You type the amount from the bill.' };
    case 'upload': return { state: 'ready', text: 'Ready. Attach the bill: it is read for you when the scan service is on. You can always type the amount.' };
    case 'email':  return { state: 'needs_setup', text: 'Needs setup. Forwarding bills by email is not connected yet: type the amount for now.' };
    case 'bbps':   return { state: 'needs_setup', text: 'Needs setup. Auto fetch with BBPS is not connected yet: type the amount for now.' };
    default:       return { state: 'needs_setup', text: 'Choose how the bill arrives.' };
  }
}

function serialize(row, extra = {}) {
  return {
    public_id:      row.public_id,
    utility_type:   row.utility_type,
    label:          row.label || null,
    room:           row.room_public_id ? { public_id: row.room_public_id, name: row.room_name } : null,
    charge_method:  row.charge_method,
    arrival:        row.arrival || null,
    rate_paise:     row.rate_paise != null ? n(row.rate_paise) : null,
    meter_scope:    row.meter_scope || null,
    fixed_paise:    row.fixed_paise != null ? n(row.fixed_paise) : null,
    fixed_basis:    row.fixed_basis || null,
    split_rule:     row.split_rule,
    consumer_no:    row.consumer_no || null,
    biller_name:    row.biller_name || null,
    pay_url:        row.pay_url || null,
    require_photo:  Number(row.require_photo) === 1,
    active:         Number(row.active) === 1,
    arrival_status: arrivalStatus(row),
    last_reading:   row.last_period ? { period_ym: row.last_period, curr_reading: n(row.last_curr) } : null,
    ...extra,
  };
}

const SELECT = `
  SELECT u.*, r.public_id AS room_public_id, r.name AS room_name,
         (SELECT m.period_ym FROM meter_reading m WHERE m.utility_account_id = u.id ORDER BY m.period_ym DESC LIMIT 1) AS last_period,
         (SELECT m.curr_reading FROM meter_reading m WHERE m.utility_account_id = u.id ORDER BY m.period_ym DESC LIMIT 1) AS last_curr
    FROM utility_account u LEFT JOIN room r ON r.id = u.room_id`;

async function loadProperty(owner, propertyPublicId, db = pool) {
  if (typeof propertyPublicId !== 'string' || !UUID.test(propertyPublicId)) throw propError(404, 'property not found');
  const [[p]] = await db.query('SELECT `id`, `public_id`, `name`, `type`, `state` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyPublicId.toLowerCase(), owner]);
  if (!p) throw propError(404, 'property not found');
  return p;
}

async function getUtilities(owner, propertyPublicId) {
  const property = await loadProperty(owner, propertyPublicId);
  const [rows] = await pool.query(`${SELECT} WHERE u.owner_account_id = ? AND u.property_id = ? AND u.active = 1 ORDER BY u.utility_type, u.room_id IS NOT NULL, r.name, u.id`, [owner, property.id]);
  return { property: { public_id: property.public_id, name: property.name, type: property.type }, utility_accounts: require('../../utils/naturalSort').sortNatural(rows.map((r) => serialize(r)), 'utility_type', (u) => (u.room ? '1' : '0'), (u) => (u.room ? u.room.name : '')) };
}

function apiShape(row) {
  return {
    utility_type: row.utility_type, label: row.label || null, room_id: row.room_public_id || null, charge_method: row.charge_method, arrival: row.arrival || null,
    rate_paise: row.rate_paise != null ? n(row.rate_paise) : null, meter_scope: row.meter_scope || null, fixed_paise: row.fixed_paise != null ? n(row.fixed_paise) : null,
    fixed_basis: row.fixed_basis || null, split_rule: row.split_rule, consumer_no: row.consumer_no || null, biller_name: row.biller_name || null,
    pay_url: row.pay_url || null, require_photo: Number(row.require_photo) === 1, active: Number(row.active) === 1,
  };
}

// The whole account after the change, or a 400 that says what is missing. room is the room row when room_id is set.
function finalise(merged, input, existing, room) {
  const m = merged;
  if (!m.utility_type) throw propError(400, 'utility_type is required');
  if (!m.charge_method) throw propError(400, 'charge_method is required: submeter, fixed, govt or off');
  const changedMethod = !existing || existing.charge_method !== m.charge_method;
  const scope = m.meter_scope || (m.charge_method === 'govt' ? (m.room_id ? (room && !isBedBasis(room.rent_basis) ? 'flat' : 'room') : 'property') : null);
  const out = {
    utility_type: m.utility_type, label: m.label || null, charge_method: m.charge_method, arrival: null, rate_paise: null, meter_scope: null,
    fixed_paise: null, fixed_basis: null, split_rule: 'equal', consumer_no: null, biller_name: null, pay_url: null,
    require_photo: Boolean(m.require_photo), active: m.active !== false,
  };
  const needSplit = () => {
    if ((changedMethod || input.meter_scope !== undefined) && input.split_rule === undefined) throw propError(400, `split_rule is required for ${m.charge_method}: how the bill is shared (equal, by_head, by_reading or whole_unit)`);
    if (scope === 'flat' && m.split_rule !== 'whole_unit') throw propError(400, 'split_rule must be whole_unit for a meter of one flat');
    if (scope !== 'flat' && !SHARED_SPLITS.includes(m.split_rule)) throw propError(400, `split_rule must be one of: ${SHARED_SPLITS.join(', ')} for a shared meter`);
    if (m.split_rule === 'whole_unit' && room && isBedBasis(room.rent_basis)) throw propError(400, 'whole_unit needs a whole unit: a room with beds is shared');
    out.split_rule = m.split_rule;
  };

  if (m.charge_method === 'submeter') {
    if (m.rate_paise == null) throw propError(400, 'rate_paise is required for submeter: the price of one unit, in paise');
    if (m.meter_scope == null) throw propError(400, 'meter_scope is required for submeter: room, bed, flat or property');
    if (m.room_id && m.meter_scope === 'property') throw propError(400, 'a meter of one room can not have the scope property');
    out.rate_paise = m.rate_paise;
    out.meter_scope = m.meter_scope;
    out.consumer_no = m.consumer_no || null;
    needSplit();
  } else if (m.charge_method === 'fixed') {
    if (m.fixed_paise == null) throw propError(400, 'fixed_paise is required for fixed: the amount, in paise');
    if (m.fixed_basis == null) throw propError(400, 'fixed_basis is required for fixed: per_bed, per_unit or per_head');
    out.fixed_paise = m.fixed_paise;
    out.fixed_basis = m.fixed_basis;
  } else if (m.charge_method === 'govt') {
    if (m.arrival == null) throw propError(400, 'arrival is required for govt: manual, upload, email or bbps');
    if (m.arrival !== 'manual' && !m.consumer_no) throw propError(400, `consumer_no is required when the bill arrives by ${m.arrival}: the number on the bill`);
    out.arrival = m.arrival;
    out.consumer_no = m.consumer_no || null;
    out.biller_name = m.biller_name || null;
    out.pay_url = m.pay_url || null;
    out.meter_scope = m.meter_scope || null;
    if (m.room_id && m.meter_scope === 'property') throw propError(400, 'a meter of one room can not have the scope property');
    needSplit();
  }
  if (m.charge_method === 'submeter') { out.biller_name = m.biller_name || null; out.pay_url = m.pay_url || null; }
  return out;
}

function parseInput(entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw propError(400, 'every account must be an object');
  const out = {};
  for (const key of Object.keys(entry)) {
    if (key === 'public_id') {
      if (typeof entry[key] !== 'string' || !UUID.test(entry[key])) throw propError(404, 'utility account not found');
      continue;
    }
    if (!FIELDS.includes(key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
    if (entry[key] !== undefined) out[key] = RULES[key](entry[key]);
  }
  return out;
}

async function sameSlot(conn, owner, propertyId, roomId, type, label, exceptId) {
  const [[row]] = await conn.query(
    'SELECT `id` FROM `utility_account` WHERE `owner_account_id` = ? AND `property_id` = ? AND `active` = 1 AND `utility_type` = ? AND IFNULL(`label`, \'\') = ? AND `room_id` <=> ?' + (exceptId ? ' AND `id` <> ?' : '') + ' LIMIT 1',
    exceptId ? [owner, propertyId, type, label || '', roomId, exceptId] : [owner, propertyId, type, label || '', roomId]
  );
  return Boolean(row);
}

async function patchUtilities(owner, propertyPublicId, body, ctx) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const key of Object.keys(body)) if (!['accounts', 'remove', 'apply_to_meters'].includes(key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
  if (body.accounts !== undefined && !Array.isArray(body.accounts)) throw propError(400, 'accounts must be an array');
  if (body.remove !== undefined && !Array.isArray(body.remove)) throw propError(400, 'remove must be an array');
  if (body.apply_to_meters !== undefined && typeof body.apply_to_meters !== 'boolean') throw propError(400, 'apply_to_meters must be true or false');
  const entries = body.accounts || [];
  const removals = body.remove || [];
  if (entries.length + removals.length > 40) throw propError(400, 'too many changes in one request');
  const parsed = entries.map((e) => ({ publicId: e && typeof e === 'object' ? e.public_id : undefined, input: parseInput(e) }));
  for (const r of removals) if (typeof r !== 'string' || !UUID.test(r)) throw propError(404, 'utility account not found');

  const property = await loadProperty(owner, propertyPublicId);
  return withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [property.id, owner]);
    const [[count]] = await conn.query('SELECT COUNT(*) AS c FROM `utility_account` WHERE `owner_account_id` = ? AND `property_id` = ? AND `active` = 1', [owner, property.id]);
    let created = 0;
    let updatedMeters = 0;

    for (const { publicId, input } of parsed) {
      let existing = null;
      if (publicId) {
        const [[row]] = await conn.query(`${SELECT} WHERE u.public_id = ? AND u.owner_account_id = ? AND u.property_id = ? LIMIT 1 FOR UPDATE`, [publicId.toLowerCase(), owner, property.id]);
        if (!row) throw propError(404, 'utility account not found');
        existing = row;
      }
      const before = existing ? apiShape(existing) : {};
      if (existing && input.room_id !== undefined && input.room_id !== (existing.room_public_id || null)) throw propError(400, 'the room of an account can not change');
      const merged = { ...before, ...input };
      let room = null;
      if (merged.room_id) {
        const [[r]] = await conn.query(
          `SELECT r.id, r.name, r.rent_basis FROM room r JOIN floor f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
             JOIN building b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
            WHERE r.public_id = ? AND r.owner_account_id = ? AND b.property_id = ? LIMIT 1`,
          [merged.room_id, owner, property.id]
        );
        if (!r) throw propError(404, 'room not found');
        room = r;
      }
      const cols = finalise(merged, input, existing, room);
      if (cols.active && await sameSlot(conn, owner, property.id, room ? room.id : null, cols.utility_type, cols.label, existing ? existing.id : null)) {
        throw propError(409, `there is already ${cols.utility_type} ${room ? `for room ${room.name}` : 'for this property'}${cols.label ? ` called ${cols.label}` : ''}: change that one, or give this one a label`);
      }
      if (!existing && Number(count.c) + created >= MAX_ACCOUNTS) throw propError(409, `a property can have at most ${MAX_ACCOUNTS} utility entries`);

      let id;
      let publicOut;
      if (existing) {
        const sets = STORED.map((k) => `\`${k}\` = ?`).join(', ');
        await conn.query(`UPDATE \`utility_account\` SET ${sets} WHERE \`id\` = ?`, [...STORED.map((k) => (typeof cols[k] === 'boolean' ? (cols[k] ? 1 : 0) : cols[k])), existing.id]);
        id = existing.id;
        publicOut = existing.public_id;
      } else {
        publicOut = newPublicId();
        const [res] = await conn.query(
          `INSERT INTO \`utility_account\` (\`public_id\`, \`owner_account_id\`, \`property_id\`, \`room_id\`, ${STORED.map((k) => `\`${k}\``).join(', ')}) VALUES (?, ?, ?, ?, ${STORED.map(() => '?').join(', ')})`,
          [publicOut, owner, property.id, room ? room.id : null, ...STORED.map((k) => (typeof cols[k] === 'boolean' ? (cols[k] ? 1 : 0) : cols[k]))]
        );
        id = res.insertId;
        created += 1;
      }
      const changes = audit.diffFields(existing ? before : Object.fromEntries(STORED.map((k) => [k, null])), { ...cols, room_id: merged.room_id || null }, STORED);
      if (audit.hasChanges(changes)) {
        await audit.recordStrict(ctx, {
          action: ACTIONS.UTILITY_ACCOUNT_UPDATE, entityType: 'utility_account', entityPublicId: publicOut, propertyPublicId: property.public_id,
          summary: `${existing ? 'Changed' : 'Set up'} ${cols.utility_type}${room ? ` of room ${audit.quote(room.name)}` : ''} in ${audit.quote(property.name)}: ${cols.charge_method}`, changes,
        }, conn);
      }

      if (body.apply_to_meters && !room && cols.meter_scope !== 'property') {
        const [meters] = await conn.query('SELECT * FROM `utility_account` WHERE `owner_account_id` = ? AND `property_id` = ? AND `utility_type` = ? AND `room_id` IS NOT NULL AND `active` = 1 FOR UPDATE', [owner, property.id, cols.utility_type]);
        for (const meter of meters) {
          await conn.query(
            'UPDATE `utility_account` SET `charge_method` = ?, `arrival` = ?, `rate_paise` = ?, `meter_scope` = ?, `fixed_paise` = ?, `fixed_basis` = ?, `split_rule` = ?, `biller_name` = ?, `require_photo` = ? WHERE `id` = ?',
            [cols.charge_method, cols.arrival, cols.rate_paise, cols.meter_scope === 'flat' || cols.meter_scope === 'room' || cols.meter_scope === 'bed' ? cols.meter_scope : meter.meter_scope, cols.fixed_paise, cols.fixed_basis, cols.split_rule, cols.biller_name, cols.require_photo ? 1 : 0, meter.id]
          );
          updatedMeters += 1;
        }
        if (meters.length > 0) {
          await audit.recordStrict(ctx, {
            action: ACTIONS.UTILITY_ACCOUNT_UPDATE, entityType: 'utility_account', entityPublicId: publicOut, propertyPublicId: property.public_id,
            summary: `Applied the ${cols.utility_type} setting of ${audit.quote(property.name)} to ${meters.length} meter${meters.length === 1 ? '' : 's'}`,
          }, conn);
        }
      }
    }

    const removed = [];
    for (const publicId of removals) {
      const [[row]] = await conn.query('SELECT * FROM `utility_account` WHERE `public_id` = ? AND `owner_account_id` = ? AND `property_id` = ? LIMIT 1 FOR UPDATE', [publicId.toLowerCase(), owner, property.id]);
      if (!row) throw propError(404, 'utility account not found');
      const [[used]] = await conn.query('SELECT (SELECT COUNT(*) FROM meter_reading WHERE utility_account_id = ?) + (SELECT COUNT(*) FROM utility_bill WHERE utility_account_id = ?) AS c', [row.id, row.id]);
      if (Number(used.c) > 0) await conn.query('UPDATE `utility_account` SET `active` = 0 WHERE `id` = ?', [row.id]);
      else await conn.query('DELETE FROM `utility_account` WHERE `id` = ?', [row.id]);
      removed.push(row.public_id);
      await audit.recordStrict(ctx, {
        action: ACTIONS.UTILITY_ACCOUNT_UPDATE, entityType: 'utility_account', entityPublicId: row.public_id, propertyPublicId: property.public_id,
        summary: `Removed ${row.utility_type} entry of ${audit.quote(property.name)}${Number(used.c) > 0 ? ' (kept in history, switched off)' : ''}`,
      }, conn);
    }
    return { removed, created, updated_meters: updatedMeters };
  }).then(async (result) => ({ ...result, ...(await getUtilities(owner, propertyPublicId)) }));
}

async function findAccount(owner, publicId, db = pool, lock = false) {
  if (typeof publicId !== 'string' || !UUID.test(publicId)) throw propError(404, 'utility account not found');
  const [[row]] = await db.query(
    `SELECT u.*, p.public_id AS property_public_id, p.name AS property_name, p.state AS property_state, r.public_id AS room_public_id, r.name AS room_name, r.rent_basis AS room_basis
       FROM utility_account u JOIN property p ON p.id = u.property_id AND p.owner_account_id = u.owner_account_id LEFT JOIN room r ON r.id = u.room_id
      WHERE u.public_id = ? AND u.owner_account_id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [publicId.toLowerCase(), owner]
  );
  if (!row) throw propError(404, 'utility account not found');
  return row;
}

// GET /utility-accounts/:id/pay-link. The page of the board to pay on. The app never takes this payment.
async function payLink(owner, accountPublicId) {
  const a = await findAccount(owner, accountPublicId);
  if (a.pay_url) return { url: a.pay_url, source: 'account', board_name: a.biller_name || null };
  const board = boardFor(a.utility_type, a.property_state);
  return { url: board.url, source: board.source, board_name: a.biller_name || board.name };
}

module.exports = { getUtilities, patchUtilities, findAccount, payLink, serialize, TYPES, METHODS, ARRIVALS, SCOPES, BASES, SPLITS };
