'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('./errors');
const { parseBody, checkConfig, FIELD_MAPS, WHOLE_UNIT_DETAIL_FIELDS, FLAT_MAX_OCCUPANTS } = require('./properties.validate');
const unitRules = require('./unitRules');
const { isBedBasis, monthlyRentPaise } = require('../../utils/rentBasis');
const { UUID } = require('../../middleware/requestId');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const tenancyHooks = require('./tenancyHooks');
const { effectiveBedRentPaise } = require('../../utils/rent');
const { buildOccupancy, buildDashboardOccupancy } = require('../../utils/occupancy');
const {
  propertyRepo, buildingRepo, floorRepo, meterGroupRepo, roomRepo, bedRepo, propertyConfigRepo,
  CONFIG_COLUMNS, ROOM_WITH_PROPERTY_SELECT,
  countBuildingsForProperty, findFirstOtherBuilding,
  getPropertyStructure, findConfigByPropertyId, listPropertiesWithConfig, countsByProperty, dashboardRows, listUnitKindsForProperty, propertyPublicIdOf,
  hasTenancyHistory, lockRoomsBelow,
} = require('./properties.repo');
const reports = require('../tenancy/reports.service');
const rateCard = require('../ratecard/ratecard.service');
const today = require('../../utils/ist').todayIST;
const planLimits = require('../account/planLimits');

const PROPERTY_FIELDS = ['name', 'type', 'gender_policy', 'address_line', 'area', 'city', 'state', 'pincode', 'latitude', 'longitude', 'description', 'amenities', 'status'];
const DECIMAL_FIELDS = ['latitude', 'longitude'];
const ROOM_FIELDS = ['name', 'sharing_type', 'capacity', 'base_rent_paise', 'status', 'unit_category', 'rent_basis', 'bhk', 'area_sqft', 'furnishing', 'gst_override', 'gst_rate_bps_override'];
const CONFIG_BOOLEANS = ['gst_enabled', 'escalation_enabled', 'proration_enabled', 'late_fee_enabled'];

// The property a row belongs to, for the audit trail. A failed lookup never fails the request: the row just has no property.
async function propOf(ownerAccountId, kind, internalId, db = pool) {
  try {
    return await propertyPublicIdOf(ownerAccountId, kind, internalId, db);
  } catch (_err) {
    return null;
  }
}

function updatedSummary(kind, label, changes) {
  return `Updated ${kind} ${audit.quote(label)}: ${Object.keys(changes).join(', ')}`;
}

// Tenancy history is never deleted, so anything that has had a tenant can not be deleted either. The owner sets it to inactive instead.
function historyError(kind) {
  // Only a property and a unit can be set to inactive. A building or floor has no such switch, so its units are the thing to hide.
  const advice = kind === 'bed' ? '' : kind === 'building' || kind === 'floor' ? ', set its units to inactive instead' : ', set it to inactive instead';
  return propError(409, `this ${kind} has tenancy history and can not be deleted${advice}`);
}

