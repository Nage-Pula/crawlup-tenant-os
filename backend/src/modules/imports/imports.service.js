'use strict';

// Bulk import (Brick IM1): one small file sets up a whole property. Nothing is created until the owner sees the preview and presses
// Import. The commit creates floors, rooms, beds, tenants and tenancies THROUGH THE SAME SERVICES the Add floor, Add room, Add tenant
// and Assign screens use, top down by natural key, so every rule applies unchanged and a second import creates nothing new.

const crypto = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { newPublicId, isUuid } = require('../../utils/ids');
const { queryLimit, single } = require('../tenancy/validate');
const propertiesService = require('../properties/properties.service');
const tenantsService = require('../tenancy/tenants.service');
const tenanciesService = require('../tenancy/tenancies.service');
const ist = require('../../utils/ist');
const { parseFile, MAX_ROWS } = require('./parse');
const { FIELDS, FIELD_NAMES, fieldsFor, requiredFor, fieldForHeader, headerKey, MODES, maskIdCell, isBlank } = require('./fieldMap');
const { evaluateBatch, bedKey, floorLabelOf, lower } = require('./evaluate');
const files = require('./exports');
const undo = require('./undo');

const n = Number;
const CHUNK = 100;
const MODE_LIST = MODES;
const ON_EXISTING = ['skip', 'update_names'];
const ROW_STATUSES = ['ok', 'warning', 'error', 'skipped', 'created'];
const iso = (v) => (v ? (v instanceof Date ? v.toISOString() : new Date(v).toISOString()) : null);
const json = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? JSON.parse(v) : v);
const notFound = (what = 'import') => propError(404, `${what} not found`);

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

async function loadBatch(owner, publicId, db = pool) {
  const [[b]] = await db.query(
    `SELECT ib.*, p.public_id AS property_public_id, p.name AS property_name, p.type AS property_type FROM \`import_batch\` ib
       JOIN \`property\` p ON p.id = ib.property_id AND p.owner_account_id = ib.owner_account_id
      WHERE ib.public_id = ? AND ib.owner_account_id = ? LIMIT 1`, [uuidParam(publicId, 'import'), owner]);
  if (!b) throw notFound('import');
  b.mapping_json = json(b.mapping_json);
  b.headers_json = json(b.headers_json);
  b.created_counts = json(b.created_counts);
  return b;
}

async function loadRows(batchId, db = pool) {
  const [rows] = await db.query('SELECT * FROM `import_row` WHERE `batch_id` = ? ORDER BY `row_number`', [batchId]);
  return rows.map((r) => ({ ...r, raw_json: json(r.raw_json), mapped_json: json(r.mapped_json), messages_json: json(r.messages_json) || [], result_json: json(r.result_json) }));
}

// ---- mapping ----

function autoMap(headers, mode) {
  const mapping = headers.map(() => null);
  const taken = new Map();
  const ambiguous = [];
  headers.forEach((h, i) => {
    const f = fieldForHeader(h, mode);
    if (!f) return;
    if (taken.has(f)) { ambiguous.push({ field: f, columns: [taken.get(f), i] }); return; }
    taken.set(f, i);
    mapping[i] = f;
  });
  return { mapping, ambiguous };
}

function headerFingerprint(headers) {
  return crypto.createHash('sha256').update(headers.map(headerKey).join('|')).digest('hex');
}

function mappingView(batch, rows) {
  const headers = batch.headers_json;
  const mapping = batch.mapping_json;
  const mode = batch.mode;
  const mapped = new Set(mapping.filter(Boolean));
  const missing = requiredFor(mode).filter((f) => !mapped.has(f));
  const sample = rows.slice(0, 3).map((r) => r.raw_json);
  const dup = [];
  mapping.forEach((f, i) => { if (!f) { const guess = fieldForHeader(headers[i], mode); if (guess && mapped.has(guess)) dup.push({ column: i, header: headers[i], field: guess }); } });
  return {
    columns: headers.map((h, i) => ({ index: i, header: h, field: mapping[i], sample: sample.map((s) => s[i]).filter((x) => !isBlank(x)).slice(0, 3) })),
    fields: fieldsFor(mode).map((f) => ({ field: f, required: requiredFor(mode).includes(f), saved_to: FIELDS[f].table })),
    missing_required: missing,
    ambiguous: dup,
    needs_mapping: missing.length > 0 || dup.length > 0,
  };
}

// ---- serialising ----

function serializeBatch(b) {
  return {
    public_id: b.public_id, property: { public_id: b.property_public_id, name: b.property_name, type: b.property_type },
    mode: b.mode, on_existing: b.on_existing, original_filename: b.original_filename, status: b.status,
    total_rows: n(b.total_rows), valid_rows: n(b.valid_rows), created_counts: b.created_counts || null,
    created_at: iso(b.created_at), committed_at: iso(b.committed_at), reversed_at: iso(b.reversed_at),
  };
}

function serializeRow(r) {
  const m = r.mapped_json || {};
  return {
    row_number: r.row_number, status: r.status, messages: r.messages_json || [],
    name: m.name || null, phone: m.phone || null, floor: m.floor_name || null, unit: m.unit_name || null, bed: m.bed || null,
    result: r.result_json && r.result_json.entities ? r.result_json.entities : null,
  };
}

// ---- validate and store ----

