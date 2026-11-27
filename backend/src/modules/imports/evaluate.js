'use strict';

// The dry run (Brick IM1). Given the mapped rows of a batch and the current state of one property, works out for every row what the
// commit would do and what is wrong, WITHOUT writing anything. Every rule is the rule of the service that will create the thing:
// the tenant, room and tenancy field maps are the very ones the Add tenant, Add room and Assign screens use (parseBody), unit kinds
// come from unitRules, sharing and rate card values from the rate card module. The commit re-runs this just before it writes.

const pool = require('../../db/pool');
const { parseBody: parseTenancyBody } = require('../tenancy/validate');
const { parseBody: parsePropertyBody, UNIT_CATEGORIES } = require('../properties/properties.validate');
const unitRules = require('../properties/unitRules');
const rateCard = require('../ratecard/ratecard.service');
const { generateBedLabels } = require('../properties/properties.service');
const { isBedBasis } = require('../../utils/rentBasis');
const { effectiveBedRentPaise } = require('../../utils/rent');
const { monthlyRentPaise } = require('../../utils/rentBasis');
const ist = require('../../utils/ist');
const { FIELDS, coerce, isBlank, requiredFor } = require('./fieldMap');

const n = Number;
const PLACEHOLDER = '00000000-0000-4000-8000-000000000000';
const MAX_MULTIPLE = 12;
const COMMERCIAL = new Set(['commercial', 'mixed_use']);
const EARLIEST = '2000-01-01';

const lower = (s) => String(s).trim().toLowerCase();
// "Bed A", "bed-a", " a " all name the same bed.
const bedKey = (s) => lower(s).replace(/^(bed|desk|seat)\s*[-_.:]?\s*/, '').replace(/[\s\-_.]/g, '');

function msg(level, text) {
  return { level, text };
}

function reason(err) {
  return err && err.publicMessage ? err.publicMessage : 'is not valid';
}

// mapping: array, one entry per column, a field name or null.
function mapRow(rawCells, mapping, mode) {
  const values = {};
  const messages = [];
  mapping.forEach((field, i) => {
    if (!field || !FIELDS[field] || !FIELDS[field].modes.includes(mode)) return;
    const cell = rawCells[i];
    if (isBlank(cell)) return;
    const out = coerce(field, cell);
    if (out.error) messages.push(msg('error', out.error));
    else if (out.value !== undefined) values[field] = out.value;
  });
  for (const field of requiredFor(mode)) {
    if (values[field] === undefined && !messages.some((m) => m.text.startsWith(field))) messages.push(msg('error', `${field} is required`));
  }
  return { values, messages };
}

async function chunked(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await fn(items.slice(i, i + size)));
  return out;
}

async function loadContext(ownerAccountId, property, mappedRows) {
  const owner = ownerAccountId;
  const [floorRows] = await pool.query(
    `SELECT f.id, f.public_id, f.label FROM \`floor\` f JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND f.owner_account_id = ?`, [property.id, owner]);
  const [roomRows] = await pool.query(
    `SELECT r.id, r.public_id, r.name, r.floor_id, r.status, r.unit_category, r.rent_basis, r.sharing_type, r.capacity, r.base_rent_paise, r.area_sqft
       FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND r.owner_account_id = ?`, [property.id, owner]);
  const [bedRows] = await pool.query(
    `SELECT bd.id, bd.public_id, bd.room_id, bd.label, bd.rent_paise, bd.status
       FROM \`bed\` bd JOIN \`room\` r ON r.id = bd.room_id AND r.owner_account_id = bd.owner_account_id
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND bd.owner_account_id = ?`, [property.id, owner]);
  const [openRows] = await pool.query(
    `SELECT t.id, t.public_id, t.room_id, t.bed_id, te.id AS tenant_id, te.phone FROM \`tenancy\` t JOIN \`tenant\` te ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id
      WHERE t.property_id = ? AND t.owner_account_id = ? AND t.status = 'active'`, [property.id, owner]);
  const [sharingRows] = await pool.query('SELECT `sharing_type`, `rent_paise` FROM `sharing_rent` WHERE `property_id` = ? AND `owner_account_id` = ?', [property.id, owner]);
  const [[config]] = await pool.query('SELECT * FROM `property_config` WHERE `property_id` = ? AND `owner_account_id` = ? LIMIT 1', [property.id, owner]);

  const phones = [...new Set(mappedRows.map((r) => r.values.phone).filter(Boolean))];
  const refs = [...new Set(mappedRows.map((r) => r.values.external_ref).filter(Boolean))];
  const tenantRows = [
    ...await chunked(phones, 500, async (part) => (await pool.query('SELECT `id`, `public_id`, `name`, `phone`, `external_ref`, `status` FROM `tenant` WHERE `owner_account_id` = ? AND `phone` IN (?)', [owner, part]))[0]),
    ...await chunked(refs, 500, async (part) => (await pool.query('SELECT `id`, `public_id`, `name`, `phone`, `external_ref`, `status` FROM `tenant` WHERE `owner_account_id` = ? AND `external_ref` IN (?)', [owner, part]))[0]),
  ];

  const ctx = {
    floors: new Map(floorRows.map((f) => [lower(f.label), f])),
    rooms: new Map(),
    bedsByRoom: new Map(),
    openByBed: new Map(openRows.filter((o) => o.bed_id).map((o) => [o.bed_id, o])),
    openByRoom: new Map(openRows.filter((o) => !o.bed_id).map((o) => [o.room_id, o])),
    sharingRents: new Map(sharingRows.map((s) => [s.sharing_type, n(s.rent_paise)])),
    config: config || {},
    tenantsByPhone: new Map(),
    tenantsByRef: new Map(),
    cardCache: new Map(),
  };
  const floorById = new Map(floorRows.map((f) => [f.id, f]));
  for (const r of roomRows) {
    const f = floorById.get(r.floor_id);
    if (f) ctx.rooms.set(`${lower(f.label)}|${lower(r.name)}`, r);
  }
  for (const b of bedRows) {
    const list = ctx.bedsByRoom.get(b.room_id) || [];
    list.push(b);
    ctx.bedsByRoom.set(b.room_id, list);
  }
  for (const t of tenantRows) {
    ctx.tenantsByPhone.set(t.phone, t);
    if (t.external_ref) ctx.tenantsByRef.set(t.external_ref, t);
  }
  return ctx;
}