function openTenancies(n) {
  return `${n} open ${n === 1 ? 'tenancy' : 'tenancies'}`;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

async function roomNameOf(ownerAccountId, roomInternalId, db = pool) {
  const [[row]] = await db.query('SELECT `name` FROM `room` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [roomInternalId, ownerAccountId]);
  return row ? row.name : null;
}

function isoDate(d) {
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString();
}

function serializeProperty(row) {
  return {
    public_id:      row.public_id,
    name:           row.name,
    type:           row.type,
    gender_policy:  row.gender_policy,
    address_line:   row.address_line || null,
    area:           row.area || null,
    city:           row.city || null,
    state:          row.state || null,
    pincode:        row.pincode || null,
    latitude:       row.latitude != null ? Number(row.latitude) : null,
    longitude:      row.longitude != null ? Number(row.longitude) : null,
    description:    row.description || null,
    amenities:      row.amenities || null,
    status:         row.status,
    allowed_units:  unitRules.allowedUnits(row.type),
    created_at:     isoDate(row.created_at),
    updated_at:     isoDate(row.updated_at),
  };
}

function serializeConfig(row) {
  return {
    unit_label:              row.unit_label || null,
    unit_label_plural:       row.unit_label_plural || null,
    upi_vpa:                 row.upi_vpa || null,
    upi_payee_name:          row.upi_payee_name || null,
    gst_enabled:             Number(row.gst_enabled) === 1,
    gst_rate_bps:            row.gst_rate_bps,
    escalation_enabled:      Number(row.escalation_enabled) === 1,
    escalation_pct_bps:      row.escalation_pct_bps,
    escalation_cycle_months: row.escalation_cycle_months,
    proration_enabled:       Number(row.proration_enabled) === 1,
    deposit_mode:            row.deposit_mode || null,
    deposit_months:          row.deposit_months != null ? Number(row.deposit_months) : null,
    deposit_fixed_paise:     row.deposit_fixed_paise != null ? Number(row.deposit_fixed_paise) : null,
    due_day_default:         row.due_day_default != null ? Number(row.due_day_default) : null,
    late_fee_enabled:        Number(row.late_fee_enabled) === 1,
    late_fee_paise_per_day:  Number(row.late_fee_paise_per_day || 0),
    late_fee_grace_days:     Number(row.late_fee_grace_days || 0),
    updated_at:              isoDate(row.updated_at),
  };
}

// Start values for a new property, the same for every property type. Nothing that touches money switches on by itself:
// GST and the yearly rent increase start off and the host turns them on. Day based part months (proration) starts on.
function defaultConfig() {
  return {
    unit_label: null, unit_label_plural: null, upi_vpa: null, upi_payee_name: null,
    gst_enabled: 0, gst_rate_bps: 0,
    escalation_enabled: 0, escalation_pct_bps: 0, escalation_cycle_months: 12, proration_enabled: 1,
    // The rate card starts empty: no deposit rule, no suggested due day, no late fee.
    deposit_mode: null, deposit_months: null, deposit_fixed_paise: null, due_day_default: null,
    late_fee_enabled: 0, late_fee_paise_per_day: 0, late_fee_grace_days: 0,
  };
}

function configColumns(values) {
  const out = {};
  for (const [k, v] of Object.entries(values)) out[k] = CONFIG_BOOLEANS.includes(k) && typeof v === 'boolean' ? (v ? 1 : 0) : v;
  return out;
}

// The config row of a property. Rows created before this feature, or by a raw SQL seed, are filled in on first use.
async function ensureConfig(ownerAccountId, propertyRow, db = pool) {
  const found = await findConfigByPropertyId(ownerAccountId, propertyRow.id, db);
  if (found) return found;
  try {
    return await propertyConfigRepo.create(ownerAccountId, { property_id: propertyRow.id, ...defaultConfig() }, db);
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    return findConfigByPropertyId(ownerAccountId, propertyRow.id, db);
  }
}

// GST of a unit: its own override when set, otherwise the property default. Reads the joined pc_* columns of a room row.
function resolveGst(row) {
  const propertyRate = Number(row.pc_gst_rate_bps || 0);
  if (row.gst_override !== null && row.gst_override !== undefined) {
    const on = Number(row.gst_override) === 1;
    const rate = on ? (row.gst_rate_bps_override !== null && row.gst_rate_bps_override !== undefined ? row.gst_rate_bps_override : propertyRate) : 0;
    return { enabled: on, rate_bps: rate, source: 'unit' };
  }
  const on = Number(row.pc_gst_enabled || 0) === 1;
  return { enabled: on, rate_bps: on ? propertyRate : 0, source: 'property' };
}

function serializeBuilding(row) {
  return {
    public_id:  row.public_id,
    name:       row.name,
    is_default: row.is_default === 1 || row.is_default === true,
    created_at: isoDate(row.created_at),
  };
}

function serializeFloor(row) {
  return {
    public_id:  row.public_id,
    label:      row.label,
    sort_order: row.sort_order,
    created_at: isoDate(row.created_at),
  };
}

function serializeMeterGroup(row) {
  return {
    public_id:     row.public_id,
    name:          row.name,
    meter_number:  row.meter_number || null,
    split_method:  row.split_method,
    created_at:    isoDate(row.created_at),
  };
}

// A stored row can never overflow (writes are checked), but a read must never crash because of one.
function safeMonthlyRent(row) {
  try { return monthlyRentPaise(row); } catch (_err) { return null; }
}

function serializeRoom(row) {
  return {
    public_id:              row.public_id,
    name:                   row.name,
    sharing_type:           row.sharing_type,
    capacity:               row.capacity,
    base_rent_paise:        row.base_rent_paise,
    status:                 row.status,
    unit_category:          row.unit_category,
    rent_basis:             row.rent_basis,
    monthly_rent_paise:     safeMonthlyRent(row),
    bhk:                    row.bhk || null,
    area_sqft:              row.area_sqft != null ? row.area_sqft : null,
    furnishing:             row.furnishing || null,
    gst:                    resolveGst(row),
    meter_group_public_id:  row.meter_group_public_id || null,
    created_at:             isoDate(row.created_at),
  };
}

// rent_paise is the bed's own override (null means the room rent). effective_rent_paise is what the bed really costs.
function serializeBed(row, roomRow) {
  return {
    public_id:  row.public_id,
    label:      row.label,
    status:     row.status,
    rent_paise: row.rent_paise != null ? Number(row.rent_paise) : null,
    effective_rent_paise: effectiveBedRentPaise(row, roomRow),
    created_at: isoDate(row.created_at),
  };
}

function generateBedLabels(capacity, style) {
  if (style === 'numeric' || capacity > 26) {
    return Array.from({ length: capacity }, (_, i) => String(i + 1));
  }
  return Array.from({ length: capacity }, (_, i) => String.fromCharCode(65 + i));
}

async function propertyTypeForFloor(ownerAccountId, floorInternalId, db) {
  const [[row]] = await db.query(
    `SELECT p.type AS type
       FROM \`floor\` f
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
       JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
      WHERE f.id = ? AND f.owner_account_id = ?
      LIMIT 1`,
    [floorInternalId, ownerAccountId]
  );
  return row ? row.type : null;
}

async function propertyIdForFloor(ownerAccountId, floorInternalId, db) {
  const [[row]] = await db.query(
    `SELECT b.property_id AS property_id
       FROM \`floor\` f
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE f.id = ? AND f.owner_account_id = ?
      LIMIT 1`,
    [floorInternalId, ownerAccountId]
  );
  return row ? row.property_id : null;
}

// Beds exist only on bed based units (per_bed, per_desk). These details belong to whole units.
function wholeUnitFieldNotAllowed(basis, name) {
  return propError(400, `field not allowed for ${basis} rooms: ${name}`);
}

function wholeUnitCapacityError(category) {
  return propError(400, `capacity must be an integer between 1 and ${FLAT_MAX_OCCUPANTS} for ${category === 'flat' ? 'a flat' : 'this unit'}`);
}

function noBedsError(category) {
  return propError(409, category === 'flat' ? 'a flat has no beds' : 'this unit has no beds');
}

// per_sqft needs the area, and the monthly rent (rate times area) has to fit a safe integer.
function checkSqftAndRent(basis, baseRentPaise, areaSqft) {
  if (basis === 'per_sqft' && !(Number.isInteger(areaSqft) && areaSqft > 0)) {
    throw propError(400, 'area_sqft is required for per_sqft units');
  }
  try {
    monthlyRentPaise({ rent_basis: basis, base_rent_paise: baseRentPaise, area_sqft: areaSqft });
  } catch (_err) {
    throw propError(400, 'monthly rent is too large');
  }
}

// GST override rules, the same ones the CHECK constraint on room enforces. Returns the columns to store.
// override: true, false or null (inherit). rate: 1 to 2800 or null. propertyRateBps: the property default.
function resolveGstColumns(override, rate, propertyRateBps) {
  if (override !== true) {
    if (rate !== null && rate !== undefined) throw propError(400, 'gst_rate_bps_override needs gst_override true');
    return { gst_override: override === false ? 0 : null, gst_rate_bps_override: null };
  }
  const effective = rate !== null && rate !== undefined ? rate : propertyRateBps;
  if (!(effective > 0)) throw propError(400, 'gst_rate_bps_override is required because the property has no GST rate');
  return { gst_override: 1, gst_rate_bps_override: rate !== undefined ? rate : null };
}

async function resolveRoomWithMeterGroup(ownerAccountId, roomPublicId, db = pool) {
  const [[row]] = await db.query(
    `${ROOM_WITH_PROPERTY_SELECT}
     WHERE r.public_id = ? AND r.owner_account_id = ? LIMIT 1`,
    [roomPublicId, ownerAccountId]
  );
  return row || null;
}

async function listRoomsWithMeterGroup(ownerAccountId, floorId) {
  const [rows] = await pool.query(
    `${ROOM_WITH_PROPERTY_SELECT}
     WHERE r.floor_id = ? AND r.owner_account_id = ?
     ORDER BY r.name ASC`,
    [floorId, ownerAccountId]
  );
  return require('../../utils/naturalSort').sortNatural(rows, 'name');
}

// A meter group is usable by a room only when it belongs to the same account AND the same property as the room's floor.
// Anything else looks like "not found" so another account's ids are never confirmed.
async function resolveMeterGroupForFloor(ownerAccountId, meterGroupPublicId, floorInternalId, db) {
  const [[mg]] = await db.query(
    `SELECT mg.id
       FROM \`meter_group\` mg
       JOIN \`building\` b ON b.property_id = mg.property_id AND b.owner_account_id = mg.owner_account_id
       JOIN \`floor\` f    ON f.building_id = b.id AND f.owner_account_id = b.owner_account_id
      WHERE mg.public_id = ? AND mg.owner_account_id = ? AND f.id = ?
      LIMIT 1`,
    [meterGroupPublicId, ownerAccountId, floorInternalId]
  );
  if (!mg) throw propError(404, 'meter group not found');
  return mg.id;
}

// Turns parsed property fields into column values. Amenities are stored as JSON text on create and update alike.
function propertyColumns(parsed, { withDefaults }) {
  const out = { ...parsed };
  if (withDefaults) {
    out.gender_policy = out.gender_policy != null ? out.gender_policy : 'any';
    out.status        = out.status        != null ? out.status        : 'active';
  }
  if ('amenities' in out) {
    out.amenities = out.amenities === null ? null : JSON.stringify(out.amenities);
  }
  return out;
}

// Properties

async function createProperty(ownerAccountId, body, ctx) {
  const { config: configInput, ...data } = parseBody('property', 'create', body);
  // UPI details redirect rent money, so only the owner may set them. Staff can still create a property with the defaults.
  if (configInput !== undefined && ctx && ctx.actorRole === 'staff') throw propError(403, 'only the owner can set property configuration');
  const configValues = { ...defaultConfig(), ...(configInput || {}) };
  checkConfig(configValues);
  try {
    return await withTransaction(async (conn) => {
      await planLimits.assertCanAdd(conn, ownerAccountId, 1);
      const propRow = await propertyRepo.create(ownerAccountId, propertyColumns(data, { withDefaults: true }), conn);
      const bldRow = await buildingRepo.create(
        ownerAccountId,
        { property_id: propRow.id, name: 'Main Building', is_default: 1 },
        conn
      );
      const configRow = await propertyConfigRepo.create(ownerAccountId, { property_id: propRow.id, ...configColumns(configValues) }, conn);
      const changes = audit.createdFields(propRow, PROPERTY_FIELDS, { numeric: DECIMAL_FIELDS });
      for (const [field, change] of Object.entries(audit.createdFields(configRow, CONFIG_COLUMNS))) {
        // Only settings that differ from the empty defaults are listed, so a plain create stays short.
        if (change.to !== null && change.to !== 0 && change.to !== 12 && !(field === 'proration_enabled' && change.to === 1)) changes[`config.${field}`] = change;
      }
      await audit.record(ctx, {
        action: ACTIONS.PROPERTY_CREATE,
        entityType: 'property',
        entityPublicId: propRow.public_id,
        propertyPublicId: propRow.public_id,
        summary: `Created property ${audit.quote(propRow.name)} with its Main Building`,
        changes,
      }, conn);
      return { property: serializeProperty(propRow), config: serializeConfig(configRow), default_building: serializeBuilding(bldRow) };
    });
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'property name already exists');
    throw err;
  }
}

async function listProperties(ownerAccountId) {
  const [rows, counts] = await Promise.all([listPropertiesWithConfig(ownerAccountId), countsByProperty(ownerAccountId)]);
  return rows.map((row) => ({
    ...serializeProperty(row),
    unit_label:        row.unit_label || null,
    unit_label_plural: row.unit_label_plural || null,
    counts:            counts[row.id] || { units: 0, beds: 0 },
  }));
}

async function getConfig(ownerAccountId, propertyPublicId) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  const row = await ensureConfig(ownerAccountId, property);
  return { config: serializeConfig(row), allowed_units: unitRules.allowedUnits(property.type) };
}

