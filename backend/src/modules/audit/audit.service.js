'use strict';

// Audit trail writer and reader. activity_log is APPEND ONLY: this file only INSERTs and SELECTs,
// and no other file touches the table. There is no update or delete path anywhere in the application.
//
// Failure policy: record() is for ordinary events. If the insert fails, the error code is logged and the request carries on,
// because a lost audit line must not undo a property rename. Money and agreement events (payments, tenancies, rent changes,
// deposits) use recordStrict() instead: it throws, and called with the transaction connection it rolls the whole change back,
// so a payment without its audit row can not exist.

const pool = require('../../db/pool');
const { newPublicId } = require('../../utils/ids');
const { isKnownAction } = require('./actions');
const { UUID } = require('../../middleware/requestId');

const SUMMARY_MAX = 255;
const STRING_MAX = 1000;
const SENSITIVE_WORDS = new Set(['password', 'passcode', 'code', 'token', 'hash', 'secret', 'otp', 'authorization']);
// Payment and tax identifiers: the change is logged, the value never is. A prefix such as "config." is ignored.
// reference is the UPI or bank reference of a payment.
const SENSITIVE_KEYS = new Set(['upi_vpa', 'default_upi_vpa', 'gstin', 'reference']);

function truncate(value, max) {
  if (value === null || value === undefined) return null;
  const s = String(value);
  return s.length > max ? s.slice(0, max) : s;
}

// "password_hash", "currentPassword", "devCode" and "token" are sensitive. "pincode" is not.
function isSensitiveKey(key) {
  if (SENSITIVE_KEYS.has(String(key).toLowerCase().split('.').pop())) return true;
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((w) => SENSITIVE_WORDS.has(w));
}

function redactDeep(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > STRING_MAX ? `${value.slice(0, STRING_MAX)}...` : value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth > 4) return null;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redactDeep(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = isSensitiveKey(k) ? '[redacted]' : redactDeep(v, depth + 1);
  }
  return out;
}

// changes is {field: {from, to}}. A sensitive field name keeps the shape but never stores either value.
function cleanChanges(changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return null;
  const out = {};
  for (const [field, change] of Object.entries(changes)) {
    if (isSensitiveKey(field)) out[field] = { from: '[redacted]', to: '[redacted]' };
    else out[field] = { from: redactDeep(change && change.from), to: redactDeep(change && change.to) };
  }
  return Object.keys(out).length > 0 ? out : null;
}

// Builds the audit context from an Express request. Actor fields exist only on signed in requests.
function contextFromRequest(req) {
  const c = req.context || {};
  return {
    ownerAccountId: c.ownerAccountId || null,
    actorUserId:    c.userId || null,
    actorRole:      c.role || null,
    ip:             truncate(req.ip, 45),
    userAgent:      truncate(req.get && req.get('user-agent'), 255),
    requestId:      req.id && UUID.test(req.id) ? req.id : null,
  };
}

