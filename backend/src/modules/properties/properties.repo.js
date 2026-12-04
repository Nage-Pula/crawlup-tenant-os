'use strict';

const pool = require('../../db/pool');
const { makeScopedRepo } = require('../../db/scopedRepo');

const propertyRepo   = makeScopedRepo({
  table: 'property',
  columns: ['name','type','gender_policy','address_line','area','city','state','pincode','latitude','longitude','description','amenities','status'],
  updatable: ['name','type','gender_policy','address_line','area','city','state','pincode','latitude','longitude','description','amenities','status'],
});
const buildingRepo   = makeScopedRepo({ table: 'building',    columns: ['property_id','name','is_default'], updatable: ['name'] });
const floorRepo      = makeScopedRepo({ table: 'floor',       columns: ['building_id','label','sort_order'], updatable: ['label','sort_order'] });
const meterGroupRepo = makeScopedRepo({ table: 'meter_group', columns: ['property_id','name','meter_number','split_method'], updatable: ['name','meter_number','split_method'] });
const roomRepo       = makeScopedRepo({
  table: 'room',
  columns: ['floor_id','meter_group_id','name','sharing_type','capacity','base_rent_paise','status','unit_category','rent_basis','bhk','area_sqft','furnishing','gst_override','gst_rate_bps_override'],
  updatable: ['meter_group_id','name','sharing_type','capacity','base_rent_paise','status','unit_category','rent_basis','bhk','area_sqft','furnishing','gst_override','gst_rate_bps_override'],
});
const CONFIG_COLUMNS = ['unit_label','unit_label_plural','upi_vpa','upi_payee_name','gst_enabled','gst_rate_bps','escalation_enabled','escalation_pct_bps','escalation_cycle_months','proration_enabled','deposit_mode','deposit_months','deposit_fixed_paise','due_day_default','late_fee_enabled','late_fee_paise_per_day','late_fee_grace_days'];
const propertyConfigRepo = makeScopedRepo({ table: 'property_config', columns: ['property_id', ...CONFIG_COLUMNS], updatable: CONFIG_COLUMNS });

// Room rows come with what the unit serializer needs from the property: its type and its GST default.
const ROOM_WITH_PROPERTY_SELECT = `SELECT r.*, mg.public_id AS meter_group_public_id, p.type AS property_type,
         pc.gst_enabled AS pc_gst_enabled, pc.gst_rate_bps AS pc_gst_rate_bps
    FROM \`room\` r
    JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
    JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
    JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
    LEFT JOIN \`property_config\` pc ON pc.property_id = p.id AND pc.owner_account_id = p.owner_account_id
    LEFT JOIN \`meter_group\` mg ON mg.id = r.meter_group_id`;

async function findConfigByPropertyId(ownerAccountId, propertyId, db = pool) {
  const [[row]] = await db.query(
    'SELECT * FROM `property_config` WHERE `property_id` = ? AND `owner_account_id` = ? LIMIT 1',
    [propertyId, ownerAccountId]
  );
  return row || null;
}

async function listPropertiesWithConfig(ownerAccountId) {
  const [rows] = await pool.query(
    `SELECT p.*, pc.unit_label, pc.unit_label_plural
       FROM \`property\` p
       LEFT JOIN \`property_config\` pc ON pc.property_id = p.id AND pc.owner_account_id = p.owner_account_id
      WHERE p.owner_account_id = ?
      ORDER BY p.created_at ASC, p.id ASC`,
    [ownerAccountId]
  );
  return rows;
}

// Units and bed rows per property for the switcher: { [property internal id]: { units, beds } }
async function countsByProperty(ownerAccountId) {
  const [unitRows] = await pool.query(
    `SELECT b.property_id AS property_id, COUNT(*) AS cnt
       FROM \`room\` r
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE r.owner_account_id = ?
      GROUP BY b.property_id`,
    [ownerAccountId]
  );
  const [bedRows] = await pool.query(
    `SELECT b.property_id AS property_id, COUNT(*) AS cnt
       FROM \`bed\` d
       JOIN \`room\` r ON r.id = d.room_id AND r.owner_account_id = d.owner_account_id
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE d.owner_account_id = ?
      GROUP BY b.property_id`,
    [ownerAccountId]
  );
  const out = {};
  for (const r of unitRows) out[r.property_id] = { units: Number(r.cnt), beds: 0 };
  for (const r of bedRows) {
    if (!out[r.property_id]) out[r.property_id] = { units: 0, beds: 0 };
    out[r.property_id].beds = Number(r.cnt);
  }
  return out;
}