// Changing the config never touches existing units, tenancies or charges. The PATCH is owner only (routes).
async function updateConfig(ownerAccountId, propertyPublicId, body, ctx) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  const data = parseBody('config', 'update', body);
  const existing = await ensureConfig(ownerAccountId, property);
  const merged = { ...existing, ...data };
  checkConfig({
    gst_enabled: Number(merged.gst_enabled) === 1 || merged.gst_enabled === true,
    gst_rate_bps: merged.gst_rate_bps,
    escalation_enabled: Number(merged.escalation_enabled) === 1 || merged.escalation_enabled === true,
    escalation_pct_bps: merged.escalation_pct_bps,
    deposit_mode: merged.deposit_mode || null,
    deposit_months: merged.deposit_months,
    deposit_fixed_paise: merged.deposit_fixed_paise,
    late_fee_enabled: Number(merged.late_fee_enabled) === 1 || merged.late_fee_enabled === true,
    late_fee_paise_per_day: Number(merged.late_fee_paise_per_day || 0),
  });
  await propertyConfigRepo.updateByPublicId(ownerAccountId, existing.public_id, configColumns(data));
  const updated = await findConfigByPropertyId(ownerAccountId, property.id);
  const changes = audit.diffFields(existing, updated, Object.keys(data));
  if (audit.hasChanges(changes)) {
    await audit.record(ctx, {
      action: ACTIONS.PROPERTY_CONFIG_UPDATE, entityType: 'property_config', entityPublicId: propertyPublicId, propertyPublicId,
      summary: `Updated settings of property ${audit.quote(property.name)}: ${Object.keys(changes).join(', ')}`, changes,
    });
  }
  return { config: serializeConfig(updated), allowed_units: unitRules.allowedUnits(property.type) };
}

async function getProperty(ownerAccountId, publicId) {
  const row = await propertyRepo.findByPublicId(ownerAccountId, publicId);
  if (!row) throw propError(404, 'property not found');
  return serializeProperty(row);
}

async function updateProperty(ownerAccountId, publicId, body, ctx) {
  const existing = await propertyRepo.findByPublicId(ownerAccountId, publicId);
  if (!existing) throw propError(404, 'property not found');
  const data = parseBody('property', 'update', body);
  if (data.type !== undefined && data.type !== existing.type) {
    // A type change must not leave units behind that the new type does not allow.
    const kinds = await listUnitKindsForProperty(ownerAccountId, existing.id);
    if (unitRules.violatingUnits(data.type, kinds).length > 0) {
      throw propError(409, `this property has units that are not allowed for type ${data.type}, remove or change them first`);
    }
  }
  const hidingIt = data.status === 'inactive' && existing.status !== 'inactive';
  try {
    if (hidingIt) {
      // Hiding a property with live tenancies would hide rent that is still being charged. The rooms are locked first, the same
      // lock a new tenancy takes, so one can not start between the count and the change.
      await withTransaction(async (conn) => {
        await conn.query('SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [existing.id, ownerAccountId]);
        await lockRoomsBelow(ownerAccountId, 'property', existing.id, conn);
        const [[open]] = await conn.query("SELECT COUNT(*) AS n FROM `tenancy` WHERE `owner_account_id` = ? AND `property_id` = ? AND `status` = 'active'", [ownerAccountId, existing.id]);
        if (Number(open.n) > 0) throw propError(409, `this property has ${openTenancies(Number(open.n))}, end ${Number(open.n) === 1 ? 'it' : 'them'} before marking the property inactive`);
        await propertyRepo.updateByPublicId(ownerAccountId, publicId, propertyColumns(data, { withDefaults: false }), conn);
      });
    } else {
      await propertyRepo.updateByPublicId(ownerAccountId, publicId, propertyColumns(data, { withDefaults: false }));
    }
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'property name already exists');
    throw err;
  }
  const updated = await propertyRepo.findByPublicId(ownerAccountId, publicId);
  const changes = audit.diffFields(existing, updated, Object.keys(data), { numeric: DECIMAL_FIELDS });
  if (audit.hasChanges(changes)) {
    await audit.record(ctx, {
      action: ACTIONS.PROPERTY_UPDATE, entityType: 'property', entityPublicId: publicId, propertyPublicId: publicId,
      summary: updatedSummary('property', updated.name, changes), changes,
    });
  }
  return serializeProperty(updated);
}