async function cardFor(ctx, ownerAccountId, property, bedBased, rent) {
  const key = `${bedBased}|${rent || 0}`;
  if (!ctx.cardCache.has(key)) ctx.cardCache.set(key, await rateCard.tenancyDefaults(pool, ownerAccountId, property.id, { monthlyRent: rent || 0, bedBased }));
  return ctx.cardCache.get(key);
}

function floorLabelOf(v) {
  if (v.floor_name) return v.floor_name;
  if (v.floor_number !== undefined) return v.floor_number === 0 ? 'Ground' : `Floor ${v.floor_number}`;
  return 'Ground';
}

function lastDayWarning(startDate, today) {
  return startDate < ist.monthStart(today);
}

// One row. state is the picture of what earlier valid rows of the same file will have created, so that row 5 can use the room row 2 makes.
async function evaluateRow(ownerAccountId, property, ctx, state, mode, onExisting, rowNumber, mapped, today) {
  const v = { ...mapped.values };
  const messages = [...mapped.messages];
  const err = (t) => messages.push(msg('error', t));
  const warn = (t) => messages.push(msg('warning', t));
  const plan = { floor: null, room: null, bed: null, tenant: null, tenancy: null, new_beds: 0 };
  const claims = { floorKey: null, room: null, bedClaim: null };

  // ---- tenant, both modes ----
  const commercial = COMMERCIAL.has(property.type);
  if (!commercial) {
    for (const f of ['business_name', 'gstin']) if (v[f] !== undefined) { warn(`${f} is only for commercial or mixed use properties and is ignored`); delete v[f]; }
  }
  const tenantBody = {};
  for (const [field, col] of [['name', 'name'], ['phone', 'phone'], ['email', 'email'], ['id_type', 'id_proof_type'], ['id_number', 'id_last4'], ['business_name', 'business_name'], ['gstin', 'gstin'], ['notes', 'notes'], ['external_ref', 'external_ref']]) {
    if (v[field] !== undefined) tenantBody[col] = v[field];
  }
  if (v.id_number !== undefined && v.id_type === undefined) tenantBody.id_proof_type = 'other';
  if (v.id_type !== undefined && v.id_number === undefined) delete tenantBody.id_proof_type;
  let tenantOk = tenantBody.name !== undefined && tenantBody.phone !== undefined;
  if (tenantOk) {
    try { parseTenancyBody('tenant', 'create', tenantBody); } catch (e) { err(`tenant: ${reason(e)}`); tenantOk = false; }
  }

  let matched = null;
  if (v.phone) {
    if (state.phones.has(v.phone)) err(`phone is already used in row ${state.phones.get(v.phone)} of this file`);
    const byPhone = ctx.tenantsByPhone.get(v.phone);
    const byRef = v.external_ref ? ctx.tenantsByRef.get(v.external_ref) : null;
    if (v.external_ref && state.refs.has(v.external_ref)) err(`external_ref is already used in row ${state.refs.get(v.external_ref)} of this file`);
    if (byRef && byPhone && byRef.id !== byPhone.id) err('this phone and this external_ref belong to two different tenants');
    matched = byRef || byPhone || null;
    if (matched && matched.status !== 'active') err('this tenant is archived, restore the tenant first');
    if (matched) {
      plan.tenant = 'match';
      warn(mode === 'contacts' ? 'already one of your tenants, nothing will change' : 'already one of your tenants, the tenant is reused and no money of theirs changes');
      if (onExisting === 'update_names' && v.name && lower(matched.name) !== lower(v.name)) warn(`the name will be updated from "${matched.name}"`);
      if (v.external_ref && !matched.external_ref) warn('the external_ref will be added to this tenant');
      if (byRef && matched.phone !== v.phone) warn('matched by external_ref, the phone in the file differs from the saved one and is ignored');
    } else if (v.external_ref && !byRef && state.refs.has(v.external_ref)) { /* error above */ } else {
      plan.tenant = 'create';
    }
  }

  if (mode === 'full') await evaluateFull();

  async function evaluateFull() {
    if (v.unit_name === undefined) return;
    const label = floorLabelOf(v);
    const fKey = lower(label);
    const floor = ctx.floors.get(fKey) || state.newFloors.get(fKey) || null;
    plan.floor = floor ? 'match' : 'create';
    if (!floor) claims.floorKey = fKey;

    const rKey = `${fKey}|${lower(v.unit_name)}`;
    const dbRoom = ctx.rooms.get(rKey) || null;
    const fileRoom = state.newRooms.get(rKey) || null;
    let unit; // { bedBased, basis, category, capacity, labels (Map key->label) | null, baseRent, area, beds [] }
    let newRoomBody = null;

    if (dbRoom || fileRoom) {
      plan.room = 'match';
      if (dbRoom) {
        if (dbRoom.status !== 'active') err('this unit is inactive');
        unit = { id: dbRoom.id, bedBased: isBedBasis(dbRoom.rent_basis), basis: dbRoom.rent_basis, category: dbRoom.unit_category, capacity: dbRoom.capacity, baseRent: dbRoom.base_rent_paise, area: dbRoom.area_sqft, beds: ctx.bedsByRoom.get(dbRoom.id) || [], existing: true, sharing: dbRoom.sharing_type };
      } else {
        unit = { ...fileRoom, existing: false };
      }
      if (v.sharing && unit.sharing && unit.sharing !== 'custom' && v.sharing !== unit.sharing) warn(`sharing ${v.sharing} is ignored, this room already exists as ${unit.sharing}`);
    } else {
      plan.room = 'create';
      let resolved = null;
      if (v.unit_category !== undefined && !UNIT_CATEGORIES.includes(lower(v.unit_category))) err(`unit_type must be one of: ${UNIT_CATEGORIES.join(', ')}`);
      else {
        try {
          resolved = unitRules.resolveForCreate(property.type, { unit_category: v.unit_category ? lower(v.unit_category) : undefined, rent_basis: v.rent_basis ? lower(v.rent_basis) : undefined });
        } catch (e) { err(`unit: ${reason(e)}`); }
      }
      if (resolved) {
        const bedBased = isBedBasis(resolved.rent_basis);
        let capacity = 1;
        let baseRent = v.rent;
        newRoomBody = { name: v.unit_name, unit_category: resolved.unit_category, rent_basis: resolved.rent_basis };
        if (bedBased) {
          if (resolved.rent_basis === 'per_bed') {
            if (v.sharing === undefined) err('sharing is required for a new room, so its beds can be created (single, double, triple or four)');
            else { capacity = rateCard.SHARING_BEDS[v.sharing]; newRoomBody.sharing_type = v.sharing; }
            if (baseRent === undefined && v.sharing) {
              const card = rateCard.RATE_CARD_TYPES.includes(property.type) ? ctx.sharingRents.get(v.sharing) : undefined;
              if (card === undefined) err(`no rent is set for ${v.sharing} sharing: put the rent in the file or set it in Property settings, Rate card`);
              else baseRent = card;
            }
          } else {
            if (v.capacity === undefined) err('capacity is required for a new desk hall');
            else { capacity = v.capacity; newRoomBody.capacity = v.capacity; }
            if (baseRent === undefined) err('rent is required for a new unit');
          }
          if (v.area_sqft !== undefined || v.bhk !== undefined || v.furnishing !== undefined) warn('bhk, area and furnishing are ignored for rooms with beds');
        } else {
          if (baseRent === undefined) err('rent is required for a new unit');
          if (v.area_sqft !== undefined) newRoomBody.area_sqft = v.area_sqft;
          if (v.bhk !== undefined) newRoomBody.bhk = v.bhk;
          if (v.furnishing !== undefined) newRoomBody.furnishing = lower(v.furnishing).replace(/\s+/g, '_');
          if (resolved.rent_basis === 'per_sqft' && !(v.area_sqft > 0)) err('area_sqft is required for per_sqft units');
          if (v.capacity !== undefined) newRoomBody.capacity = v.capacity;
          if (v.gst !== undefined) {
            if (!commercial) warn('gst is only for commercial or mixed use properties and is ignored');
            else if (v.gst === true && !(n(ctx.config.gst_rate_bps) > 0)) err('gst is yes but the property has no GST rate, set it in Property settings first');
            else newRoomBody.gst_override = v.gst;
          }
        }
        if (baseRent !== undefined) newRoomBody.base_rent_paise = baseRent;
        try { parsePropertyBody('room', 'create', newRoomBody); } catch (e) { err(`unit: ${reason(e)}`); }
        unit = { bedBased, basis: resolved.rent_basis, category: resolved.unit_category, capacity, baseRent, area: v.area_sqft, beds: [], existing: false, sharing: v.sharing, body: newRoomBody };
        if (bedBased) {
          const style = v.bed !== undefined && /^\d+$/.test(v.bed) ? 'numeric' : 'alpha';
          unit.style = style;
          unit.labels = new Map(generateBedLabels(capacity, style).map((l) => [bedKey(l), l]));
          unit.claims = new Map();
          plan.new_beds = capacity;
        } else unit.claims = new Map();
        claims.room = { key: rKey, unit };
      }
    }
    if (!unit) return;

    // ---- the bed or the whole unit ----
    let bedRow = null;
    let claimKey = null;
    if (unit.bedBased) {
      if (v.bed === undefined) err('bed is required for a room with beds');
      else {
        const k = bedKey(v.bed);
        claimKey = `${unit.id || rKey}|${k}`;
        if (unit.existing) {
          bedRow = unit.beds.find((b) => bedKey(b.label) === k) || null;
          if (!bedRow) {
            if (unit.beds.length < unit.capacity) { plan.bed = 'create'; } else err(`bed ${v.bed} is not in this room (its beds: ${unit.beds.map((b) => b.label).join(', ')})`);
          } else plan.bed = 'match';
        } else if (!unit.labels.has(k)) err(`bed ${v.bed} is not one of this room's beds (${[...unit.labels.values()].join(', ')})`);
        else plan.bed = 'new_room';
        if (state.claims.has(claimKey)) err(`this bed is already used by row ${state.claims.get(claimKey)} of this file`);
        else claims.bedClaim = claimKey;
        if (bedRow) {
          const open = ctx.openByBed.get(bedRow.id);
          if (open) {
            if (matched && open.tenant_id === matched.id) { plan.tenancy = 'match'; warn('this tenant already has this bed, nothing will change'); } else err('this bed already has an open tenancy');
          }
        }
      }
    } else {
      claimKey = `${unit.id || rKey}|whole`;
      if (v.bed !== undefined) err('this unit has no beds, leave bed empty');
      if (state.claims.has(claimKey)) err(`this unit is already used by row ${state.claims.get(claimKey)} of this file`);
      else claims.bedClaim = claimKey;
      if (unit.id) {
        const open = ctx.openByRoom.get(unit.id);
        if (open) {
          if (matched && open.tenant_id === matched.id) { plan.tenancy = 'match'; warn('this tenant already has this unit, nothing will change'); } else err('this unit already has an open tenancy');
        }
      }
    }

    // ---- the tenancy ----
    if (v.start_date !== undefined) {
      if (v.start_date < EARLIEST || v.start_date > ist.addDays(today, 366)) err('start_date is outside the allowed range');
      else if (lastDayWarning(v.start_date, today)) warn('start_date is in the past, catch-up rent bills will be created from that month');
    }
    const tenancyBody = { tenant_id: PLACEHOLDER, room_id: PLACEHOLDER };
    if (v.start_date !== undefined) tenancyBody.start_date = v.start_date;
    // An explicit rent overrides the unit's rent for this tenancy only. A new unit takes the file's rent as its own rent instead.
    const explicit = unit.existing || !unit.body ? (v.rent !== undefined ? v.rent : v.bed_rent) : undefined;
    if (explicit !== undefined) tenancyBody.rent_paise = explicit;
    if (v.due_day !== undefined) tenancyBody.due_day = v.due_day;
    if (v.deposit_expected !== undefined) tenancyBody.deposit_expected_paise = v.deposit_expected;
    if (v.start_date !== undefined) {
      try { parseTenancyBody('tenancy', 'create', tenancyBody); } catch (e) { err(`tenancy: ${reason(e)}`); }
    }

    let resolvedRent = null;
    try {
      if (unit.bedBased) resolvedRent = effectiveBedRentPaise(bedRow, { base_rent_paise: unit.baseRent });
      else if (unit.baseRent !== undefined && unit.baseRent !== null) resolvedRent = monthlyRentPaise({ rent_basis: unit.basis, base_rent_paise: unit.baseRent, area_sqft: unit.area });
    } catch (_e) { resolvedRent = null; }
    if (explicit !== undefined && resolvedRent && explicit > MAX_MULTIPLE * resolvedRent) warn(`rent looks like a typo, it is more than ${MAX_MULTIPLE} times the rent of this unit`);
    if (plan.tenancy !== 'match') {
      plan.tenancy = 'create';
      const rentForCard = explicit !== undefined ? explicit : (resolvedRent || (unit.body ? v.rent : 0));
      const card = await cardFor(ctx, ownerAccountId, property, unit.bedBased, rentForCard);
      if (v.due_day === undefined && (card.due_day === null || card.due_day === undefined)) err('due_day is required: put it in the file or set a suggested due day in Property settings, Rate card');
      if (resolvedRent === null && explicit === undefined && !unit.body) err('the rent of this unit can not be worked out, put rent in the file');
    } else if (v.deposit_held !== undefined || v.opening_due !== undefined) {
      warn('opening balances are ignored, the tenancy already exists');
    }
    if ((v.deposit_held || 0) < 0 || (v.opening_due || 0) < 0) err('opening amounts can not be negative');
  }

  const hasError = messages.some((m) => m.level === 'error');
  const hasWarning = messages.some((m) => m.level === 'warning');
  if (!hasError) {
    if (v.phone) state.phones.set(v.phone, rowNumber);
    if (v.external_ref) state.refs.set(v.external_ref, rowNumber);
    if (claims.floorKey) state.newFloors.set(claims.floorKey, { label: floorLabelOf(v) });
    if (claims.room) state.newRooms.set(claims.room.key, claims.room.unit);
    if (claims.bedClaim) state.claims.set(claims.bedClaim, rowNumber);
  } else if (v.phone && !state.phones.has(v.phone)) {
    state.phones.set(v.phone, rowNumber);
  }
  return { mapped: v, messages, plan: hasError ? { ...plan, blocked: true } : plan, status: hasError ? 'error' : hasWarning ? 'warning' : 'ok', tenantBody, matched: matched ? { public_id: matched.public_id } : null };
}

