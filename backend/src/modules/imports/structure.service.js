'use strict';

// Part 3: bulk import of properties (one row, one property) and of rooms (floors, rooms and their beds under ONE chosen property).
// Same shape as the tenant import: upload, mapping, dry run (nothing written), commit through the real services, result and error files.
// The commit calls createProperty, createFloor and createRoom, so every rule (plan limit, unit kinds, rate card, GST, beds from the sharing
// type) applies unchanged. A row that already exists (same property name, or same floor and unit name) is left as it is, so a second
// run of the same file creates nothing. The file is never stored, only its parsed rows. The tenant import is a separate flow.

const crypto = require('crypto');
const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { newPublicId, isUuid } = require('../../utils/ids');
const { single } = require('../tenancy/validate');
const propertiesService = require('../properties/properties.service');
const { parseBody, checkConfig } = require('../properties/properties.validate');
const unitRules = require('../properties/unitRules');
const rateCard = require('../ratecard/ratecard.service');
const planLimits = require('../account/planLimits');
const { isBedBasis } = require('../../utils/rentBasis');
const { parseFile } = require('./parse');
const { isBlank } = require('./fieldMap');
const sf = require('./structure.fields');
const files = require('./exports');

const n = Number;
const KINDS = sf.KINDS;
const ROW_STATUSES = ['ok', 'warning', 'error', 'skipped', 'created'];
const iso = (v) => (v ? (v instanceof Date ? v.toISOString() : new Date(v).toISOString()) : null);
const json = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);
const lower = (s) => String(s).trim().toLowerCase();
const notFound = (what = 'import') => propError(404, `${what} not found`);
const msg = (level, text) => ({ level, text });
const reason = (err) => (err && err.publicMessage ? err.publicMessage : 'is not valid');
const COMMERCIAL = new Set(['commercial', 'mixed_use']);

function uuidParam(value, what) {
  if (!isUuid(value)) throw notFound(what);
  return String(value).toLowerCase();
}

async function loadProperty(owner, publicId) {
  const [[p]] = await pool.query(
    `SELECT p.id, p.public_id, p.name, p.type, p.status,
            (SELECT b.public_id FROM \`building\` b WHERE b.property_id = p.id AND b.owner_account_id = p.owner_account_id ORDER BY b.is_default DESC, b.id LIMIT 1) AS building_public_id
       FROM \`property\` p WHERE p.public_id = ? AND p.owner_account_id = ? LIMIT 1`, [publicId, owner]);
  if (!p) throw notFound('property');
  return p;
}

async function loadBatch(owner, publicId) {
  const [[b]] = await pool.query(
    `SELECT s.*, p.public_id AS property_public_id, p.name AS property_name, p.type AS property_type
       FROM \`structure_import\` s LEFT JOIN \`property\` p ON p.id = s.property_id AND p.owner_account_id = s.owner_account_id
      WHERE s.public_id = ? AND s.owner_account_id = ? LIMIT 1`, [uuidParam(publicId, 'import'), owner]);
  if (!b) throw notFound('import');
  b.headers_json = json(b.headers_json);
  b.mapping_json = json(b.mapping_json);
  b.rows = json(b.rows_json);
  b.results = b.results_json ? json(b.results_json) : null;
  b.counts = json(b.counts_json);
  return b;
}

// ---- mapping ----

function autoMap(headers, kind) {
  const taken = new Set();
  return headers.map((h) => {
    const f = sf.fieldForHeader(h, kind);
    if (!f || taken.has(f)) return null;
    taken.add(f);
    return f;
  });
}

function mappingView(batch) {
  const headers = batch.headers_json;
  const mapping = batch.mapping_json;
  const required = sf.requiredOf(batch.kind);
  const mapped = new Set(mapping.filter(Boolean));
  const missing = required.filter((f) => !mapped.has(f));
  const sample = batch.rows.slice(0, 3);
  return {
    columns: headers.map((h, i) => ({ index: i, header: h, field: mapping[i], sample: sample.map((s) => s[i]).filter((x) => !isBlank(x)).slice(0, 3) })),
    fields: sf.fieldNames(batch.kind).map((f) => ({ field: f, required: required.includes(f) })),
    missing_required: missing,
    needs_mapping: missing.length > 0,
  };
}