async function deleteProperty(ownerAccountId, publicId, ctx) {
  const first = await propertyRepo.findByPublicId(ownerAccountId, publicId);
  if (!first) throw propError(404, 'property not found');
  await withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [first.id, ownerAccountId]);
    await lockRoomsBelow(ownerAccountId, 'property', first.id, conn);
    if (await hasTenancyHistory(ownerAccountId, 'property', first.id, conn)) throw historyError('property');
    await propertyRepo.deleteByPublicId(ownerAccountId, publicId, conn);
    await audit.record(ctx, {
      action: ACTIONS.PROPERTY_DELETE, entityType: 'property', entityPublicId: publicId, propertyPublicId: publicId,
      summary: `Deleted property ${audit.quote(first.name)} and everything inside it`,
      changes: audit.removedFields(first, ['name']),
    }, conn);
  });
}

// Buildings

async function createBuilding(ownerAccountId, propertyPublicId, body, ctx) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  const data = parseBody('building', 'create', body);
  try {
    const row = await buildingRepo.create(ownerAccountId, { property_id: property.id, name: data.name, is_default: 0 });
    await audit.record(ctx, {
      action: ACTIONS.BUILDING_CREATE, entityType: 'building', entityPublicId: row.public_id, propertyPublicId: property.public_id,
      summary: `Added building ${audit.quote(row.name)} to property ${audit.quote(property.name)}`,
      changes: audit.createdFields(row, ['name']),
    });
    return serializeBuilding(row);
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'building name already exists on this property');
    throw err;
  }
}

async function listBuildings(ownerAccountId, propertyPublicId) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  const rows = await buildingRepo.listBy(ownerAccountId, 'property_id', property.id, 'is_default DESC, id ASC');
  return rows.map(serializeBuilding);
}

async function updateBuilding(ownerAccountId, buildingPublicId, body, ctx) {
  const existing = await buildingRepo.findByPublicId(ownerAccountId, buildingPublicId);
  if (!existing) throw propError(404, 'building not found');
  const data = parseBody('building', 'update', body);
  try {
    await buildingRepo.updateByPublicId(ownerAccountId, buildingPublicId, data);
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'building name already exists on this property');
    throw err;
  }
  const updated = await buildingRepo.findByPublicId(ownerAccountId, buildingPublicId);
  const changes = audit.diffFields(existing, updated, Object.keys(data));
  if (audit.hasChanges(changes)) {
    await audit.record(ctx, {
      action: ACTIONS.BUILDING_UPDATE, entityType: 'building', entityPublicId: buildingPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'property', existing.property_id),
      summary: `Renamed building ${audit.quote(existing.name)} to ${audit.quote(updated.name)}`, changes,
    });
  }
  return serializeBuilding(updated);
}

async function deleteBuilding(ownerAccountId, buildingPublicId, ctx) {
  const first = await buildingRepo.findByPublicId(ownerAccountId, buildingPublicId);
  if (!first) throw propError(404, 'building not found');

  await withTransaction(async (conn) => {
    // Lock the property row so two deletes on the same property run one after the other.
    await conn.query(
      'SELECT `id` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE',
      [first.property_id, ownerAccountId]
    );

    const building = await buildingRepo.findByPublicId(ownerAccountId, buildingPublicId, conn);
    if (!building) throw propError(404, 'building not found');

    const count = await countBuildingsForProperty(ownerAccountId, building.property_id, conn);
    if (count <= 1) throw propError(409, 'a property must keep at least one building');

    await lockRoomsBelow(ownerAccountId, 'building', building.id, conn);
    if (await hasTenancyHistory(ownerAccountId, 'building', building.id, conn)) throw historyError('building');

    let promoted = null;
    if (building.is_default) {
      const other = await findFirstOtherBuilding(ownerAccountId, building.property_id, buildingPublicId, conn);
      if (other) {
        await conn.query(
          'UPDATE `building` SET `is_default` = 1 WHERE `id` = ? AND `owner_account_id` = ?',
          [other.id, ownerAccountId]
        );
        promoted = other;
      }
    }

    await buildingRepo.deleteByPublicId(ownerAccountId, buildingPublicId, conn);

    await audit.record(ctx, {
      action: ACTIONS.BUILDING_DELETE, entityType: 'building', entityPublicId: buildingPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'property', building.property_id, conn),
      summary: `Deleted building ${audit.quote(building.name)} and everything inside it`
        + (promoted ? `. ${audit.quote(promoted.name)} is now the default building` : ''),
      changes: audit.removedFields(building, ['name']),
    }, conn);
  });
}

// Floors

async function createFloor(ownerAccountId, buildingPublicId, body, ctx) {
  const building = await buildingRepo.findByPublicId(ownerAccountId, buildingPublicId);
  if (!building) throw propError(404, 'building not found');
  const data = parseBody('floor', 'create', body);
  try {
    const row = await floorRepo.create(ownerAccountId, {
      building_id: building.id,
      label:       data.label,
      sort_order:  data.sort_order != null ? data.sort_order : 0,
    });
    await audit.record(ctx, {
      action: ACTIONS.FLOOR_CREATE, entityType: 'floor', entityPublicId: row.public_id,
      propertyPublicId: await propOf(ownerAccountId, 'property', building.property_id),
      summary: `Added floor ${audit.quote(row.label)} to building ${audit.quote(building.name)}`,
      changes: audit.createdFields(row, ['label', 'sort_order']),
    });
    return serializeFloor(row);
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'floor label already exists on this building');
    throw err;
  }
}

async function listFloors(ownerAccountId, buildingPublicId) {
  const building = await buildingRepo.findByPublicId(ownerAccountId, buildingPublicId);
  if (!building) throw propError(404, 'building not found');
  const rows = await floorRepo.listBy(ownerAccountId, 'building_id', building.id, 'sort_order ASC, id ASC');
  return rows.map(serializeFloor);
}

async function updateFloor(ownerAccountId, floorPublicId, body, ctx) {
  const existing = await floorRepo.findByPublicId(ownerAccountId, floorPublicId);
  if (!existing) throw propError(404, 'floor not found');
  const data = parseBody('floor', 'update', body);
  try {
    await floorRepo.updateByPublicId(ownerAccountId, floorPublicId, data);
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'floor label already exists on this building');
    throw err;
  }
  const updated = await floorRepo.findByPublicId(ownerAccountId, floorPublicId);
  const changes = audit.diffFields(existing, updated, Object.keys(data));
  if (audit.hasChanges(changes)) {
    await audit.record(ctx, {
      action: ACTIONS.FLOOR_UPDATE, entityType: 'floor', entityPublicId: floorPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'building', existing.building_id),
      summary: updatedSummary('floor', updated.label, changes), changes,
    });
  }
  return serializeFloor(updated);
}