// Every unit of the account (or of one property) with its property, and every bed, for the dashboard.
async function dashboardRows(ownerAccountId, propertyId) {
  const filter = propertyId ? ' AND b.property_id = ?' : '';
  const args = propertyId ? [ownerAccountId, propertyId] : [ownerAccountId];
  const [units] = await pool.query(
    `SELECT r.id, r.unit_category, r.rent_basis, p.id AS property_id, p.public_id AS property_public_id, p.name AS property_name, p.type AS property_type,
            CASE WHEN EXISTS (SELECT 1 FROM \`tenancy\` ty WHERE ty.room_id = r.id AND ty.owner_account_id = r.owner_account_id AND ty.status = 'active' AND ty.bed_id IS NULL)
                 THEN 'occupied' ELSE 'vacant' END AS occupancy_status
       FROM \`room\` r
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
       JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
      WHERE r.owner_account_id = ?${filter}`,
    args
  );
  const [beds] = await pool.query(
    `SELECT d.room_id, d.status
       FROM \`bed\` d
       JOIN \`room\` r ON r.id = d.room_id AND r.owner_account_id = d.owner_account_id
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE d.owner_account_id = ?${filter}`,
    args
  );
  const [props] = await pool.query(
    `SELECT p.id, p.public_id, p.name, p.type FROM \`property\` p WHERE p.owner_account_id = ?${propertyId ? ' AND p.id = ?' : ''} ORDER BY p.created_at ASC, p.id ASC`,
    args
  );
  return { units, beds, properties: props };
}

// Public id of the property above a row, found from the row's INTERNAL parent id, so it still works for a delete (the parent
// chain is intact once the child is gone). The audit trail stores it so Activity can follow the property switcher.
// kind is the parent: 'property' (id of the property), 'building', 'floor' or 'room'.
const PROPERTY_ID_SQL = {
  property: 'SELECT p.`public_id` AS pid FROM `property` p WHERE p.`id` = ? AND p.`owner_account_id` = ? LIMIT 1',
  building: `SELECT p.\`public_id\` AS pid FROM \`building\` b JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
              WHERE b.\`id\` = ? AND b.\`owner_account_id\` = ? LIMIT 1`,
  floor: `SELECT p.\`public_id\` AS pid FROM \`floor\` f JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
           JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
           WHERE f.\`id\` = ? AND f.\`owner_account_id\` = ? LIMIT 1`,
  room: `SELECT p.\`public_id\` AS pid FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
          JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
          JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id
          WHERE r.\`id\` = ? AND r.\`owner_account_id\` = ? LIMIT 1`,
};

async function propertyPublicIdOf(ownerAccountId, kind, internalId, db = pool) {
  const sql = PROPERTY_ID_SQL[kind];
  if (!sql) throw new Error(`Unknown kind: ${kind}`);
  const [[row]] = await db.query(sql, [internalId, ownerAccountId]);
  return row ? row.pid : null;
}

// Units of a property with just what the type guard needs.
async function listUnitKindsForProperty(ownerAccountId, propertyId, db = pool) {
  const [rows] = await db.query(
    `SELECT r.unit_category, r.rent_basis
       FROM \`room\` r
       JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE r.owner_account_id = ? AND b.property_id = ?`,
    [ownerAccountId, propertyId]
  );
  return rows;
}
const bedRepo        = makeScopedRepo({ table: 'bed',         columns: ['room_id','label','status','rent_paise'], updatable: ['label','status','rent_paise'] });

async function countBuildingsForProperty(ownerAccountId, propertyId, db = pool) {
  const [[row]] = await db.query(
    'SELECT COUNT(*) AS cnt FROM `building` WHERE `property_id` = ? AND `owner_account_id` = ?',
    [propertyId, ownerAccountId]
  );
  return Number(row.cnt);
}

async function findFirstOtherBuilding(ownerAccountId, propertyId, excludePublicId, db = pool) {
  const [[row]] = await db.query(
    'SELECT * FROM `building` WHERE `property_id` = ? AND `owner_account_id` = ? AND `public_id` != ? ORDER BY `id` ASC LIMIT 1',
    [propertyId, ownerAccountId, excludePublicId]
  );
  return row || null;
}