function serializeBatch(b) {
  return {
    public_id: b.public_id, kind: b.kind,
    property: b.property_public_id ? { public_id: b.property_public_id, name: b.property_name, type: b.property_type } : null,
    original_filename: b.original_filename, status: b.status, total_rows: n(b.total_rows), counts: b.counts || null,
    created_at: iso(b.created_at), committed_at: iso(b.committed_at),
  };
}

// ---- reading a row ----

function mapRow(cells, mapping, kind) {
  const values = {};
  const messages = [];
  mapping.forEach((field, i) => {
    if (!field || !sf.fieldNames(kind).includes(field)) return;
    const cell = cells[i];
    if (isBlank(cell)) return;
    const out = sf.coerceCell(kind, field, cell);
    if (out.error) messages.push(msg('error', out.error));
    else if (out.value !== undefined) values[field] = out.value;
  });
  for (const field of sf.requiredOf(kind)) {
    if (values[field] === undefined && !messages.some((m) => m.text.startsWith(field))) messages.push(msg('error', `${field} is required`));
  }
  return { values, messages };
}

// ---- dry run: properties ----

function propertyBody(v) {
  const body = { name: v.name, type: v.type };
  for (const f of ['gender_policy', 'address_line', 'area', 'city', 'state', 'pincode']) if (v[f] !== undefined) body[f] = v[f];
  const config = {};
  if (v.unit_label !== undefined) config.unit_label = v.unit_label;
  if (v.unit_label_plural !== undefined) config.unit_label_plural = v.unit_label_plural;
  if (v.gst_rate !== undefined) { config.gst_rate_bps = v.gst_rate; config.gst_enabled = v.gst_rate > 0; }
  if (v.escalation_pct !== undefined) { config.escalation_pct_bps = v.escalation_pct; config.escalation_enabled = v.escalation_pct > 0; }
  if (v.escalation_cycle_months !== undefined) config.escalation_cycle_months = v.escalation_cycle_months;
  if (v.due_day_default !== undefined) config.due_day_default = v.due_day_default;
  if (Object.keys(config).length) body.config = config;
  return body;
}

async function evaluateProperties(owner, batch) {
  const [existing] = await pool.query('SELECT `public_id`, `name` FROM `property` WHERE `owner_account_id` = ?', [owner]);
  const byName = new Map(existing.map((p) => [lower(p.name), p]));
  const seen = new Map();
  let room = null;
  try {
    const { plan, limit } = await planLimits.limitOf(pool, owner);
    void plan;
    room = limit === null ? null : limit - n(await planLimits.usage(pool, owner));
  } catch (_e) { room = null; }
  return batch.rows.map((cells, i) => {
    const rowNumber = i + 2;
    const { values: v, messages } = mapRow(cells, batch.mapping_json, 'properties');
    const err = (t) => messages.push(msg('error', t));
    let status;
    let body = null;
    if (v.name !== undefined) {
      const key = lower(v.name);
      if (seen.has(key)) err(`this name is already used in row ${seen.get(key)} of this file`);
      else seen.set(key, rowNumber);
    }
    if (!messages.some((m) => m.level === 'error')) {
      body = propertyBody(v);
      try {
        parseBody('property', 'create', body);
        if (body.config) checkConfig({ gst_enabled: false, escalation_enabled: false, ...body.config });
      } catch (e) { err(`property: ${reason(e)}`); }
    }
    const hit = v.name !== undefined ? byName.get(lower(v.name)) : null;
    const hasError = messages.some((m) => m.level === 'error');
    if (!hasError && hit) { status = 'skipped'; messages.push(msg('warning', 'a property with this name already exists, it is left as it is')); }
    else if (hasError) status = 'error';
    else {
      if (room !== null) { room -= 1; if (room < 0) { err('your plan has no room for another property'); } }
      status = messages.some((m) => m.level === 'error') ? 'error' : messages.some((m) => m.level === 'warning') ? 'warning' : 'ok';
    }
    return { row_number: rowNumber, status, messages, mapped: v, body: status === 'error' ? null : body, plan: status === 'error' ? null : status === 'skipped' ? 'match' : 'create' };
  });
}

// ---- dry run: rooms ----

const floorLabelOf = (v) => (v.floor_name ? v.floor_name : v.floor_number !== undefined ? (v.floor_number === 0 ? 'Ground' : `Floor ${v.floor_number}`) : 'Ground');