async function deleteFloor(ownerAccountId, floorPublicId, ctx) {
  const existing = await floorRepo.findByPublicId(ownerAccountId, floorPublicId);
  if (!existing) throw propError(404, 'floor not found');
  await withTransaction(async (conn) => {
    await lockRoomsBelow(ownerAccountId, 'floor', existing.id, conn);
    if (await hasTenancyHistory(ownerAccountId, 'floor', existing.id, conn)) throw historyError('floor');
    await floorRepo.deleteByPublicId(ownerAccountId, floorPublicId, conn);
    await audit.record(ctx, {
      action: ACTIONS.FLOOR_DELETE, entityType: 'floor', entityPublicId: floorPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'building', existing.building_id, conn),
      summary: `Deleted floor ${audit.quote(existing.label)} and everything on it`,
      changes: audit.removedFields(existing, ['label']),
    }, conn);
  });
}

// Meter groups

async function createMeterGroup(ownerAccountId, propertyPublicId, body, ctx) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  const data = parseBody('meterGroup', 'create', body);
  try {
    const row = await meterGroupRepo.create(ownerAccountId, {
      property_id:   property.id,
      name:          data.name,
      meter_number:  data.meter_number || null,
      split_method:  data.split_method || 'equal',
    });
    await audit.record(ctx, {
      action: ACTIONS.METER_GROUP_CREATE, entityType: 'meter_group', entityPublicId: row.public_id, propertyPublicId: property.public_id,
      summary: `Added meter group ${audit.quote(row.name)} to property ${audit.quote(property.name)}`,
      changes: audit.createdFields(row, ['name', 'meter_number', 'split_method']),
    });
    return serializeMeterGroup(row);
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'meter group name already exists on this property');
    throw err;
  }
}

async function listMeterGroups(ownerAccountId, propertyPublicId) {
  const property = await propertyRepo.findByPublicId(ownerAccountId, propertyPublicId);
  if (!property) throw propError(404, 'property not found');
  const rows = await meterGroupRepo.listBy(ownerAccountId, 'property_id', property.id, 'name ASC');
  return rows.map(serializeMeterGroup);
}

async function updateMeterGroup(ownerAccountId, meterGroupPublicId, body, ctx) {
  const existing = await meterGroupRepo.findByPublicId(ownerAccountId, meterGroupPublicId);
  if (!existing) throw propError(404, 'meter group not found');
  const data = parseBody('meterGroup', 'update', body);
  try {
    await meterGroupRepo.updateByPublicId(ownerAccountId, meterGroupPublicId, data);
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'meter group name already exists on this property');
    throw err;
  }
  const updated = await meterGroupRepo.findByPublicId(ownerAccountId, meterGroupPublicId);
  const changes = audit.diffFields(existing, updated, Object.keys(data));
  if (audit.hasChanges(changes)) {
    await audit.record(ctx, {
      action: ACTIONS.METER_GROUP_UPDATE, entityType: 'meter_group', entityPublicId: meterGroupPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'property', existing.property_id),
      summary: updatedSummary('meter group', updated.name, changes), changes,
    });
  }
  return serializeMeterGroup(updated);
}

async function deleteMeterGroup(ownerAccountId, meterGroupPublicId, ctx) {
  const existing = await meterGroupRepo.findByPublicId(ownerAccountId, meterGroupPublicId);
  if (!existing) throw propError(404, 'meter group not found');
  await meterGroupRepo.deleteByPublicId(ownerAccountId, meterGroupPublicId);
  await audit.record(ctx, {
    action: ACTIONS.METER_GROUP_DELETE, entityType: 'meter_group', entityPublicId: meterGroupPublicId,
    propertyPublicId: await propOf(ownerAccountId, 'property', existing.property_id),
    summary: `Deleted meter group ${audit.quote(existing.name)}`,
    changes: audit.removedFields(existing, ['name']),
  });
}

// Rooms

async function createRoom(ownerAccountId, floorPublicId, body, ctx) {
  const floor = await floorRepo.findByPublicId(ownerAccountId, floorPublicId);
  if (!floor) throw propError(404, 'floor not found');

  const data = parseBody('room', 'create', body);

  // The room and all of its beds are written together. A failure leaves nothing behind.
  return withTransaction(async (conn) => {
    // Category and basis come from the property type table (unitRules): defaults are filled in, anything else is a 400.
    const propertyType = await propertyTypeForFloor(ownerAccountId, floor.id, conn);
    const { unit_category: category, rent_basis: basis } = unitRules.resolveForCreate(propertyType, data);
    const bedBased = isBedBasis(basis);

    let capacity;
    let sharingType;
    const autoFilled = { capacity: false, base_rent_paise: false };
    if (!bedBased) {
      capacity = data.capacity === undefined ? 1 : data.capacity;
      if (capacity > FLAT_MAX_OCCUPANTS) throw wholeUnitCapacityError(category);
      sharingType = 'custom';
    } else {
      for (const field of WHOLE_UNIT_DETAIL_FIELDS) {
        if (field in data) throw wholeUnitFieldNotAllowed(basis, field);
      }
      if (basis === 'per_bed' && data.sharing_type === undefined) FIELD_MAPS.room.create.rules.sharing_type(undefined, 'sharing_type');
      // The sharing type decides the number of beds (single 1, double 2, triple 3, four 4). A capacity in the request wins.
      if (data.capacity === undefined) {
        if (basis === 'per_bed' && rateCard.SHARING_BEDS[data.sharing_type]) {
          capacity = rateCard.SHARING_BEDS[data.sharing_type];
          autoFilled.capacity = true;
        } else FIELD_MAPS.room.create.rules.capacity(undefined, 'capacity');
      } else capacity = data.capacity;
      sharingType = data.sharing_type === undefined ? 'custom' : data.sharing_type;
    }

    const propertyId = await propertyIdForFloor(ownerAccountId, floor.id, conn);
    // Plan limit (Brick POL1): the units this room brings are its beds (or 1 for a whole unit), when it is active.
    if ((data.status || 'active') === 'active') await planLimits.assertCanAdd(conn, ownerAccountId, bedBased ? (data.autoCreateBeds === false ? 0 : capacity) : 1);

    // The rent. An explicit rent always wins. A PG or hostel bed room without one takes the rent the owner set for its sharing
    // type in the rate card. If the owner set none there is nothing to fill in, and the answer says where to set it: no silent default.
    let baseRent = data.base_rent_paise;
    if (baseRent === undefined) {
      if (bedBased && basis === 'per_bed' && rateCard.RATE_CARD_TYPES.includes(propertyType) && rateCard.SHARING_BEDS[sharingType]) {
        baseRent = await rateCard.sharingRentFor(ownerAccountId, propertyId, sharingType, conn);
        if (baseRent === null) throw propError(400, `no rent is set for ${sharingType} sharing: set it in Property settings, Rate card, or send base_rent_paise`);
        autoFilled.base_rent_paise = true;
      } else {
        FIELD_MAPS.room.create.rules.base_rent_paise(undefined, 'base_rent_paise');
      }
    }

    const area = data.area_sqft === undefined ? null : data.area_sqft;
    checkSqftAndRent(basis, baseRent, area);

    // GST: a unit inherits the property setting (gst_override NULL) unless the host sets an override on the unit.
    // Nothing is switched on automatically, for any property type or unit category.
    const config = await ensureConfig(ownerAccountId, { id: propertyId, type: propertyType }, conn);
    const gstOverride = data.gst_override;
    const gstRate = data.gst_rate_bps_override;
    const gstColumns = resolveGstColumns(gstOverride === undefined ? null : gstOverride, gstRate, config.gst_rate_bps);

    let meterGroupInternalId = null;
    if (data.meter_group_id) {
      meterGroupInternalId = await resolveMeterGroupForFloor(ownerAccountId, data.meter_group_id, floor.id, conn);
    }

    const columns = {
      floor_id:         floor.id,
      meter_group_id:   meterGroupInternalId,
      name:             data.name,
      sharing_type:     sharingType,
      capacity,
      base_rent_paise:  baseRent,
      status:           data.status || 'active',
      unit_category:    category,
      rent_basis:       basis,
      ...gstColumns,
    };
    if (!bedBased) {
      for (const field of WHOLE_UNIT_DETAIL_FIELDS) {
        if (data[field] !== undefined && data[field] !== null) columns[field] = data[field];
      }
    }

    let roomRow;
    try {
      roomRow = await roomRepo.create(ownerAccountId, columns, conn);
    } catch (err) {
      if (isDuplicate(err)) throw propError(409, 'room name already exists on this floor');
      throw err;
    }

    const bedRows = [];
    if (bedBased && data.autoCreateBeds !== false) {
      const labels = generateBedLabels(capacity, data.bedLabelStyle || 'alpha');
      for (const label of labels) {
        const bed = await bedRepo.create(ownerAccountId, { room_id: roomRow.id, label, status: 'vacant' }, conn);
        bedRows.push(bed);
      }
    }

    const roomWithMg = await resolveRoomWithMeterGroup(ownerAccountId, roomRow.public_id, conn);

    const changes = audit.createdFields(roomRow, ROOM_FIELDS);
    if (roomWithMg.meter_group_public_id) changes.meter_group_id = { from: null, to: roomWithMg.meter_group_public_id };
    await audit.record(ctx, {
      action: ACTIONS.ROOM_CREATE, entityType: 'room', entityPublicId: roomRow.public_id,
      propertyPublicId: await propOf(ownerAccountId, 'floor', floor.id, conn),
      summary: bedBased
        ? `Added ${basis === 'per_desk' ? 'desk hall' : 'room'} ${audit.quote(roomRow.name)} with ${plural(bedRows.length, basis === 'per_desk' ? 'desk' : 'bed')}`
        : `Added ${category} ${audit.quote(roomRow.name)}`,
      changes,
    }, conn);

    return { room: serializeRoom(roomWithMg), beds: bedRows.map((bed) => serializeBed(bed, roomWithMg)), auto_filled: autoFilled };
  });
}