function summarise(results, mode) {
  const s = {
    rows: results.length, ok: 0, warning: 0, error: 0,
    will_create: { floors: 0, rooms: 0, beds: 0, tenants: 0, tenancies: 0 },
    will_match: { floors: 0, rooms: 0, beds: 0, tenants: 0, tenancies: 0 },
  };
  for (const r of results) {
    s[r.status] += 1;
    if (r.status === 'error') continue;
    const p = r.plan;
    const bump = (what, key) => { if (p[key] === 'create') s.will_create[what] += 1; else if (p[key] === 'match') s.will_match[what] += 1; };
    bump('floors', 'floor'); bump('rooms', 'room'); bump('beds', 'bed'); bump('tenants', 'tenant'); bump('tenancies', 'tenancy');
    if (p.room === 'create') s.will_create.beds += p.new_beds || 0;
  }
  // A created bed row is counted once: the beds a new room brings are in new_beds, the "create" plan of one bed is a bed of an existing room.
  s.mode = mode;
  return s;
}

async function evaluateBatch(ownerAccountId, property, batch, rawRows) {
  const mode = batch.mode;
  const mapping = batch.mapping_json;
  const mappedRows = rawRows.map((r) => mapRow(r.raw_json, mapping, mode));
  const ctx = await loadContext(ownerAccountId, property, mappedRows);
  const state = { phones: new Map(), refs: new Map(), newFloors: new Map(), newRooms: new Map(), claims: new Map() };
  const today = ist.todayIST();
  const results = [];
  for (let i = 0; i < rawRows.length; i += 1) {
    results.push({ row: rawRows[i], ...(await evaluateRow(ownerAccountId, property, ctx, state, mode, batch.on_existing, rawRows[i].row_number, mappedRows[i], today)) });
  }
  return { results, summary: summarise(results, mode) };
}

module.exports = { evaluateBatch, mapRow, bedKey, floorLabelOf, lower };