async function evaluateRooms(owner, property, batch) {
  const [floorRows] = await pool.query(
    `SELECT f.id, f.public_id, f.label FROM \`floor\` f JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND f.owner_account_id = ?`, [property.id, owner]);
  const [roomRows] = await pool.query(
    `SELECT r.public_id, r.name, r.floor_id FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND r.owner_account_id = ?`, [property.id, owner]);
  const [sharingRows] = await pool.query('SELECT `sharing_type`, `rent_paise` FROM `sharing_rent` WHERE `property_id` = ? AND `owner_account_id` = ?', [property.id, owner]);
  const [[config]] = await pool.query('SELECT * FROM `property_config` WHERE `property_id` = ? AND `owner_account_id` = ? LIMIT 1', [property.id, owner]);
  const sharingRents = new Map(sharingRows.map((s) => [s.sharing_type, n(s.rent_paise)]));
  const floors = new Map(floorRows.map((f) => [lower(f.label), f]));
  const floorById = new Map(floorRows.map((f) => [f.id, f]));
  const rooms = new Map();
  for (const r of roomRows) { const f = floorById.get(r.floor_id); if (f) rooms.set(`${lower(f.label)}|${lower(r.name)}`, r); }
  let left = null;
  try {
    const { limit } = await planLimits.limitOf(pool, owner);
    left = limit === null ? null : limit - n(await planLimits.usage(pool, owner));
  } catch (_e) { left = null; }
  const commercial = COMMERCIAL.has(property.type);
  const seen = new Map();

  return batch.rows.map((cells, i) => {
    const rowNumber = i + 2;
    const { values: v, messages } = mapRow(cells, batch.mapping_json, 'rooms');
    const err = (t) => messages.push(msg('error', t));
    const warn = (t) => messages.push(msg('warning', t));
    let body = null;
    let plan = null;
    let units = 0;
    if (v.unit_name !== undefined) {
      const fKey = lower(floorLabelOf(v));
      const rKey = `${fKey}|${lower(v.unit_name)}`;
      if (seen.has(rKey)) err(`this floor and unit are already used in row ${seen.get(rKey)} of this file`);
      else seen.set(rKey, rowNumber);
      if (!messages.some((m) => m.level === 'error')) {
        if (rooms.has(rKey)) {
          plan = 'match';
          warn('this unit already exists on this floor, it is left as it is');
        } else {
          plan = 'create';
          let resolved = null;
          if (v.unit_category !== undefined && !unitRules.UNIT_CATEGORIES.includes(lower(v.unit_category))) err(`unit_category must be one of: ${unitRules.UNIT_CATEGORIES.join(', ')}`);
          else {
            try { resolved = unitRules.resolveForCreate(property.type, { unit_category: v.unit_category ? lower(v.unit_category) : undefined, rent_basis: v.rent_basis ? lower(v.rent_basis) : undefined }); } catch (e) { err(`unit: ${reason(e)}`); }
          }
          if (resolved) {
            const bedBased = isBedBasis(resolved.rent_basis);
            let capacity = 1;
            let baseRent = v.rent;
            body = { name: v.unit_name, unit_category: resolved.unit_category, rent_basis: resolved.rent_basis };
            if (bedBased) {
              if (resolved.rent_basis === 'per_bed') {
                if (v.sharing === undefined) err('sharing is required for a new room, so its beds can be created (single, double, triple or four)');
                else { capacity = rateCard.SHARING_BEDS[v.sharing]; body.sharing_type = v.sharing; }
                if (baseRent === undefined && v.sharing) {
                  const card = rateCard.RATE_CARD_TYPES.includes(property.type) ? sharingRents.get(v.sharing) : undefined;
                  if (card === undefined) err(`no rent is set for ${v.sharing} sharing: put the rent in the file or set it in Property settings, Rate card`);
                  else baseRent = card;
                }
              } else {
                if (v.capacity === undefined) err('capacity is required for a new desk hall');
                else { capacity = v.capacity; body.capacity = v.capacity; }
                if (baseRent === undefined) err('rent is required for a new unit');
              }
              if (v.area_sqft !== undefined || v.bhk !== undefined || v.furnishing !== undefined) warn('bhk, area and furnishing are ignored for rooms with beds');
            } else {
              if (baseRent === undefined) err('rent is required for a new unit');
              if (v.area_sqft !== undefined) body.area_sqft = v.area_sqft;
              if (v.bhk !== undefined) body.bhk = v.bhk;
              if (v.furnishing !== undefined) body.furnishing = lower(v.furnishing).replace(/\s+/g, '_');
              if (resolved.rent_basis === 'per_sqft' && !(v.area_sqft > 0)) err('area_sqft is required for per_sqft units');
              if (v.capacity !== undefined) body.capacity = v.capacity;
              if (v.gst !== undefined) {
                if (!commercial) warn('gst is only for commercial or mixed use properties and is ignored');
                else if (v.gst === true && !(n((config || {}).gst_rate_bps) > 0)) err('gst is yes but the property has no GST rate, set it in Property settings first');
                else body.gst_override = v.gst;
              }
            }
            if (baseRent !== undefined) body.base_rent_paise = baseRent;
            try { parseBody('room', 'create', body); } catch (e) { err(`unit: ${reason(e)}`); }
            units = bedBased ? capacity : 1;
            if (!messages.some((m) => m.level === 'error') && left !== null) {
              left -= units;
              if (left < 0) err('your plan has no room for these units');
            }
          }
        }
        if (!fKeyKnown(floors, fKey) && plan === 'create' && !messages.some((m) => m.level === 'error')) {
          floors.set(fKey, { public_id: null, label: floorLabelOf(v), planned: true });
          warn(`floor ${floorLabelOf(v)} will be created`);
        }
        if (!messages.some((m) => m.level === 'error')) rooms.set(rKey, { public_id: null, planned: true });
      }
    }
    const hasError = messages.some((m) => m.level === 'error');
    const status = hasError ? 'error' : plan === 'match' ? 'skipped' : messages.some((m) => m.level === 'warning') ? 'warning' : 'ok';
    return { row_number: rowNumber, status, messages, mapped: v, body: hasError || plan === 'match' ? null : body, plan: hasError ? null : plan, units };
  });
}
const fKeyKnown = (floors, key) => floors.has(key);