// Throws when the row can not be written. db is the pool or, inside a transaction, the transaction connection.
async function insertRow(ctx, { action, entityType, entityPublicId = null, summary, changes = null, propertyPublicId = null }, db) {
  if (!ctx || !ctx.ownerAccountId) throw new Error('missing audit context');
  if (!isKnownAction(action)) throw new Error('unknown audit action');
  if (!entityType) throw new Error('missing entity type');

  const clean = cleanChanges(changes);
  await db.query(
    `INSERT INTO \`activity_log\`
       (\`public_id\`, \`owner_account_id\`, \`actor_user_id\`, \`actor_role\`, \`action\`, \`entity_type\`, \`entity_public_id\`,
        \`property_public_id\`, \`summary\`, \`changes\`, \`ip\`, \`user_agent\`, \`request_id\`, \`created_at\`)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [
      newPublicId(), ctx.ownerAccountId, ctx.actorUserId || null, truncate(ctx.actorRole, 20),
      action, truncate(entityType, 40), entityPublicId || null,
      propertyPublicId && UUID.test(propertyPublicId) ? propertyPublicId.toLowerCase() : null,
      truncate(summary || action, SUMMARY_MAX), clean ? JSON.stringify(clean) : null,
      truncate(ctx.ip, 45), truncate(ctx.userAgent, 255), ctx.requestId && UUID.test(ctx.requestId) ? ctx.requestId : null,
    ]
  );
}

// Never throws: a failed write is logged (the error code only) and the caller carries on. For ordinary events.
async function record(ctx, entry, db = pool) {
  try {
    await insertRow(ctx, entry, db);
    return true;
  } catch (err) {
    // Only the code is logged: the message can carry the values that were being written.
    console.error(`audit record failed action=${entry && entry.action} code=${err.code || err.name}`);
    return false;
  }
}

// Throws when the row can not be written. For money and agreement events, called with the transaction connection:
// the error leaves the transaction, which rolls back the change it describes.
async function recordStrict(ctx, entry, db) {
  if (!db) throw new Error('recordStrict needs the transaction connection');
  await insertRow(ctx, entry, db);
}

// Helpers that turn already validated fields into the {field: {from, to}} shape.

function normalise(value, numeric) {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (numeric && (typeof value === 'string' || typeof value === 'number')) return Number(value);
  return value;
}

function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// Only the listed fields, only those whose value actually changed. numeric lists DECIMAL columns that arrive as strings.
function diffFields(before, after, fields, { numeric = [] } = {}) {
  const out = {};
  for (const field of fields) {
    const isNumeric = numeric.includes(field);
    const from = normalise(before[field], isNumeric);
    const to = normalise(after[field], isNumeric);
    if (!sameValue(from, to)) out[field] = { from, to };
  }
  return out;
}

// For a new record: every listed field that has a value, as {from: null, to: value}.
function createdFields(row, fields, { numeric = [] } = {}) {
  const out = {};
  for (const field of fields) {
    const to = normalise(row[field], numeric.includes(field));
    if (to !== null) out[field] = { from: null, to };
  }
  return out;
}

// For a removed record: the identifying listed fields, as {from: value, to: null}.
function removedFields(row, fields) {
  const out = {};
  for (const field of fields) {
    const from = normalise(row[field], false);
    if (from !== null) out[field] = { from, to: null };
  }
  return out;
}

function hasChanges(changes) {
  return changes && Object.keys(changes).length > 0;
}

function quote(name) {
  return `"${String(name).slice(0, 80)}"`;
}

// Reading

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;
const NAME_PATTERN = /^[a-z][a-z0-9_.]{0,63}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  err.publicMessage = message;
  return err;
}

function single(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw badRequest(`${name} must be a single value`);
  return value;
}

// ISO 8601. A value with no zone is read as UTC. Returns the MySQL DATETIME text, in UTC.
function parseInstant(value, name, edge) {
  const raw = single(value, name);
  if (raw === undefined || raw === '') return undefined;
  // A plain date (2026-03-15) is an IST calendar day: from starts it at 00:00 IST, to ends it at 23:59:59.999 IST.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const d = new Date(`${raw}T${edge === 'end' ? '23:59:59.999' : '00:00:00.000'}+05:30`);
    if (Number.isNaN(d.getTime())) throw badRequest(`${name} must be an ISO 8601 date or time`);
    return d.toISOString().replace('T', ' ').replace('Z', '');
  }
  if (!INSTANT_PATTERN.test(raw)) throw badRequest(`${name} must be an ISO 8601 date or time`);
  const hasTime = raw.length > 10;
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(raw);
  const date = new Date(hasTime && !hasZone ? `${raw.replace(' ', 'T')}Z` : raw.replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) throw badRequest(`${name} must be an ISO 8601 date or time`);
  return date.toISOString().replace('T', ' ').replace('Z', '');
}

function parseLimit(value) {
  const raw = single(value, 'limit');
  if (raw === undefined || raw === '') return DEFAULT_LIMIT;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < 1) throw badRequest('limit must be a whole number of 1 or more');
  return Math.min(Number(raw), MAX_LIMIT);
}

function parseName(value, name) {
  const raw = single(value, name);
  if (raw === undefined || raw === '') return undefined;
  if (!NAME_PATTERN.test(raw)) throw badRequest(`${name} is not valid`);
  return raw;
}

function notFound(message) {
  const err = new Error(message);
  err.status = 404;
  err.publicMessage = message;
  return err;
}

// Optional property_id: a single UUID of a property the caller's account owns. Anything else (malformed, repeated,
// empty, or another account's id) is the same 404, as on the dashboard, so ids of other accounts are never confirmed.
async function parseProperty(ownerAccountId, value) {
  if (value === undefined || value === 'all') return null;
  if (typeof value !== 'string' || !UUID.test(value)) throw notFound('property not found');
  const publicId = value.toLowerCase();
  const [[row]] = await pool.query(
    'SELECT `public_id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1',
    [publicId, ownerAccountId]
  );
  if (!row) throw notFound('property not found');
  return row.public_id;
}