async function listRooms(ownerAccountId, floorPublicId) {
  const floor = await floorRepo.findByPublicId(ownerAccountId, floorPublicId);
  if (!floor) throw propError(404, 'floor not found');
  const rows = await listRoomsWithMeterGroup(ownerAccountId, floor.id);
  return rows.map(serializeRoom);
}

async function getRoom(ownerAccountId, roomPublicId) {
  const roomRow = await resolveRoomWithMeterGroup(ownerAccountId, roomPublicId);
  if (!roomRow) throw propError(404, 'room not found');
  const bedRows = await bedRepo.listBy(ownerAccountId, 'room_id', roomRow.id, 'label ASC');
  return { room: serializeRoom(roomRow), beds: bedRows.map((bed) => serializeBed(bed, roomRow)) };
}

async function updateRoom(ownerAccountId, roomPublicId, body, ctx) {
  const existingOutside = await roomRepo.findByPublicId(ownerAccountId, roomPublicId);
  if (!existingOutside) throw propError(404, 'room not found');

  const { meter_group_id: meterGroupPublicId, ...updateData } = parseBody('room', 'update', body);

  // The room row is locked while its capacity, bed count and rent basis are checked, so a bed added at the same moment cannot slip past.
  await withTransaction(async (conn) => {
    const [[existing]] = await conn.query(
      'SELECT * FROM `room` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE',
      [roomPublicId, ownerAccountId]
    );
    if (!existing) throw propError(404, 'room not found');
    const beforeView = await resolveRoomWithMeterGroup(ownerAccountId, roomPublicId, conn);

    // The category and basis must stay a pair the property type allows. Only checked when the body touches one of them.
    unitRules.checkForUpdate(beforeView.property_type, existing, updateData);

    const currentBasis = existing.rent_basis;
    const nextBasis = updateData.rent_basis || currentBasis;
    const nextCategory = updateData.unit_category || existing.unit_category;
    const nextBedBased = isBedBasis(nextBasis);

    if (nextBedBased) {
      for (const field of WHOLE_UNIT_DETAIL_FIELDS) {
        if (field in updateData) throw wholeUnitFieldNotAllowed(nextBasis, field);
      }
    }

    // A unit with a live tenancy can not be hidden: its rent is still being charged. End the tenancy first.
    if (updateData.status === 'inactive' && existing.status !== 'inactive') {
      const [[open]] = await conn.query("SELECT COUNT(*) AS n FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = ? AND `status` = 'active'", [ownerAccountId, existing.id]);
      if (Number(open.n) > 0) throw propError(409, `this ${existing.unit_category === 'room' ? 'room' : 'unit'} has ${openTenancies(Number(open.n))}, end ${Number(open.n) === 1 ? 'it' : 'them'} before marking it inactive`);
    }

    const kindChanged = nextBasis !== currentBasis || nextCategory !== existing.unit_category;
    if (kindChanged) {
      if (!nextBedBased && (await countBedsInRoom(ownerAccountId, existing.id, conn)) > 0) {
        throw propError(409, 'this room has beds, remove the beds first');
      }
      if (await tenancyHooks.roomHasTenancyHistory(ownerAccountId, existing.id, conn)) {
        throw propError(409, 'this room has tenancy history, its rent basis can no longer be changed');
      }
    }
    if (isBedBasis(currentBasis) !== nextBedBased) {
      if (!nextBedBased) {
        updateData.sharing_type = 'custom';
      } else {
        // Back to beds: the whole unit details are cleared, no beds are created.
        for (const field of WHOLE_UNIT_DETAIL_FIELDS) updateData[field] = null;
      }
    } else if (!nextBedBased) {
      delete updateData.sharing_type;
    }

    if (!nextBedBased) {
      const nextCapacity = updateData.capacity !== undefined ? updateData.capacity : existing.capacity;
      if (nextCapacity > FLAT_MAX_OCCUPANTS) throw wholeUnitCapacityError(nextCategory);
    }

    // per_sqft keeps its area for good, and rate times area must stay a safe integer.
    const nextArea = updateData.area_sqft !== undefined ? updateData.area_sqft : (nextBedBased ? null : existing.area_sqft);
    checkSqftAndRent(nextBasis, updateData.base_rent_paise !== undefined ? updateData.base_rent_paise : existing.base_rent_paise, nextArea);

    // GST override: leaving "on" clears the stored rate, and a rate needs the override on.
    if (updateData.gst_override !== undefined || updateData.gst_rate_bps_override !== undefined) {
      const override = updateData.gst_override !== undefined ? updateData.gst_override : (existing.gst_override === null ? null : Number(existing.gst_override) === 1);
      const rate = updateData.gst_rate_bps_override !== undefined ? updateData.gst_rate_bps_override : (override === true ? existing.gst_rate_bps_override : null);
      Object.assign(updateData, resolveGstColumns(override, rate === null ? undefined : rate, beforeView.pc_gst_rate_bps));
    }

    if (updateData.capacity !== undefined && updateData.capacity < existing.capacity) {
      const beds = await countBedsInRoom(ownerAccountId, existing.id, conn);
      if (updateData.capacity < beds) {
        throw propError(409, `capacity cannot be lower than the ${beds} bed${beds === 1 ? '' : 's'} already in this room`);
      }
    }

    if (meterGroupPublicId !== undefined) {
      updateData.meter_group_id = meterGroupPublicId === null
        ? null
        : await resolveMeterGroupForFloor(ownerAccountId, meterGroupPublicId, existing.floor_id, conn);
    }

    try {
      await roomRepo.updateByPublicId(ownerAccountId, roomPublicId, updateData, conn);
    } catch (err) {
      if (isDuplicate(err)) throw propError(409, 'room name already exists on this floor');
      throw err;
    }

    const afterView = await resolveRoomWithMeterGroup(ownerAccountId, roomPublicId, conn);
    const changedKeys = Object.keys(updateData).filter((k) => k !== 'meter_group_id');
    const changes = audit.diffFields(beforeView, afterView, changedKeys);
    if (meterGroupPublicId !== undefined) {
      const from = beforeView.meter_group_public_id || null;
      const to = afterView.meter_group_public_id || null;
      if (from !== to) changes.meter_group_id = { from, to };
    }
    if (audit.hasChanges(changes)) {
      await audit.record(ctx, {
        action: ACTIONS.ROOM_UPDATE, entityType: 'room', entityPublicId: roomPublicId,
        propertyPublicId: await propOf(ownerAccountId, 'floor', existing.floor_id, conn),
        summary: updatedSummary(afterView.unit_category, afterView.name, changes), changes,
      }, conn);
    }
  });

  const updated = await resolveRoomWithMeterGroup(ownerAccountId, roomPublicId);
  return serializeRoom(updated);
}