async function evaluate(owner, batch) {
  if (batch.kind === 'properties') return evaluateProperties(owner, batch);
  const property = await loadProperty(owner, batch.property_public_id);
  return evaluateRooms(owner, property, batch);
}

function summarise(results) {
  const s = { total: results.length, ok: 0, warning: 0, error: 0, skipped: 0, created: 0, will_create: 0, will_match: 0 };
  for (const r of results) {
    s[r.status] += 1;
    if (r.plan === 'create') s.will_create += 1;
    if (r.plan === 'match') s.will_match += 1;
  }
  return s;
}

const slim = (r) => ({ row_number: r.row_number, status: r.status, messages: r.messages, mapped: r.mapped, plan: r.plan, body: r.body, result: r.result || null });

async function storeResults(batch, results) {
  await pool.query('UPDATE `structure_import` SET `results_json` = ? WHERE `id` = ? AND `owner_account_id` = ?', [JSON.stringify(results.map(slim)), batch.id, batch.owner_account_id]);
}

async function preview(owner, batch) {
  const results = await evaluate(owner, batch);
  await storeResults(batch, results);
  const fresh = await loadBatch(owner, batch.public_id);
  return { import: serializeBatch(fresh), mapping: mappingView(fresh), summary: summarise(results) };
}

// ---- create ----

function checkBody(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
  return body;
}