// The list never returns ip, user agent, changes, the property link or any internal numeric id.
// The cursor is the public id of the last item returned. It is looked up inside the caller's account only,
// so another account's cursor is treated like an unknown one.
async function listActivity(ownerAccountId, query) {
  const limit = parseLimit(query.limit);
  const entityType = parseName(query.entity_type, 'entity_type');
  const action = parseName(query.action, 'action');
  const from = parseInstant(query.from, 'from', 'start');
  const to = parseInstant(query.to, 'to', 'end');
  const categoryKey = single(query.category, 'category');
  const q = single(query.q, 'q');
  const beforePublicId = single(query.before, 'before');
  const propertyFilter = await parseProperty(ownerAccountId, query.property_id);

  const where = ['a.`owner_account_id` = ?'];
  const params = [ownerAccountId];
  if (propertyFilter) { where.push('a.`property_public_id` = ?'); params.push(propertyFilter); }

  if (categoryKey !== undefined && categoryKey !== '') {
    const list = require('./categories').actionsOf(categoryKey);
    if (!list) throw badRequest(`category must be one of: ${require('./categories').KEYS.join(', ')}`);
    where.push(`a.\`action\` IN (${list.map(() => '?').join(',')})`); params.push(...list);
  }
  if (q !== undefined && q.trim() !== '') {
    const text = q.trim();
    if (text.length > 60) throw badRequest('q must be at most 60 characters');
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push('(a.`summary` LIKE ? OR u.`name` LIKE ?)'); params.push(like, like);
  }
  if (entityType) { where.push('a.`entity_type` = ?'); params.push(entityType); }
  if (action)     { where.push('a.`action` = ?');      params.push(action); }
  if (from)       { where.push('a.`created_at` >= ?'); params.push(from); }
  if (to)         { where.push('a.`created_at` <= ?'); params.push(to); }

  // The summary rail counts the WHOLE filtered set on the server (everything except the paging cursor), so it never depends on how many pages were loaded.
  const summaryWhere = where.join(' AND ');
  const summaryParams = [...params];

  if (beforePublicId !== undefined && beforePublicId !== '') {
    if (!UUID.test(beforePublicId)) throw badRequest('before is not a valid cursor');
    const [[cursor]] = await pool.query(
      'SELECT `id` FROM `activity_log` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1',
      [beforePublicId.toLowerCase(), ownerAccountId]
    );
    if (!cursor) throw badRequest('before is not a valid cursor');
    where.push('a.`id` < ?');
    params.push(cursor.id);
  }
  const [rows] = await pool.query(
    `SELECT a.\`public_id\`, a.\`action\`, a.\`entity_type\`, a.\`entity_public_id\`, a.\`summary\`, a.\`actor_role\`, a.\`created_at\`,
            u.\`public_id\` AS actor_public_id, u.\`name\` AS actor_name
       FROM \`activity_log\` a
       LEFT JOIN \`user\` u ON u.\`id\` = a.\`actor_user_id\` AND u.\`owner_account_id\` = a.\`owner_account_id\`
      WHERE ${where.join(' AND ')}
      ORDER BY a.\`id\` DESC
      LIMIT ?`,
    [...params, limit + 1]
  );

  const page = rows.slice(0, limit);
  const items = page.map((r) => ({
    public_id:        r.public_id,
    action:           r.action,
    entity_type:      r.entity_type,
    entity_public_id: r.entity_public_id,
    summary:          r.summary,
    actor: { public_id: r.actor_public_id || null, name: r.actor_name || null, role: r.actor_role || null },
    created_at:       r.created_at instanceof Date ? r.created_at.toISOString() : new Date(r.created_at).toISOString(),
  }));

  const istToday = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const [[sum]] = await pool.query(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(DATE(CONVERT_TZ(a.\`created_at\`, '+00:00', '+05:30')) = ?), 0) AS today,
            COALESCE(SUM(a.\`entity_type\` = 'payment'), 0) AS payments,
            COALESCE(SUM(a.\`entity_type\` IN ('tenant', 'tenancy')), 0) AS tenants,
            COUNT(DISTINCT a.\`actor_user_id\`) + COALESCE(MAX(a.\`actor_user_id\` IS NULL), 0) AS people
       FROM \`activity_log\` a
       LEFT JOIN \`user\` u ON u.\`id\` = a.\`actor_user_id\` AND u.\`owner_account_id\` = a.\`owner_account_id\`
      WHERE ${summaryWhere}`,
    [istToday, ...summaryParams]
  );
  const summary = { total: Number(sum.total), today: Number(sum.today), payments: Number(sum.payments), tenants: Number(sum.tenants), people: Number(sum.people) };

  return { items, next_cursor: rows.length > limit ? page[page.length - 1].public_id : null, summary };
}

module.exports = {
  record, recordStrict, contextFromRequest, listActivity,
  diffFields, createdFields, removedFields, hasChanges, quote,
  isSensitiveKey, redactDeep,
};