async function deleteRoom(ownerAccountId, roomPublicId, ctx) {
  const existing = await roomRepo.findByPublicId(ownerAccountId, roomPublicId);
  if (!existing) throw propError(404, 'room not found');
  await withTransaction(async (conn) => {
    await lockRoomsBelow(ownerAccountId, 'room', existing.id, conn);
    if (await hasTenancyHistory(ownerAccountId, 'room', existing.id, conn)) throw historyError('room');
    const beds = await countBedsInRoom(ownerAccountId, existing.id, conn);
    await roomRepo.deleteByPublicId(ownerAccountId, roomPublicId, conn);
    await audit.record(ctx, {
      action: ACTIONS.ROOM_DELETE, entityType: 'room', entityPublicId: roomPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'floor', existing.floor_id, conn),
      summary: `Deleted room ${audit.quote(existing.name)} and its ${plural(beds, 'bed')}`,
      changes: audit.removedFields(existing, ['name']),
    }, conn);
  });
}

// Beds

async function countBedsInRoom(ownerAccountId, roomInternalId, db) {
  const [[row]] = await db.query(
    'SELECT COUNT(*) AS cnt FROM `bed` WHERE `room_id` = ? AND `owner_account_id` = ?',
    [roomInternalId, ownerAccountId]
  );
  return Number(row.cnt);
}

async function createBed(ownerAccountId, roomPublicId, body, ctx) {
  const room = await roomRepo.findByPublicId(ownerAccountId, roomPublicId);
  if (!room) throw propError(404, 'room not found');
  const data = parseBody('bed', 'create', body);
  try {
    return await withTransaction(async (conn) => {
      // Lock the room row so two requests cannot both take the last free bed.
      const [[locked]] = await conn.query(
        'SELECT `id`, `capacity`, `rent_basis`, `unit_category`, `base_rent_paise` FROM `room` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE',
        [room.id, ownerAccountId]
      );
      if (!locked) throw propError(404, 'room not found');
      if (!isBedBasis(locked.rent_basis)) throw noBedsError(locked.unit_category);
      if (data.status === 'occupied') throw propError(409, 'a bed becomes occupied only when a tenant is assigned to it');
      const beds = await countBedsInRoom(ownerAccountId, locked.id, conn);
      if (beds >= locked.capacity) {
        throw propError(409, `room already has all ${locked.capacity} of its beds`);
      }
      await planLimits.assertCanAdd(conn, ownerAccountId, 1);
      const columns = { room_id: room.id, label: data.label, status: data.status || 'vacant' };
      if (data.rent_paise !== undefined && data.rent_paise !== null) columns.rent_paise = data.rent_paise;
      const row = await bedRepo.create(ownerAccountId, columns, conn);
      await audit.record(ctx, {
        action: ACTIONS.BED_CREATE, entityType: 'bed', entityPublicId: row.public_id,
        propertyPublicId: await propOf(ownerAccountId, 'room', room.id, conn),
        summary: `Added bed ${audit.quote(row.label)} to room ${audit.quote(room.name)}`,
        changes: audit.createdFields(row, ['label', 'status', 'rent_paise']),
      }, conn);
      return serializeBed(row, locked);
    });
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'bed label already exists on this room');
    throw err;
  }
}

async function listBeds(ownerAccountId, roomPublicId) {
  const room = await roomRepo.findByPublicId(ownerAccountId, roomPublicId);
  if (!room) throw propError(404, 'room not found');
  const rows = await bedRepo.listBy(ownerAccountId, 'room_id', room.id, 'label ASC');
  return rows.map((bed) => serializeBed(bed, room));
}