async function createImport(owner, body, file, ctx) {
  const input = checkBody(body || {}, ['kind', 'property_id']);
  if (!KINDS.includes(input.kind)) throw propError(400, `kind must be one of: ${KINDS.join(', ')}`);
  let property = null;
  if (input.kind === 'rooms') {
    if (typeof input.property_id !== 'string' || !isUuid(input.property_id)) throw propError(400, 'property_id is invalid');
    property = await loadProperty(owner, input.property_id.toLowerCase());
    if (property.status !== 'active') throw propError(409, 'this property is inactive');
  } else if (input.property_id !== undefined && input.property_id !== '') throw propError(400, 'field not allowed: property_id');
  if (!file || !file.buffer) throw propError(400, 'the file is required, send it as "file"');

  const parsed = parseFile(file.buffer, file.originalname);
  const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const filename = String(file.originalname || 'import').replace(/[^\w.\- ()]/g, '_').slice(0, 200);
  const propId = property ? property.id : null;

  const [[draft]] = await pool.query(
    "SELECT `public_id` FROM `structure_import` WHERE `owner_account_id` = ? AND `kind` = ? AND `property_id` <=> ? AND `file_sha256` = ? AND `status` = 'draft' ORDER BY `id` DESC LIMIT 1",
    [owner, input.kind, propId, sha]);
  if (draft) return { ...(await preview(owner, await loadBatch(owner, draft.public_id))), reused: true };

  const publicId = newPublicId();
  await pool.query(
    `INSERT INTO \`structure_import\` (\`public_id\`, \`owner_account_id\`, \`kind\`, \`property_id\`, \`original_filename\`, \`file_sha256\`, \`status\`, \`headers_json\`, \`mapping_json\`, \`rows_json\`, \`total_rows\`, \`created_by_user_id\`)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
    [publicId, owner, input.kind, propId, filename, sha, JSON.stringify(parsed.headers), JSON.stringify(autoMap(parsed.headers, input.kind)), JSON.stringify(parsed.rows), parsed.rows.length, ctx && ctx.actorUserId ? ctx.actorUserId : null]);
  return { ...(await preview(owner, await loadBatch(owner, publicId))), reused: false };
}

async function getImport(owner, publicId) {
  const batch = await loadBatch(owner, publicId);
  if (batch.status === 'draft') return preview(owner, batch);
  const results = batch.results || [];
  const statusCounts = {};
  for (const r of results) statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
  return { import: serializeBatch(batch), mapping: mappingView(batch), summary: summarise(results), status_counts: statusCounts };
}

async function listRows(owner, publicId, query) {
  const batch = await loadBatch(owner, publicId);
  const status = single(query.status, 'status');
  if (status !== undefined && status !== '' && !ROW_STATUSES.includes(status)) throw propError(400, `status must be one of: ${ROW_STATUSES.join(', ')}`);
  const pageRaw = single(query.page, 'page');
  if (pageRaw !== undefined && !/^[1-9]\d{0,5}$/.test(pageRaw)) throw propError(400, 'page must be a whole number of 1 or more');
  const page = pageRaw === undefined ? 1 : n(pageRaw);
  const size = 50;
  const all = (batch.results || []).filter((r) => !status || r.status === status);
  const view = (r) => ({ row_number: r.row_number, status: r.status, messages: r.messages, name: r.mapped.name || r.mapped.unit_name || null, type: r.mapped.type || null, floor: batch.kind === 'rooms' ? floorLabelOf(r.mapped) : null, result: r.result });
  return { items: all.slice((page - 1) * size, page * size).map(view), page, page_size: size, total: all.length };
}

async function patchMapping(owner, publicId, body) {
  const input = checkBody(body, ['mapping']);
  const batch = await loadBatch(owner, publicId);
  if (batch.status !== 'draft') throw propError(409, 'this import is no longer a draft');
  if (input.mapping === null || typeof input.mapping !== 'object' || Array.isArray(input.mapping)) throw propError(400, 'mapping must be an object like {"0": "name"}');
  const mapping = [...batch.mapping_json];
  for (const [key, field] of Object.entries(input.mapping)) {
    if (!/^\d{1,3}$/.test(key) || n(key) >= mapping.length) throw propError(400, `column ${String(key).slice(0, 10)} does not exist`);
    if (field !== null && (typeof field !== 'string' || !sf.fieldNames(batch.kind).includes(field))) throw propError(400, `field ${String(field).slice(0, 30)} is not available for this import`);
    mapping[n(key)] = field;
  }
  const used = mapping.filter(Boolean);
  if (new Set(used).size !== used.length) throw propError(400, 'two columns can not fill the same field');
  await pool.query('UPDATE `structure_import` SET `mapping_json` = ? WHERE `id` = ? AND `owner_account_id` = ?', [JSON.stringify(mapping), batch.id, owner]);
  return preview(owner, await loadBatch(owner, publicId));
}

// ---- commit ----

const tag = (publicId, action) => ({ public_id: publicId, action });

async function applyProperty(owner, item, ctx) {
  const made = await propertiesService.createProperty(owner, item.body, ctx);
  return { property: tag(made.property.public_id, 'created'), building: tag(made.default_building.public_id, 'created') };
}

async function applyRoom(owner, property, item, ctx) {
  const out = {};
  const label = floorLabelOf(item.mapped);
  const findFloor = async () => (await pool.query(
    `SELECT f.public_id FROM \`floor\` f JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND f.owner_account_id = ? AND f.label = ? LIMIT 1`, [property.id, owner, label]))[0][0] || null;
  let floor = await findFloor();
  if (floor) out.floor = tag(floor.public_id, 'matched');
  else {
    try {
      const made = await propertiesService.createFloor(owner, property.building_public_id, { label, sort_order: item.mapped.floor_number !== undefined ? Math.max(0, item.mapped.floor_number) : 0 }, ctx);
      out.floor = tag(made.public_id, 'created');
      floor = { public_id: made.public_id };
    } catch (e) {
      const again = e.status === 409 ? await findFloor() : null;
      if (!again) throw e;
      floor = again; out.floor = tag(again.public_id, 'matched');
    }
  }
  const madeRoom = await propertiesService.createRoom(owner, floor.public_id, item.body, ctx);
  out.room = tag(madeRoom.room.public_id, 'created');
  out.beds = (madeRoom.beds || []).map((b) => b.public_id);
  return out;
}