async function getPropertyStructure(ownerAccountId, propertyPublicId) {
  const [[property]] = await pool.query(
    'SELECT * FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1',
    [propertyPublicId, ownerAccountId]
  );
  if (!property) return null;

  const [buildings] = await pool.query(
    'SELECT * FROM `building` WHERE `property_id` = ? AND `owner_account_id` = ? ORDER BY `is_default` DESC, `id` ASC',
    [property.id, ownerAccountId]
  );

  const [meterGroups] = await pool.query(
    'SELECT * FROM `meter_group` WHERE `property_id` = ? AND `owner_account_id` = ? ORDER BY `name` ASC',
    [property.id, ownerAccountId]
  );

  let floors = [];
  let rooms  = [];
  let beds   = [];

  if (buildings.length > 0) {
    const buildingIds = buildings.map(b => b.id);
    const placeholders = buildingIds.map(() => '?').join(',');

    const [floorRows] = await pool.query(
      `SELECT * FROM \`floor\` WHERE \`building_id\` IN (${placeholders}) AND \`owner_account_id\` = ? ORDER BY \`sort_order\` ASC, \`id\` ASC`,
      [...buildingIds, ownerAccountId]
    );
    floors = require('../../utils/naturalSort').sortFloors(floorRows);

    if (floors.length > 0) {
      const floorIds = floors.map(f => f.id);
      const floorPlaceholders = floorIds.map(() => '?').join(',');

      const [roomRows] = await pool.query(
        `${ROOM_WITH_PROPERTY_SELECT}
         WHERE r.floor_id IN (${floorPlaceholders}) AND r.owner_account_id = ?
         ORDER BY r.name ASC`,
        [...floorIds, ownerAccountId]
      );
      rooms = require('../../utils/naturalSort').sortNatural(roomRows, 'name');

      if (rooms.length > 0) {
        const roomIds = rooms.map(r => r.id);
        const roomPlaceholders = roomIds.map(() => '?').join(',');

        const [bedRows] = await pool.query(
          `SELECT * FROM \`bed\` WHERE \`room_id\` IN (${roomPlaceholders}) AND \`owner_account_id\` = ? ORDER BY \`label\` ASC`,
          [...roomIds, ownerAccountId]
        );
        beds = require('../../utils/naturalSort').sortNatural(bedRows, 'label');
      }
    }
  }

  // Who lives where right now: one row per open tenancy of this property (a whole unit, or one bed).
  const [openTenancies] = await pool.query(
    `SELECT ty.public_id AS tenancy_public_id, ty.room_id, ty.bed_id, te.public_id AS tenant_public_id, te.name AS tenant_name
       FROM \`tenancy\` ty JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
      WHERE ty.owner_account_id = ? AND ty.property_id = ? AND ty.status = 'active'`,
    [ownerAccountId, property.id]
  );

  return { property, buildings, floors, rooms, beds, meterGroups, openTenancies };
}

// True when any tenancy, open or ended, exists on or below the item. kind is property, building, floor, room or bed, id is its internal id.
// Callers lock the rooms involved first (lockRoomsBelow), so a tenancy can not be created between the check and the delete.
const HISTORY_SQL = {
  property: 'SELECT 1 AS found FROM `tenancy` WHERE `owner_account_id` = ? AND `property_id` = ? LIMIT 1',
  building: `SELECT 1 AS found FROM \`tenancy\` ty JOIN \`room\` r ON r.id = ty.room_id JOIN \`floor\` f ON f.id = r.floor_id
              WHERE ty.\`owner_account_id\` = ? AND f.\`building_id\` = ? LIMIT 1`,
  floor: `SELECT 1 AS found FROM \`tenancy\` ty JOIN \`room\` r ON r.id = ty.room_id WHERE ty.\`owner_account_id\` = ? AND r.\`floor_id\` = ? LIMIT 1`,
  room: 'SELECT 1 AS found FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = ? LIMIT 1',
  bed: 'SELECT 1 AS found FROM `tenancy` WHERE `owner_account_id` = ? AND `bed_id` = ? LIMIT 1',
};

async function hasTenancyHistory(ownerAccountId, kind, internalId, db = pool) {
  const sql = HISTORY_SQL[kind];
  if (!sql) throw new Error(`Unknown kind: ${kind}`);
  const [[row]] = await db.query(sql, [ownerAccountId, internalId]);
  return Boolean(row);
}

// Takes a row lock on every room below the item (in id order), the same lock a new tenancy takes on its unit.
const ROOMS_BELOW_SQL = {
  property: `SELECT r.id FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id JOIN \`building\` b ON b.id = f.building_id
              WHERE r.owner_account_id = ? AND b.property_id = ? ORDER BY r.id FOR UPDATE`,
  building: `SELECT r.id FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id WHERE r.owner_account_id = ? AND f.building_id = ? ORDER BY r.id FOR UPDATE`,
  floor: 'SELECT r.id FROM `room` r WHERE r.owner_account_id = ? AND r.floor_id = ? ORDER BY r.id FOR UPDATE',
  room: 'SELECT r.id FROM `room` r WHERE r.owner_account_id = ? AND r.id = ? ORDER BY r.id FOR UPDATE',
};

async function lockRoomsBelow(ownerAccountId, kind, internalId, db) {
  const sql = ROOMS_BELOW_SQL[kind];
  if (!sql) throw new Error(`Unknown kind: ${kind}`);
  await db.query(sql, [ownerAccountId, internalId]);
}

module.exports = {
  propertyRepo, buildingRepo, floorRepo, meterGroupRepo, roomRepo, bedRepo, propertyConfigRepo,
  CONFIG_COLUMNS, ROOM_WITH_PROPERTY_SELECT,
  countBuildingsForProperty, findFirstOtherBuilding, getPropertyStructure,
  findConfigByPropertyId, listPropertiesWithConfig, countsByProperty, dashboardRows, listUnitKindsForProperty, propertyPublicIdOf,
  hasTenancyHistory, lockRoomsBelow,
};