async function updateBed(ownerAccountId, bedPublicId, body, ctx) {
  const first = await bedRepo.findByPublicId(ownerAccountId, bedPublicId);
  if (!first) throw propError(404, 'bed not found');
  const data = parseBody('bed', 'update', body);
  try {
    return await withTransaction(async (conn) => {
      // The same locks a new tenancy takes (unit, then bed), so the status check below can not race an assignment.
      await lockRoomsBelow(ownerAccountId, 'room', first.room_id, conn);
      const [[existing]] = await conn.query('SELECT * FROM `bed` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [first.id, ownerAccountId]);
      if (!existing) throw propError(404, 'bed not found');
      if (data.status !== undefined) {
        const [[open]] = await conn.query('SELECT COUNT(*) AS cnt FROM `tenancy` WHERE `bed_id` = ? AND `owner_account_id` = ? AND `status` = \'active\'', [existing.id, ownerAccountId]);
        const hasTenancy = Number(open.cnt) > 0;
        if (data.status === 'occupied' && !hasTenancy) throw propError(409, 'a bed becomes occupied only when a tenant is assigned to it');
        if (data.status !== 'occupied' && hasTenancy) throw propError(409, 'this bed has an open tenancy, end the tenancy to free it');
      }
      await bedRepo.updateByPublicId(ownerAccountId, bedPublicId, data, conn);
      const updated = await bedRepo.findByPublicId(ownerAccountId, bedPublicId, conn);
      const [[roomRow]] = await conn.query('SELECT * FROM `room` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [existing.room_id, ownerAccountId]);
      const changes = audit.diffFields(existing, updated, Object.keys(data));
      if (audit.hasChanges(changes)) {
        await audit.record(ctx, {
          action: ACTIONS.BED_UPDATE, entityType: 'bed', entityPublicId: bedPublicId,
          propertyPublicId: await propOf(ownerAccountId, 'room', existing.room_id, conn),
          summary: `${updatedSummary('bed', updated.label, changes)} (room ${audit.quote(roomRow ? roomRow.name : '')})`, changes,
        }, conn);
      }
      return serializeBed(updated, roomRow);
    });
  } catch (err) {
    if (isDuplicate(err)) throw propError(409, 'bed label already exists on this room');
    throw err;
  }
}

async function deleteBed(ownerAccountId, bedPublicId, ctx) {
  const existing = await bedRepo.findByPublicId(ownerAccountId, bedPublicId);
  if (!existing) throw propError(404, 'bed not found');
  await withTransaction(async (conn) => {
    await lockRoomsBelow(ownerAccountId, 'room', existing.room_id, conn);
    if (await hasTenancyHistory(ownerAccountId, 'bed', existing.id, conn)) throw historyError('bed');
    const roomName = await roomNameOf(ownerAccountId, existing.room_id, conn);
    await bedRepo.deleteByPublicId(ownerAccountId, bedPublicId, conn);
    await audit.record(ctx, {
      action: ACTIONS.BED_DELETE, entityType: 'bed', entityPublicId: bedPublicId,
      propertyPublicId: await propOf(ownerAccountId, 'room', existing.room_id, conn),
      summary: `Deleted bed ${audit.quote(existing.label)} from room ${audit.quote(roomName || '')}`,
      changes: audit.removedFields(existing, ['label']),
    }, conn);
  });
}

// Property structure

async function getPropertyStructureService(ownerAccountId, propertyPublicId) {
  const result = await getPropertyStructure(ownerAccountId, propertyPublicId);
  if (!result) throw propError(404, 'property not found');

  const { property, buildings, floors, rooms, beds, meterGroups, openTenancies } = result;

  const wholeUnitTenancy = new Map();
  const bedTenancy = new Map();
  for (const ty of openTenancies) {
    const info = { tenancy_id: ty.tenancy_public_id, tenant: { public_id: ty.tenant_public_id, name: ty.tenant_name } };
    if (ty.bed_id) bedTenancy.set(ty.bed_id, info);
    else wholeUnitTenancy.set(ty.room_id, info);
  }

  const roomsById = {};
  for (const r of rooms) roomsById[r.id] = r;

  const bedsByRoom = {};
  for (const b of beds) {
    if (!bedsByRoom[b.room_id]) bedsByRoom[b.room_id] = [];
    const lives = bedTenancy.get(b.id);
    bedsByRoom[b.room_id].push({ ...serializeBed(b, roomsById[b.room_id]), tenancy_id: lives ? lives.tenancy_id : null, tenant: lives ? lives.tenant : null });
  }

  // A whole unit is occupied while it has an open tenancy, and shows that tenant. A bed based room has its tenants on its beds.
  const roomsByFloor = {};
  for (const r of rooms) {
    if (!roomsByFloor[r.floor_id]) roomsByFloor[r.floor_id] = [];
    const lives = wholeUnitTenancy.get(r.id);
    roomsByFloor[r.floor_id].push({
      ...serializeRoom(r),
      occupancy_status: lives ? 'occupied' : 'vacant',
      tenancy_id:       lives ? lives.tenancy_id : null,
      tenant:           lives ? lives.tenant : null,
      beds:             bedsByRoom[r.id] || [],
    });
  }

  const floorsByBuilding = {};
  for (const f of floors) {
    if (!floorsByBuilding[f.building_id]) floorsByBuilding[f.building_id] = [];
    floorsByBuilding[f.building_id].push({ ...serializeFloor(f), rooms: roomsByFloor[f.id] || [] });
  }

  const serializedBuildings = buildings.map(b => ({
    ...serializeBuilding(b),
    floors: floorsByBuilding[b.id] || [],
  }));

  return {
    property:     serializeProperty(property),
    buildings:    serializedBuildings,
    meter_groups: meterGroups.map(serializeMeterGroup),
    occupancy:    buildOccupancy(rooms.map((r) => ({ id: r.id, rent_basis: r.rent_basis, occupancy_status: wholeUnitTenancy.has(r.id) ? 'occupied' : 'vacant' })), beds),
  };
}

// Dashboard

// property_id is "all" (the default) or the public id of one property. Anything else, including an id the account does not own, is a 404.
async function getDashboard(ownerAccountId, query) {
  const raw = query && query.property_id;
  if (raw !== undefined && typeof raw !== 'string') throw propError(404, 'property not found');
  const scope = raw === undefined || raw === 'all' ? 'all' : raw;

  let propertyId = null;
  if (scope !== 'all') {
    if (!UUID.test(scope)) throw propError(404, 'property not found');
    const property = await propertyRepo.findByPublicId(ownerAccountId, scope);
    if (!property) throw propError(404, 'property not found');
    propertyId = property.id;
  }

  const { units, beds, properties } = await dashboardRows(ownerAccountId, propertyId);
  const todayDate = today();
  const result = {
    property_id: scope,
    occupancy: buildDashboardOccupancy(units, beds),
    ...(await reports.financeSummary(ownerAccountId, propertyId, todayDate)),
  };
  if (scope === 'all') {
    result.by_property = [];
    for (const p of properties) {
      const own = units.filter((u) => u.property_id === p.id);
      const ownIds = new Set(own.map((u) => u.id));
      result.by_property.push({
        property_id: p.public_id,
        name:        p.name,
        type:        p.type,
        occupancy:   buildDashboardOccupancy(own, beds.filter((b) => ownIds.has(b.room_id))),
        ...(await reports.financeSummary(ownerAccountId, p.id, todayDate)),
      });
    }
  }
  return result;
}

module.exports = {
  createProperty, listProperties, getProperty, updateProperty, deleteProperty,
  createBuilding, listBuildings, updateBuilding, deleteBuilding,
  createFloor, listFloors, updateFloor, deleteFloor,
  createMeterGroup, listMeterGroups, updateMeterGroup, deleteMeterGroup,
  createRoom, listRooms, getRoom, updateRoom, deleteRoom,
  createBed, listBeds, updateBed, deleteBed, generateBedLabels,
  getPropertyStructureService, getConfig, updateConfig, getDashboard,
};