async function commitImport(owner, publicId, body, ctx) {
  const input = checkBody(body || {}, ['selection']);
  const selection = input.selection === undefined ? 'valid_only' : input.selection;
  if (!['valid_only', 'strict'].includes(selection)) throw propError(400, 'selection must be valid_only or strict');
  const batch = await loadBatch(owner, publicId);
  if (batch.status !== 'draft') throw propError(409, batch.status === 'committed' || batch.status === 'committing' ? 'this import was already committed' : `this import is ${batch.status} and can not be committed`);

  // Checked again against the state right now: anything that changed since the preview is caught here, row by row.
  const results = await evaluate(owner, batch);
  const summary = summarise(results);
  if (selection === 'strict' && summary.error > 0) throw propError(409, `strict import refused: ${summary.error} ${summary.error === 1 ? 'row has' : 'rows have'} errors`);
  const todo = results.filter((r) => r.status === 'ok' || r.status === 'warning');
  if (todo.length === 0 && summary.skipped === 0) throw propError(409, 'no row can be imported, fix the errors and upload again');
  const [lock] = await pool.query("UPDATE `structure_import` SET `status` = 'committing' WHERE `id` = ? AND `owner_account_id` = ? AND `status` = 'draft'", [batch.id, owner]);
  if (lock.affectedRows !== 1) throw propError(409, 'this import was already committed');

  const property = batch.kind === 'rooms' ? await loadProperty(owner, batch.property_public_id) : null;
  const counts = batch.kind === 'properties' ? { properties: { created: 0, matched: 0 } } : { floors: { created: 0, matched: 0 }, rooms: { created: 0, matched: 0 }, beds: { created: 0 } };
  let failed = 0;
  try {
    for (const item of results) {
      if (item.status === 'skipped') {
        item.result = null;
        if (batch.kind === 'properties') counts.properties.matched += 1; else counts.rooms.matched += 1;
        continue;
      }
      if (item.status === 'error') continue;
      try {
        item.result = batch.kind === 'properties' ? await applyProperty(owner, item, ctx) : await applyRoom(owner, property, item, ctx);
        item.status = 'created';
        if (batch.kind === 'properties') counts.properties.created += 1;
        else {
          counts.rooms.created += 1;
          counts.floors[item.result.floor.action === 'created' ? 'created' : 'matched'] += 1;
          counts.beds.created += item.result.beds.length;
        }
      } catch (err) {
        failed += 1;
        item.status = 'error';
        item.messages = [...item.messages, msg('error', err.publicMessage || 'this row could not be imported')];
        if (!err.publicMessage) console.error(`structure import row failed code=${err.code || err.name}`);
      }
    }
  } catch (err) {
    await pool.query("UPDATE `structure_import` SET `status` = 'failed', `counts_json` = ? WHERE `id` = ?", [JSON.stringify(counts), batch.id]);
    logSystemEvent({ ownerAccountId: owner, requestId: ctx && ctx.requestId }, { source: 'import', level: 'error', code: 'import.failed', message: 'A structure import stopped with an error', metadata: { batch: batch.public_id, kind: batch.kind } });
    throw err;
  }
  await pool.query("UPDATE `structure_import` SET `status` = 'committed', `committed_at` = UTC_TIMESTAMP(), `counts_json` = ?, `results_json` = ? WHERE `id` = ?", [JSON.stringify(counts), JSON.stringify(results.map(slim)), batch.id]);
  const bad = results.filter((r) => r.status === 'error').length;
  const made = batch.kind === 'properties' ? counts.properties.created : counts.rooms.created;
  await audit.record(ctx, {
    action: ACTIONS.STRUCTURE_IMPORT_COMMITTED, entityType: 'import', entityPublicId: batch.public_id, propertyPublicId: batch.property_public_id || undefined,
    summary: batch.kind === 'properties' ? `Imported ${made} ${made === 1 ? 'property' : 'properties'} from a file` : `Imported ${made} ${made === 1 ? 'room' : 'rooms'} with ${counts.beds.created} beds into ${audit.quote(batch.property_name)}`,
    changes: { kind: { from: null, to: batch.kind }, created: { from: null, to: JSON.stringify(counts) }, rows_failed: { from: null, to: bad } },
  });
  logSystemEvent({ ownerAccountId: owner, requestId: ctx && ctx.requestId }, {
    source: 'import', level: bad > 0 ? 'warn' : 'info', code: 'import.committed', message: `Structure import finished: ${made} created, ${bad} with errors`,
    metadata: { batch: batch.public_id, kind: batch.kind, rows_total: results.length, rows_failed: bad, counts },
  });
  return { import: serializeBatch(await loadBatch(owner, publicId)), counts, rows_failed: bad };
}