async function revalidate(owner, batch, rows) {
  const property = await loadProperty(owner, batch.property_public_id);
  const { results, summary } = await evaluateBatch(owner, property, batch, rows);
  summary.committed_counts = undefined;
  return { property, results, summary };
}

async function storeValidation(batch, results) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const r of results) {
      await conn.query('UPDATE `import_row` SET `mapped_json` = ?, `status` = ?, `messages_json` = ? WHERE `id` = ?', [JSON.stringify(r.mapped), r.status, JSON.stringify(r.messages), r.row.id]);
    }
    const valid = results.filter((r) => r.status !== 'error').length;
    await conn.query('UPDATE `import_batch` SET `valid_rows` = ? WHERE `id` = ?', [valid, batch.id]);
    await conn.commit();
  } catch (e) {
    try { await conn.rollback(); } catch (_x) { /* original error wins */ }
    throw e;
  } finally { conn.release(); }
}

async function previewOf(owner, batch) {
  const rows = await loadRows(batch.id);
  const { results, summary } = await revalidate(owner, batch, rows);
  await storeValidation(batch, results);
  const [fresh] = await Promise.all([loadBatch(owner, batch.public_id)]);
  return { import: serializeBatch(fresh), mapping: mappingView(fresh, rows), summary };
}

// ---- create ----

function parseBodyFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
  return body;
}