// ---- files ----

async function templateFile(owner, query) {
  const kind = single(query.kind, 'kind');
  if (!KINDS.includes(kind)) throw propError(400, `kind must be one of: ${KINDS.join(', ')}`);
  let type = null;
  if (kind === 'rooms') {
    const pid = single(query.property_id, 'property_id');
    if (!isUuid(pid)) throw propError(400, 'property_id is invalid');
    type = (await loadProperty(owner, pid.toLowerCase())).type;
  }
  const format = single(query.format, 'format') || 'csv';
  if (!['csv', 'xlsx'].includes(format)) throw propError(400, 'format must be csv or xlsx');
  const stamp = `crawlup-import-${kind}${type ? `-${type}` : ''}`;
  const header = [sf.templateColumns(kind, type)];
  if (format === 'csv') return { filename: `${stamp}.csv`, type: 'text/csv; charset=utf-8', body: Buffer.from(files.toCsv(header)) };
  return { filename: `${stamp}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: files.toXlsx([['Import', header], ['Help', sf.helpRows(kind, type)]]) };
}

function resultRows(batch) {
  const results = batch.results || [];
  if (batch.kind === 'properties') {
    const out = [['row', 'status', 'message', 'name', 'type', 'property_id', 'property_result', 'building_id']];
    for (const r of results) out.push([r.row_number, r.status, r.messages.map((m) => m.text).join('; '), r.mapped.name || '', r.mapped.type || '', r.result ? r.result.property.public_id : '', r.result ? r.result.property.action : '', r.result ? r.result.building.public_id : '']);
    return out;
  }
  const out = [['row', 'status', 'message', 'floor', 'unit', 'floor_id', 'floor_result', 'room_id', 'room_result', 'bed_ids']];
  for (const r of results) {
    const x = r.result || {};
    out.push([r.row_number, r.status, r.messages.map((m) => m.text).join('; '), floorLabelOf(r.mapped), r.mapped.unit_name || '', x.floor ? x.floor.public_id : '', x.floor ? x.floor.action : '', x.room ? x.room.public_id : '', x.room ? x.room.action : '', (x.beds || []).join(' ')]);
  }
  return out;
}

async function resultFile(owner, publicId, kind) {
  const batch = await loadBatch(owner, publicId);
  const base = `crawlup-import-${batch.kind}-${batch.public_id.slice(0, 8)}`;
  if (kind === 'errors') {
    const out = [[...batch.headers_json, 'messages']];
    (batch.results || []).forEach((r, i) => {
      if (r.status !== 'error' && !r.messages.some((m) => m.level === 'warning' || m.level === 'error')) return;
      out.push([...batch.rows[i], r.messages.map((m) => `${m.level}: ${m.text}`).join('; ')]);
    });
    return { filename: `${base}-errors.csv`, type: 'text/csv; charset=utf-8', body: Buffer.from(files.toCsv(out)) };
  }
  const data = resultRows(batch);
  if (kind === 'xlsx') return { filename: `${base}-result.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: files.toXlsx([['Result', data]]) };
  return { filename: `${base}-result.csv`, type: 'text/csv; charset=utf-8', body: Buffer.from(files.toCsv(data)) };
}

module.exports = { createImport, getImport, listRows, patchMapping, commitImport, templateFile, resultFile };