async function createImport(owner, body, file, ctx) {
  const input = parseBodyFields(body || {}, ['property_id', 'mode', 'on_existing']);
  if (typeof input.property_id !== 'string' || !isUuid(input.property_id)) throw propError(400, 'property_id is invalid');
  const property = await loadProperty(owner, input.property_id.toLowerCase());
  if (!MODE_LIST.includes(input.mode)) throw propError(400, `mode must be one of: ${MODE_LIST.join(', ')}`);
  const onExisting = input.on_existing === undefined ? 'skip' : input.on_existing;
  if (!ON_EXISTING.includes(onExisting)) throw propError(400, `on_existing must be one of: ${ON_EXISTING.join(', ')}`);
  if (property.status !== 'active') throw propError(409, 'this property is inactive');
  if (!file || !file.buffer) throw propError(400, 'the file is required, send it as "file"');

  const parsed = parseFile(file.buffer, file.originalname);
  const sha = crypto.createHash('sha256').update(file.buffer).digest('hex');
  const filename = String(file.originalname || 'import').replace(/[^\w.\- ()]/g, '_').slice(0, 200);

  // The same file again for the same property while a draft of it exists: reuse the draft, never keep a second one.
  const [[draft]] = await pool.query(
    "SELECT `public_id` FROM `import_batch` WHERE `owner_account_id` = ? AND `property_id` = ? AND `file_sha256` = ? AND `status` = 'draft' ORDER BY `id` DESC LIMIT 1", [owner, property.id, sha]);
  if (draft) {
    await pool.query("UPDATE `import_batch` SET `mode` = ?, `on_existing` = ? WHERE `public_id` = ? AND `owner_account_id` = ?", [input.mode, onExisting, draft.public_id, owner]);
    const batch = await loadBatch(owner, draft.public_id);
    const { mapping } = autoMap(batch.headers_json, batch.mode);
    if (batch.mode !== input.mode) { /* mode switched on the reused draft */ }
    await pool.query('UPDATE `import_batch` SET `mapping_json` = ? WHERE `id` = ?', [JSON.stringify(mapping), batch.id]);
    return { ...(await previewOf(owner, await loadBatch(owner, draft.public_id))), reused: true };
  }

  // A remembered mapping for this owner and this header row comes first, then the automatic one.
  const fingerprint = headerFingerprint(parsed.headers);
  const [[pref]] = await pool.query('SELECT `mapping_json` FROM `import_mapping_pref` WHERE `owner_account_id` = ? AND `header_key` = ? LIMIT 1', [owner, fingerprint]);
  let mapping = autoMap(parsed.headers, input.mode).mapping;
  if (pref) {
    const saved = json(pref.mapping_json);
    if (Array.isArray(saved) && saved.length === parsed.headers.length) mapping = saved.map((f) => (f && FIELDS[f] && FIELDS[f].modes.includes(input.mode) ? f : null));
  }

  const publicId = newPublicId();
  const batchId = await withTransaction(async (conn) => {
    const [res] = await conn.query(
      `INSERT INTO \`import_batch\` (\`public_id\`, \`owner_account_id\`, \`property_id\`, \`mode\`, \`original_filename\`, \`file_sha256\`, \`status\`, \`on_existing\`, \`headers_json\`, \`mapping_json\`, \`total_rows\`, \`created_by_user_id\`)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
      [publicId, owner, property.id, input.mode, filename, sha, onExisting, JSON.stringify(parsed.headers), JSON.stringify(mapping), parsed.rows.length, ctx && ctx.actorUserId ? ctx.actorUserId : null]);
    const values = parsed.rows.map((r, i) => [res.insertId, owner, i + 2, JSON.stringify(r)]);
    for (let i = 0; i < values.length; i += 500) {
      await conn.query('INSERT INTO `import_row` (`batch_id`, `owner_account_id`, `row_number`, `raw_json`) VALUES ?', [values.slice(i, i + 500)]);
    }
    return res.insertId;
  });
  const batch = await loadBatch(owner, publicId);
  void batchId;
  return { ...(await previewOf(owner, batch)), reused: false };
}

// ---- reads ----

async function listImports(owner, query) {
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');
  const where = ['ib.`owner_account_id` = ?'];
  const params = [owner];
  if (query.property_id !== undefined && query.property_id !== 'all') {
    const p = await loadProperty(owner, uuidParam(query.property_id, 'property'));
    where.push('ib.`property_id` = ?'); params.push(p.id);
  }
  if (before !== undefined && before !== '') {
    if (!isUuid(before)) throw propError(400, 'before is not a valid cursor');
    const [[cur]] = await pool.query('SELECT `id` FROM `import_batch` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), owner]);
    if (!cur) throw propError(400, 'before is not a valid cursor');
    where.push('ib.`id` < ?'); params.push(cur.id);
  }
  const [rows] = await pool.query(
    `SELECT ib.*, p.public_id AS property_public_id, p.name AS property_name, p.type AS property_type FROM \`import_batch\` ib JOIN \`property\` p ON p.id = ib.property_id AND p.owner_account_id = ib.owner_account_id
      WHERE ${where.join(' AND ')} ORDER BY ib.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit).map((b) => serializeBatch({ ...b, created_counts: json(b.created_counts) }));
  return { items: page, next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

async function getImport(owner, publicId) {
  const batch = await loadBatch(owner, publicId);
  const rows = await loadRows(batch.id);
  const statusCounts = {};
  for (const r of rows) statusCounts[r.status] = (statusCounts[r.status] || 0) + 1;
  const out = { import: serializeBatch(batch), mapping: mappingView(batch, rows), status_counts: statusCounts };
  if (batch.status === 'draft') {
    const { results, summary } = await revalidate(owner, batch, rows);
    await storeValidation(batch, results);
    out.summary = summary;
  }
  return out;
}

async function listRows(owner, publicId, query) {
  const batch = await loadBatch(owner, publicId);
  const status = single(query.status, 'status');
  if (status !== undefined && status !== '' && !ROW_STATUSES.includes(status)) throw propError(400, `status must be one of: ${ROW_STATUSES.join(', ')}`);
  const pageRaw = single(query.page, 'page');
  if (pageRaw !== undefined && !/^[1-9]\d{0,5}$/.test(pageRaw)) throw propError(400, 'page must be a whole number of 1 or more');
  const page = pageRaw === undefined ? 1 : n(pageRaw);
  const size = 50;
  const where = ['`batch_id` = ?']; const params = [batch.id];
  if (status) { where.push('`status` = ?'); params.push(status); }
  const [[cnt]] = await pool.query(`SELECT COUNT(*) AS c FROM \`import_row\` WHERE ${where.join(' AND ')}`, params);
  const [rows] = await pool.query(`SELECT * FROM \`import_row\` WHERE ${where.join(' AND ')} ORDER BY \`row_number\` LIMIT ? OFFSET ?`, [...params, size, (page - 1) * size]);
  return {
    items: rows.map((r) => serializeRow({ ...r, mapped_json: json(r.mapped_json), messages_json: json(r.messages_json) || [], result_json: json(r.result_json) })),
    page, page_size: size, total: n(cnt.c),
  };
}

// ---- mapping change ----

async function patchMapping(owner, publicId, body) {
  const input = parseBodyFields(body, ['mapping', 'remember']);
  const batch = await loadBatch(owner, publicId);
  if (batch.status !== 'draft') throw propError(409, 'this import is no longer a draft');
  if (input.mapping === null || typeof input.mapping !== 'object' || Array.isArray(input.mapping)) throw propError(400, 'mapping must be an object like {"0": "name"}');
  if (input.remember !== undefined && typeof input.remember !== 'boolean') throw propError(400, 'remember must be true or false');
  const mapping = [...batch.mapping_json];
  let idChanged = false;
  for (const [key, field] of Object.entries(input.mapping)) {
    if (!/^\d{1,3}$/.test(key) || n(key) >= mapping.length) throw propError(400, `column ${String(key).slice(0, 10)} does not exist`);
    if (field !== null && (typeof field !== 'string' || !FIELDS[field] || !FIELDS[field].modes.includes(batch.mode))) throw propError(400, `field ${String(field).slice(0, 30)} is not available in ${batch.mode} mode`);
    mapping[n(key)] = field;
    if (field === 'id_number') idChanged = true;
  }
  const used = mapping.filter(Boolean);
  if (new Set(used).size !== used.length) throw propError(400, 'two columns can not fill the same field');
  await pool.query('UPDATE `import_batch` SET `mapping_json` = ? WHERE `id` = ?', [JSON.stringify(mapping), batch.id]);
  if (idChanged) {
    // A column now holds ID numbers: cut every value of it to ****last4 in the stored rows.
    const col = mapping.indexOf('id_number');
    const rows = await loadRows(batch.id);
    for (const r of rows) {
      const raw = r.raw_json; raw[col] = maskIdCell(raw[col]);
      await pool.query('UPDATE `import_row` SET `raw_json` = ? WHERE `id` = ?', [JSON.stringify(raw), r.id]);
    }
  }
  if (input.remember) {
    await pool.query(
      'INSERT INTO `import_mapping_pref` (`owner_account_id`, `header_key`, `mapping_json`) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE `mapping_json` = VALUES(`mapping_json`)',
      [owner, headerFingerprint(batch.headers_json), JSON.stringify(mapping)]);
  }
  return previewOf(owner, await loadBatch(owner, publicId));
}

// ---- commit ----

const tag = (entity, action) => ({ public_id: entity.public_id, action });

async function applyRow(owner, property, ctx, item, mode, onExisting, caches) {
  const v = item.mapped;
  const entities = {};
  const createdBeds = [];
  const out = { entities, created_beds: createdBeds };
  let created = false;

  // Tenant first for Contacts, then the structure and tenancy for Full. A failure keeps what was already made in `out` so undo can find it.
  try {
    const tenantInfo = await findOrCreateTenant(owner, ctx, item, onExisting);
    entities.tenant = tag(tenantInfo.tenant, tenantInfo.created ? 'created' : 'matched');
    created = created || tenantInfo.created;
    if (mode === 'contacts') return { out, created };

    const label = floorLabelOf(v);
    let floor = await findFloor(owner, property, label);
    if (!floor) {
      const made = await propertiesService.createFloor(owner, property.building_public_id, { label, sort_order: v.floor_number !== undefined ? v.floor_number : 0 }, ctx).catch(async (e) => {
        if (e.status === 409) { const again = await findFloor(owner, property, label); if (again) return { reuse: again }; }
        throw e;
      });
      if (made.reuse) floor = made.reuse; else { floor = { id: null, public_id: made.public_id, label }; entities.floor = tag(made, 'created'); created = true; }
    }
    if (!entities.floor) entities.floor = tag(floor, 'matched');

    let room = await findRoom(owner, floor, v.unit_name);
    let roomIsNew = false;
    if (!room) {
      const body = { ...item.roomBody };
      const madeRoom = await propertiesService.createRoom(owner, floor.public_id, body, ctx).catch(async (e) => {
        if (e.status === 409) { const again = await findRoom(owner, floor, v.unit_name); if (again) return { reuse: again }; }
        throw e;
      });
      if (madeRoom.reuse) room = madeRoom.reuse;
      else {
        roomIsNew = true;
        room = { id: null, public_id: madeRoom.room.public_id, name: v.unit_name, rent_basis: madeRoom.room.rent_basis };
        for (const b of madeRoom.beds) createdBeds.push(b.public_id);
        entities.room = tag(madeRoom.room, 'created');
        created = true;
        room = (await findRoom(owner, floor, v.unit_name)) || room;
      }
    }
    if (!entities.room) entities.room = tag(room, 'matched');

    let bed = null;
    const bedBased = ['per_bed', 'per_desk'].includes(room.rent_basis);
    if (bedBased) {
      bed = await findBed(owner, room, v.bed);
      if (!bed) {
        const madeBed = await propertiesService.createBed(owner, room.public_id, { label: v.bed, ...(v.bed_rent !== undefined ? { rent_paise: v.bed_rent } : {}) }, ctx);
        bed = { public_id: madeBed.public_id, label: v.bed };
        createdBeds.push(madeBed.public_id);
        entities.bed = tag(madeBed, 'created');
        created = true;
      } else entities.bed = tag(bed, roomIsNew || createdBeds.includes(bed.public_id) ? 'created' : 'matched');
    }

    // Tenancy: an open tenancy of this very tenant on this bed or unit means "already done".
    const open = await findOpenTenancy(owner, room, bed);
    if (open) {
      if (open.tenant_public_id === tenantInfo.tenant.public_id) { entities.tenancy = tag(open, 'matched'); return { out, created }; }
      throw propError(409, bed ? 'this bed already has an open tenancy' : 'this unit already has an open tenancy');
    }
    const tBody = { tenant_id: tenantInfo.tenant.public_id, room_id: room.public_id, start_date: v.start_date };
    if (bed) tBody.bed_id = bed.public_id;
    const explicit = roomIsNew ? undefined : (v.rent !== undefined ? v.rent : v.bed_rent);
    if (explicit !== undefined) tBody.rent_paise = explicit;
    if (v.due_day !== undefined) tBody.due_day = v.due_day;
    if (v.deposit_expected !== undefined) tBody.deposit_expected_paise = v.deposit_expected;
    // The opening balance travels with the tenancy, so both are saved together or not at all.
    if (v.deposit_held > 0) tBody.opening_deposit_paise = v.deposit_held;
    if (v.opening_due > 0) tBody.opening_due_paise = v.opening_due;
    const made = await tenanciesService.createTenancy(owner, tBody, ctx);
    entities.tenancy = tag(made.tenancy, 'created');
    created = true;
    return { out, created };
  } catch (err) {
    err.partial = out;
    throw err;
  }
}

async function findFloor(owner, property, label) {
  const [[f]] = await pool.query(
    `SELECT f.id, f.public_id, f.label FROM \`floor\` f JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id
      WHERE b.property_id = ? AND f.owner_account_id = ? AND f.label = ? LIMIT 1`, [property.id, owner, label]);
  return f || null;
}

async function findRoom(owner, floor, name) {
  const [[r]] = await pool.query('SELECT `id`, `public_id`, `name`, `rent_basis`, `status` FROM `room` WHERE `floor_id` = (SELECT `id` FROM `floor` WHERE `public_id` = ? AND `owner_account_id` = ?) AND `owner_account_id` = ? AND `name` = ? LIMIT 1', [floor.public_id, owner, owner, name]);
  return r || null;
}

async function findBed(owner, room, label) {
  const [beds] = await pool.query('SELECT `id`, `public_id`, `label` FROM `bed` WHERE `room_id` = ? AND `owner_account_id` = ?', [room.id, owner]);
  return beds.find((b) => bedKey(b.label) === bedKey(label)) || null;
}

async function findOpenTenancy(owner, room, bed) {
  const [[t]] = await pool.query(
    `SELECT ty.public_id, te.public_id AS tenant_public_id FROM \`tenancy\` ty JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
      WHERE ty.owner_account_id = ? AND ty.status = 'active' AND ${bed ? 'ty.bed_id = ?' : 'ty.room_id = ? AND ty.bed_id IS NULL'} LIMIT 1`, [owner, bed ? bed.id : room.id]);
  return t || null;
}

async function findOrCreateTenant(owner, ctx, item, onExisting) {
  const body = item.tenantBody;
  let [[row]] = await pool.query('SELECT * FROM `tenant` WHERE `owner_account_id` = ? AND `external_ref` = ? LIMIT 1', [owner, body.external_ref || null]);
  if (!row) [[row]] = await pool.query('SELECT * FROM `tenant` WHERE `owner_account_id` = ? AND `phone` = ? LIMIT 1', [owner, body.phone]);
  if (row) {
    if (row.status !== 'active') throw propError(409, 'this tenant is archived, restore the tenant first');
    const patch = {};
    if (onExisting === 'update_names' && lower(row.name) !== lower(body.name)) patch.name = body.name;
    if (body.external_ref && !row.external_ref) patch.external_ref = body.external_ref;
    if (Object.keys(patch).length) await tenantsService.updateTenant(owner, row.public_id, patch, ctx);
    return { tenant: row, created: false };
  }
  try {
    return { tenant: await tenantsService.createTenant(owner, body, ctx), created: true };
  } catch (e) {
    if (e.status === 409) throw propError(409, e.publicMessage);
    throw e;
  }
}

function emptyCounts() {
  const c = () => ({ created: 0, matched: 0 });
  return { floors: c(), rooms: c(), beds: c(), tenants: c(), tenancies: c(), opening_deposits: 0, opening_dues: 0 };
}

async function commitImport(owner, publicId, body, ctx) {
  const input = parseBodyFields(body || {}, ['selection', 'on_existing']);
  const selection = input.selection === undefined ? 'valid_only' : input.selection;
  if (!['valid_only', 'strict'].includes(selection)) throw propError(400, 'selection must be valid_only or strict');
  if (input.on_existing !== undefined && !ON_EXISTING.includes(input.on_existing)) throw propError(400, `on_existing must be one of: ${ON_EXISTING.join(', ')}`);
  let batch = await loadBatch(owner, publicId);
  if (batch.status !== 'draft') throw propError(409, batch.status === 'committed' || batch.status === 'committing' ? 'this import was already committed' : `this import is ${batch.status} and can not be committed`);
  if (input.on_existing) { await pool.query('UPDATE `import_batch` SET `on_existing` = ? WHERE `id` = ?', [input.on_existing, batch.id]); batch = await loadBatch(owner, publicId); }

  // Check again against the state of the property right now: what changed since the preview is caught here, row by row.
  const rows = await loadRows(batch.id);
  const { property, results, summary } = await revalidate(owner, batch, rows);
  if (selection === 'strict' && summary.error > 0) throw propError(409, `strict import refused: ${summary.error} ${summary.error === 1 ? 'row has' : 'rows have'} errors`);
  const todo = results.filter((r) => r.status !== 'error');
  if (todo.length === 0) throw propError(409, 'no row can be imported, fix the errors and upload again');

  // Only one request can move a draft to committing, so a double press is a 409 and never a second run.
  const [lock] = await pool.query("UPDATE `import_batch` SET `status` = 'committing' WHERE `id` = ? AND `owner_account_id` = ? AND `status` = 'draft'", [batch.id, owner]);
  if (lock.affectedRows !== 1) throw propError(409, 'this import was already committed');

  const counts = emptyCounts();
  let failed = 0;
  try {
    for (let i = 0; i < results.length; i += CHUNK) {
      for (const item of results.slice(i, i + CHUNK)) {
        if (item.status === 'error') {
          await pool.query('UPDATE `import_row` SET `mapped_json` = ?, `status` = \'error\', `messages_json` = ? WHERE `id` = ?', [JSON.stringify(item.mapped), JSON.stringify(item.messages), item.row.id]);
          continue;
        }
        item.roomBody = await roomBodyFor(item, batch.mode, property);
        let status; let result; let messages = item.messages;
        try {
          const done = await applyRow(owner, property, ctx, item, batch.mode, batch.on_existing, null);
          result = { entities: done.out.entities, created_beds: done.out.created_beds };
          status = done.created ? 'created' : 'skipped';
          tally(counts, done.out, item.mapped);
        } catch (err) {
          failed += 1;
          status = 'error';
          result = err.partial ? { entities: err.partial.entities, created_beds: err.partial.created_beds } : null;
          if (result) tally(counts, err.partial, null);
          messages = [...messages, { level: 'error', text: err.publicMessage || 'this row could not be imported' }];
          if (!err.publicMessage) console.error(`import row failed code=${err.code || err.name}`);
        }
        await pool.query('UPDATE `import_row` SET `mapped_json` = ?, `status` = ?, `messages_json` = ?, `result_json` = ? WHERE `id` = ?',
          [JSON.stringify(item.mapped), status, JSON.stringify(messages), result ? JSON.stringify(result) : null, item.row.id]);
      }
    }
  } catch (err) {
    await pool.query("UPDATE `import_batch` SET `status` = 'failed', `created_counts` = ? WHERE `id` = ?", [JSON.stringify(counts), batch.id]);
    logSystemEvent({ ownerAccountId: owner, requestId: ctx && ctx.requestId }, { source: 'import', level: 'error', code: 'import.failed', message: 'A bulk import stopped with an error', metadata: { batch: batch.public_id, mode: batch.mode, error: err && (err.code || err.name) } });
    throw err;
  }

  const [[after]] = await pool.query("SELECT COUNT(*) AS bad FROM `import_row` WHERE `batch_id` = ? AND `status` = 'error'", [batch.id]);
  await pool.query("UPDATE `import_batch` SET `status` = 'committed', `committed_at` = UTC_TIMESTAMP(), `created_counts` = ?, `valid_rows` = ? WHERE `id` = ?", [JSON.stringify(counts), todo.length - failed, batch.id]);
  await audit.record(ctx, {
    action: ACTIONS.IMPORT_COMMITTED, entityType: 'import', entityPublicId: batch.public_id, propertyPublicId: batch.property_public_id,
    summary: `Imported ${todo.length - failed} of ${rows.length} rows into ${audit.quote(batch.property_name)}: ${counts.tenants.created} tenants, ${counts.tenancies.created} tenancies, ${counts.rooms.created} rooms`,
    changes: { mode: { from: null, to: batch.mode }, created: { from: null, to: JSON.stringify(counts) }, rows_failed: { from: null, to: n(after.bad) } },
  });
  logSystemEvent({ ownerAccountId: owner, requestId: ctx && ctx.requestId }, {
    source: 'import', level: n(after.bad) > 0 ? 'warn' : 'info', code: 'import.committed',
    message: `Import finished: ${todo.length - failed} of ${rows.length} rows imported, ${n(after.bad)} with errors`,
    metadata: { batch: batch.public_id, mode: batch.mode, rows_total: rows.length, rows_imported: todo.length - failed, rows_failed: n(after.bad), counts },
  });
  return { import: serializeBatch(await loadBatch(owner, publicId)), counts, rows_failed: n(after.bad) };
}

// The body of the room that a row will create. Built here from the validated values so it is the same one the preview checked.
async function roomBodyFor(item, mode, property) {
  if (mode !== 'full') return null;
  const v = item.mapped;
  const unitRules = require('../properties/unitRules');
  const { isBedBasis } = require('../../utils/rentBasis');
  const { SHARING_BEDS } = require('../ratecard/ratecard.service');
  const resolved = unitRules.resolveForCreate(property.type, { unit_category: v.unit_category ? lower(v.unit_category) : undefined, rent_basis: v.rent_basis ? lower(v.rent_basis) : undefined });
  const body = { name: v.unit_name, unit_category: resolved.unit_category, rent_basis: resolved.rent_basis };
  const bedBased = isBedBasis(resolved.rent_basis);
  if (v.rent !== undefined) body.base_rent_paise = v.rent;
  if (bedBased) {
    if (resolved.rent_basis === 'per_bed' && v.sharing && SHARING_BEDS[v.sharing]) body.sharing_type = v.sharing;
    if (resolved.rent_basis === 'per_desk' && v.capacity !== undefined) body.capacity = v.capacity;
    if (v.bed !== undefined && /^\d+$/.test(v.bed)) body.bedLabelStyle = 'numeric';
  } else {
    if (v.area_sqft !== undefined) body.area_sqft = v.area_sqft;
    if (v.bhk !== undefined) body.bhk = v.bhk;
    if (v.furnishing !== undefined) body.furnishing = lower(v.furnishing).replace(/\s+/g, '_');
    if (v.capacity !== undefined) body.capacity = v.capacity;
    if (v.gst !== undefined && ['commercial', 'mixed_use'].includes(property.type)) body.gst_override = v.gst;
  }
  return body;
}

function tally(counts, out, v) {
  const e = out.entities || {};
  const createdBeds = new Set(out.created_beds || []);
  for (const [key, plural] of [['floor', 'floors'], ['room', 'rooms'], ['tenant', 'tenants'], ['tenancy', 'tenancies']]) {
    if (e[key]) counts[plural][e[key].action === 'created' ? 'created' : 'matched'] += 1;
  }
  counts.beds.created += createdBeds.size;
  if (e.bed && !createdBeds.has(e.bed.public_id) && e.bed.action === 'matched') counts.beds.matched += 1;
  if (v && e.tenancy && e.tenancy.action === 'created') {
    if (v.deposit_held > 0) counts.opening_deposits += 1;
    if (v.opening_due > 0) counts.opening_dues += 1;
  }
}

// ---- reverse ----

async function reverseImport(owner, publicId, body, ctx) {
  const input = parseBodyFields(body || {}, ['reason']);
  if (typeof input.reason !== 'string' || input.reason.trim().length === 0 || input.reason.trim().length > 255) throw propError(400, 'reason is required and must be at most 255 characters');
  const reasonText = input.reason.trim();
  return withTransaction(async (conn) => {
    const batch = await loadBatch(owner, publicId, conn);
    const [[locked]] = await conn.query('SELECT `status` FROM `import_batch` WHERE `id` = ? FOR UPDATE', [batch.id]);
    if (locked.status !== 'committed') throw propError(409, locked.status === 'reversed' ? 'this import was already undone' : 'only a committed import can be undone');
    const rows = await loadRows(batch.id, conn);
    const made = { floors: new Set(), rooms: new Set(), beds: new Set(), tenants: new Set(), tenancies: new Set() };
    for (const r of rows) {
      const res = r.result_json;
      if (!res || !res.entities) continue;
      const e = res.entities;
      if (e.floor && e.floor.action === 'created') made.floors.add(e.floor.public_id);
      if (e.room && e.room.action === 'created') made.rooms.add(e.room.public_id);
      if (e.tenant && e.tenant.action === 'created') made.tenants.add(e.tenant.public_id);
      if (e.tenancy && e.tenancy.action === 'created') made.tenancies.add(e.tenancy.public_id);
      for (const b of res.created_beds || []) made.beds.add(b);
    }
    const ids = async (table, set) => {
      if (set.size === 0) return [];
      const [r] = await conn.query(`SELECT \`id\`, \`public_id\` FROM \`${table}\` WHERE \`owner_account_id\` = ? AND \`public_id\` IN (?) FOR UPDATE`, [owner, [...set]]);
      return r;
    };
    const tenancies = await ids('tenancy', made.tenancies);
    const tenants = await ids('tenant', made.tenants);
    const beds = await ids('bed', made.beds);
    const rooms = await ids('room', made.rooms);
    const floors = await ids('floor', made.floors);
    const tIds = tenancies.map((t) => t.id);
    const count = async (sql, params) => n((await conn.query(sql, params))[0][0].c);
    const blockers = [];
    if (tIds.length) {
      const pay = await count('SELECT COUNT(*) AS c FROM `payment` WHERE `owner_account_id` = ? AND `tenancy_id` IN (?)', [owner, tIds]);
      if (pay) blockers.push(`${pay} ${pay === 1 ? 'payment' : 'payments'} recorded against these tenancies`);
      const sub = await count('SELECT COUNT(*) AS c FROM `payment_submission` WHERE `owner_account_id` = ? AND `tenancy_id` IN (?)', [owner, tIds]);
      if (sub) blockers.push(`${sub} payment ${sub === 1 ? 'claim' : 'claims'} from tenants`);
      const util = await count('SELECT COUNT(*) AS c FROM `utility_charge_link` WHERE `owner_account_id` = ? AND `tenancy_id` IN (?)', [owner, tIds]);
      if (util) blockers.push(`${util} utility ${util === 1 ? 'bill' : 'bills'} shared to these tenancies`);
      const ded = await count('SELECT COUNT(*) AS c FROM `tenancy_deposit_deduction` WHERE `owner_account_id` = ? AND `tenancy_id` IN (?)', [owner, tIds]);
      if (ded) blockers.push(`${ded} deposit ${ded === 1 ? 'deduction' : 'deductions'}`);
      const ended = await count("SELECT COUNT(*) AS c FROM `tenancy` WHERE `owner_account_id` = ? AND `id` IN (?) AND `status` = 'ended'", [owner, tIds]);
      if (ended) blockers.push(`${ended} ${ended === 1 ? 'tenancy that has' : 'tenancies that have'} already ended`);
    }
    if (tenants.length) {
      const other = await count('SELECT COUNT(*) AS c FROM `tenancy` WHERE `owner_account_id` = ? AND `tenant_id` IN (?)' + (tIds.length ? ' AND `id` NOT IN (?)' : ''), tIds.length ? [owner, tenants.map((t) => t.id), tIds] : [owner, tenants.map((t) => t.id)]);
      if (other) blockers.push(`${other} ${other === 1 ? 'tenancy' : 'tenancies'} of these tenants outside this import`);
    }
    const outside = async (col, list) => (list.length ? count('SELECT COUNT(*) AS c FROM `tenancy` WHERE `owner_account_id` = ? AND `' + col + '` IN (?)' + (tIds.length ? ' AND `id` NOT IN (?)' : ''), tIds.length ? [owner, list.map((x) => x.id), tIds] : [owner, list.map((x) => x.id)]) : 0);
    const roomUse = (await outside('room_id', rooms)) + (await outside('bed_id', beds));
    if (roomUse) blockers.push(`${roomUse} ${roomUse === 1 ? 'tenancy' : 'tenancies'} on rooms or beds this import created, made after it`);
    if (rooms.length) {
      const extra = await count('SELECT COUNT(*) AS c FROM `bed` WHERE `owner_account_id` = ? AND `room_id` IN (?)' + (beds.length ? ' AND `id` NOT IN (?)' : ''), beds.length ? [owner, rooms.map((r) => r.id), beds.map((b) => b.id)] : [owner, rooms.map((r) => r.id)]);
      const util = await count('SELECT COUNT(*) AS c FROM `utility_account` WHERE `owner_account_id` = ? AND `room_id` IN (?)', [owner, rooms.map((r) => r.id)]);
      if (extra) blockers.push(`${extra} ${extra === 1 ? 'bed' : 'beds'} added to these rooms after the import`);
      if (util) blockers.push(`${util} utility ${util === 1 ? 'account' : 'accounts'} on these rooms`);
    }
    if (floors.length) {
      const stray = await count('SELECT COUNT(*) AS c FROM `room` WHERE `owner_account_id` = ? AND `floor_id` IN (?)' + (rooms.length ? ' AND `id` NOT IN (?)' : ''), rooms.length ? [owner, floors.map((f) => f.id), rooms.map((r) => r.id)] : [owner, floors.map((f) => f.id)]);
      if (stray) blockers.push(`${stray} ${stray === 1 ? 'room' : 'rooms'} on these floors that this import did not create`);
    }
    if (blockers.length) throw propError(409, `this import can not be undone: ${blockers.join('; ')}`);

    // Nothing blocks. The one module allowed to delete ledger rows removes them (undo.js).
    const removed = { tenancies: tenancies.length, tenants: tenants.length, beds: beds.length, rooms: rooms.length, floors: floors.length };
    const usedBedIds = [];
    for (const r of rows) {
      const e = r.result_json && r.result_json.entities;
      if (e && e.tenancy && e.tenancy.action === 'created' && e.bed && e.bed.action === 'matched') usedBedIds.push(e.bed.public_id);
    }
    try {
      await undo.removeBatchData(conn, owner, { tenancyIds: tIds, tenantIds: tenants.map((t) => t.id), bedIds: beds.map((b) => b.id), roomIds: rooms.map((r) => r.id), floorIds: floors.map((f) => f.id), usedBedPublicIds: usedBedIds });
    } catch (e) {
      if (e.code === 'ER_ROW_IS_REFERENCED_2' || e.errno === 1451) throw propError(409, 'this import can not be undone: something else now refers to a room or floor it created');
      throw e;
    }
    await conn.query("UPDATE `import_batch` SET `status` = 'reversed', `reversed_at` = UTC_TIMESTAMP() WHERE `id` = ?", [batch.id]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.IMPORT_REVERSED, entityType: 'import', entityPublicId: batch.public_id, propertyPublicId: batch.property_public_id,
      summary: `Undid import ${audit.quote(batch.original_filename)} in ${audit.quote(batch.property_name)}: removed ${removed.tenants} tenants, ${removed.tenancies} tenancies, ${removed.rooms} rooms`,
      changes: { removed: { from: null, to: JSON.stringify(removed) }, reason: { from: null, to: reasonText } },
    }, conn);
    return { import: serializeBatch(await loadBatch(owner, publicId, conn)), removed };
  });
}

// ---- files ----

async function templateFile(owner, query) {
  const propertyId = single(query.property_id, 'property_id');
  if (!isUuid(propertyId)) throw propError(400, 'property_id is invalid');
  const property = await loadProperty(owner, propertyId.toLowerCase());
  const mode = single(query.mode, 'mode');
  if (!MODE_LIST.includes(mode)) throw propError(400, `mode must be one of: ${MODE_LIST.join(', ')}`);
  const format = single(query.format, 'format') || 'csv';
  if (!['csv', 'xlsx'].includes(format)) throw propError(400, 'format must be csv or xlsx');
  const stamp = `crawlup-import-${mode}-${property.type}`;
  if (format === 'csv') return { filename: `${stamp}.csv`, type: 'text/csv; charset=utf-8', body: Buffer.from(files.toCsv(files.templateRows(mode, property.type))) };
  let [units] = await pool.query(
    `SELECT f.label AS floor, r.id AS rid, r.name AS unit FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id AND f.owner_account_id = r.owner_account_id
       JOIN \`building\` b ON b.id = f.building_id AND b.owner_account_id = f.owner_account_id WHERE b.property_id = ? AND r.owner_account_id = ? ORDER BY f.sort_order, f.id, r.name LIMIT 500`, [property.id, owner]);
  { const order = new Map(); for (const u of units) if (!order.has(u.floor)) order.set(u.floor, order.size); units = require('../../utils/naturalSort').sortNatural(units, (u) => String(order.get(u.floor)).padStart(4, '0'), 'unit'); }
  const [beds] = await pool.query(
    `SELECT bd.room_id, bd.label, (SELECT COUNT(*) FROM \`tenancy\` t WHERE t.bed_id = bd.id AND t.status = 'active') AS busy FROM \`bed\` bd WHERE bd.owner_account_id = ? AND bd.room_id IN (?)`, [owner, units.length ? units.map((u) => u.rid) : [0]]);
  const structure = units.map((u) => ({ floor: u.floor, unit: u.unit, beds: beds.filter((b) => b.room_id === u.rid).map((b) => (n(b.busy) ? `${b.label} (taken)` : `${b.label} (free)`)).join(', ') }));
  return { filename: `${stamp}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: files.toXlsx([['Import', files.templateRows(mode, property.type)], ['Help', files.helpSheet(mode, property.type, structure)]]) };
}

async function resultFile(owner, publicId, kind) {
  const batch = await loadBatch(owner, publicId);
  const rows = await loadRows(batch.id);
  const base = `crawlup-import-${batch.public_id.slice(0, 8)}`;
  if (kind === 'errors') {
    const body = Buffer.from(files.toCsv(files.errorRows(batch.headers_json, rows)));
    return { filename: `${base}-errors.csv`, type: 'text/csv; charset=utf-8', body };
  }
  const data = files.resultRows(rows);
  if (kind === 'xlsx') return { filename: `${base}-result.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: files.toXlsx([['Result', data]]) };
  return { filename: `${base}-result.csv`, type: 'text/csv; charset=utf-8', body: Buffer.from(files.toCsv(data)) };
}

module.exports = { createImport, listImports, getImport, listRows, patchMapping, commitImport, reverseImport, templateFile, resultFile, MAX_ROWS };
