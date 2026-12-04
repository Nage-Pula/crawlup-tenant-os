'use strict';

// Requests: maintenance, complaints and questions that a tenant raises and the host answers. One thread per request.
// Tenant side works on the caller's own tenancies only (req.tenant, set by guard.js). Host side (owner and staff) works inside the account.
// A new request also writes an activity row; the text of a request is never copied into the activity log.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { newPublicId } = require('../../utils/ids');
const { n, notFound, pathId, iso, unitLabel } = require('../tenancy/common');
const { queryEnum, queryUuid, queryLimit, single } = require('../tenancy/validate');
const { UUID } = require('../../middleware/requestId');
const { getStorage, configured } = require('../../storage');
const { sniffImage, MAX_SCREENSHOT_BYTES } = require('../payments_p1/public.service');
const { selectedTenancy } = require('./guard');
const tickets = require('./ticket.service');

const TYPES = ['maintenance', 'complaint', 'question', 'other'];
const STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
const MAX_OPEN = 20;
const CONTENT_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function text(value, name, max = 1000) {
  if (typeof value !== 'string' || value.trim().length === 0) throw propError(400, `${name} is required`);
  const out = value.trim();
  if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
  return out;
}

function onlyKeys(body, allowed) {
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
}
const bodyOf = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

// A ticket has a short summary (the heading) and an optional description below it. The old one field form (text) still works: it becomes the description,
// and its first line (up to 120 characters) the summary.
function heading(body) {
  if (body.summary === undefined && body.text !== undefined) {
    const t = text(body.text, 'text');
    return { summary: t.split('\n')[0].slice(0, 120), description: t };
  }
  const summary = text(body.summary, 'summary', 120);
  const description = body.description === undefined || body.description === null || body.description === '' ? null : text(body.description, 'description');
  return { summary, description };
}

const SELECT = `
  SELECT q.*, p.public_id AS property_public_id, p.name AS property_name, ty.public_id AS tenancy_public_id,
         te.public_id AS tenant_public_id, te.name AS tenant_name, r.name AS room_name, b.label AS bed_label,
         (SELECT COUNT(*) FROM \`tenant_request_message\` m WHERE m.request_id = q.id) AS message_count
    FROM \`tenant_request\` q
    JOIN \`tenancy\` ty ON ty.id = q.tenancy_id AND ty.owner_account_id = q.owner_account_id
    JOIN \`tenant\` te ON te.id = q.tenant_id AND te.owner_account_id = q.owner_account_id
    JOIN \`property\` p ON p.id = q.property_id AND p.owner_account_id = q.owner_account_id
    JOIN \`room\` r ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
    LEFT JOIN \`bed\` b ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id`;

function view(r, { host = false } = {}) {
  return {
    public_id: r.public_id, ticket_code: r.ticket_code, type: r.type, summary: r.summary || r.body.slice(0, 120), description: r.description, body: r.body,
    priority: r.priority, sla: tickets.slaView(r), status: r.status, has_photo: Boolean(r.photo_key), last_updated_by: r.last_updated_by,
    created_at: iso(r.created_at), updated_at: iso(r.updated_at), message_count: n(r.message_count),
    property: { public_id: r.property_public_id, name: r.property_name },
    unit_label: unitLabel(r.room_name, r.bed_label),
    ...(host ? { tenant: { public_id: r.tenant_public_id, name: r.tenant_name }, tenancy_id: r.tenancy_public_id } : {}),
  };
}

function messageView(m) {
  return { public_id: m.public_id, from: m.author_role, kind: m.kind, body: m.body, created_at: iso(m.created_at) };
}

async function thread(db, requestId, owner) {
  const [rows] = await db.query('SELECT * FROM `tenant_request_message` WHERE `request_id` = ? AND `owner_account_id` = ? ORDER BY `id` LIMIT 500', [requestId, owner]);
  return rows.map(messageView);
}

async function addMessage(conn, owner, requestId, role, userId, kind, body) {
  await conn.query(
    'INSERT INTO `tenant_request_message` (`public_id`, `owner_account_id`, `request_id`, `author_role`, `author_user_id`, `kind`, `body`) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [newPublicId(), owner, requestId, role, userId || null, kind, body]
  );
}

// ---------- tenant side ----------

async function ownRow(req, publicId, db = pool) {
  const [[row]] = await db.query(`${SELECT} WHERE q.public_id = ? AND q.owner_account_id = ? AND q.tenant_id = ? LIMIT 1`, [pathId(publicId, 'request'), req.tenant.accountId, req.tenant.id]);
  if (!row) throw notFound('request');
  return row;
}

async function tenantCreate(req, file) {
  const { row: ty } = await selectedTenancy(req);
  const body = bodyOf(req.body);
  onlyKeys(body, ['type', 'text', 'summary', 'description', 'priority']);
  if (!TYPES.includes(body.type)) throw propError(400, `type must be one of: ${TYPES.join(', ')}`);
  const { summary, description } = heading(body);
  const message = description || summary;
  const priority = tickets.normPriority(body.priority);
  if (ty.status !== 'active') throw propError(409, 'this tenancy has ended, a new request can not be sent');
  let ext = null;
  if (file) {
    if (!configured()) throw propError(503, 'photos are not set up on this server');
    if (file.size > MAX_SCREENSHOT_BYTES) throw propError(413, 'photo is too large (5 MB at most)');
    ext = sniffImage(file.buffer);
    if (!ext) throw propError(400, 'photo must be a jpeg, png or webp picture');
  }
  const a = req.tenant.accountId;
  let key = null;
  let ticketId = null;
  const publicId = newPublicId();
  try {
    if (ext) key = await getStorage().put(file.buffer, ext);
    await withTransaction(async (conn) => {
      const [[open]] = await conn.query("SELECT COUNT(*) AS cnt FROM `tenant_request` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` IN ('open','in_progress')", [ty.id, a]);
      if (n(open.cnt) >= MAX_OPEN) throw propError(429, 'you have many open requests already, please wait for your host to answer');
      const made = await tickets.insertTicket(conn, { publicId, owner: a, propertyId: ty.property_id, tenancyId: ty.id, tenantId: req.tenant.id, type: body.type, summary, description, photoKey: key, priority, by: 'tenant' });
      ticketId = made.id;
      await addMessage(conn, a, made.id, 'tenant', req.context.userId, 'message', message);
      await audit.recordStrict({ ...audit.contextFromRequest(req), ownerAccountId: a }, {
        action: ACTIONS.TENANT_REQUEST_CREATE, entityType: 'tenant_request', entityPublicId: publicId, propertyPublicId: ty.property_public_id,
        summary: `A tenant sent a ${body.type} request${key ? ' with a photo' : ''}`,
      }, conn);
    });
  } catch (err) {
    if (key) await getStorage().delete(key).catch(() => {});
    throw err;
  }
  tickets.background(tickets.notifyHost(ticketId));
  return getOwn(req, publicId);
}

async function tenantList(req) {
  const { row: ty } = await selectedTenancy(req);
  const limit = queryLimit(req.query.limit);
  const [rows] = await pool.query(`${SELECT} WHERE q.tenancy_id = ? AND q.owner_account_id = ? ORDER BY q.id DESC LIMIT ?`, [ty.id, req.tenant.accountId, limit]);
  return { tenancy_id: ty.public_id, items: rows.map((r) => view(r)) };
}

async function getOwn(req, publicId) {
  const r = await ownRow(req, publicId);
  return { request: view(r), messages: await thread(pool, r.id, req.tenant.accountId) };
}

async function tenantReply(req) {
  const r = await ownRow(req, req.params.requestId);
  const body = bodyOf(req.body);
  onlyKeys(body, ['text']);
  const message = text(body.text, 'text');
  if (r.status === 'closed') throw propError(409, 'this request is closed, send a new request instead');
  await withTransaction(async (conn) => {
    await addMessage(conn, req.tenant.accountId, r.id, 'tenant', req.context.userId, 'message', message);
    // A follow up on a resolved request reopens it.
    await conn.query("UPDATE `tenant_request` SET `last_updated_by` = 'tenant', `status` = IF(`status` = 'resolved', 'open', `status`) WHERE `id` = ? AND `owner_account_id` = ?", [r.id, req.tenant.accountId]);
    // A reopened ticket starts a fresh SLA clock.
    if (r.status === 'resolved') await conn.query('UPDATE `tenant_request` SET `sla_due_at` = ?, `sla_breached_at` = NULL, `last_notified_at` = NULL WHERE `id` = ?', [tickets.slaDueAt(r.priority), r.id]);
  });
  tickets.background(tickets.notifyHost(r.id, 'reply'));
  return getOwn(req, r.public_id);
}

async function openPhoto(owner, row) {
  if (!row.photo_key) throw notFound('request');
  const stream = await getStorage().openReadStream(row.photo_key);
  if (!stream) throw notFound('request');
  return { stream, contentType: CONTENT_TYPE[row.photo_key.split('.').pop()] || 'application/octet-stream' };
}
const tenantPhoto = async (req) => openPhoto(req.tenant.accountId, await ownRow(req, req.params.requestId));

// ---------- host side (owner and staff) ----------

async function hostRow(owner, publicId, db = pool) {
  const [[row]] = await db.query(`${SELECT} WHERE q.public_id = ? AND q.owner_account_id = ? LIMIT 1`, [pathId(publicId, 'request'), owner]);
  if (!row) throw notFound('request');
  return row;
}

async function hostList(owner, query) {
  const status = queryEnum(query.status, 'status', STATUSES);
  const propertyPublic = queryUuid(query.property_id, 'property_id');
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');
  const where = ['q.owner_account_id = ?'];
  const params = [owner];
  if (status) { where.push('q.status = ?'); params.push(status); }
  if (propertyPublic) {
    const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyPublic, owner]);
    if (!p) throw notFound('property');
    where.push('q.property_id = ?'); params.push(p.id);
  }
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[c]] = await pool.query('SELECT `id` FROM `tenant_request` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), owner]);
    if (!c) throw propError(400, 'before is not a valid cursor');
    where.push('q.id < ?'); params.push(c.id);
  }
  const [rows] = await pool.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY q.id DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  return { items: page.map((r) => view(r, { host: true })), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

async function hostCount(owner) {
  const [[r]] = await pool.query("SELECT COUNT(*) AS c FROM `tenant_request` WHERE `owner_account_id` = ? AND `status` = 'open'", [owner]);
  return { count: n(r.c) };
}

async function hostGet(owner, publicId) {
  const r = await hostRow(owner, publicId);
  return { request: view(r, { host: true }), messages: await thread(pool, r.id, owner) };
}

async function hostReply(owner, publicId, body, ctx) {
  const r = await hostRow(owner, publicId);
  const input = bodyOf(body);
  onlyKeys(input, ['text']);
  const message = text(input.text, 'text');
  if (r.status === 'closed') throw propError(409, 'this request is closed');
  await withTransaction(async (conn) => {
    await addMessage(conn, owner, r.id, ctx.actorRole === 'staff' ? 'staff' : 'owner', ctx.actorUserId, 'message', message);
    await conn.query("UPDATE `tenant_request` SET `last_updated_by` = ?, `status` = IF(`status` = 'open', 'in_progress', `status`) WHERE `id` = ? AND `owner_account_id` = ?", [ctx.actorRole === 'staff' ? 'staff' : 'owner', r.id, owner]);
    await audit.recordStrict(ctx, { action: ACTIONS.TENANT_REQUEST_REPLY, entityType: 'tenant_request', entityPublicId: r.public_id, propertyPublicId: r.property_public_id, summary: 'Replied to a tenant request' }, conn);
  });
  tickets.background(tickets.notifyTenant(r.id));
  return hostGet(owner, r.public_id);
}

const STATUS_TEXT = { open: 'Reopened', in_progress: 'Being worked on', resolved: 'Marked as resolved', closed: 'Closed' };

async function hostStatus(owner, publicId, body, ctx) {
  const r = await hostRow(owner, publicId);
  const input = bodyOf(body);
  onlyKeys(input, ['status', 'note']);
  if (!STATUSES.includes(input.status)) throw propError(400, `status must be one of: ${STATUSES.join(', ')}`);
  const note = input.note === undefined || input.note === null || input.note === '' ? null : text(input.note, 'note', 300);
  if (input.status !== r.status) {
    await withTransaction(async (conn) => {
      const role = ctx.actorRole === 'staff' ? 'staff' : 'owner';
      await conn.query('UPDATE `tenant_request` SET `status` = ?, `last_updated_by` = ? WHERE `id` = ? AND `owner_account_id` = ?', [input.status, role, r.id, owner]);
      // Back to open or in progress from resolved or closed: a fresh SLA clock.
      if (!tickets.OPEN_STATUSES.includes(r.status) && tickets.OPEN_STATUSES.includes(input.status)) {
        await conn.query('UPDATE `tenant_request` SET `sla_due_at` = ?, `sla_breached_at` = NULL, `last_notified_at` = NULL WHERE `id` = ?', [tickets.slaDueAt(r.priority), r.id]);
      }
      await addMessage(conn, owner, r.id, role, ctx.actorUserId, 'status', `${STATUS_TEXT[input.status]}${note ? `: ${note}` : ''}`);
      await audit.recordStrict(ctx, {
        action: ACTIONS.TENANT_REQUEST_STATUS, entityType: 'tenant_request', entityPublicId: r.public_id, propertyPublicId: r.property_public_id,
        summary: `Changed a tenant request to ${input.status}`, changes: { status: { from: r.status, to: input.status } },
      }, conn);
    });
  }
  if (input.status !== r.status) require('../room_bus/roomBus.service').onTicketStatus(owner, r.public_id);
  return hostGet(owner, r.public_id);
}

// The host raises a ticket for a tenant (a call, a visit, something seen on a round). Same fields as the tenant form plus the tenancy it is for.
async function hostCreate(owner, body, ctx) {
  const input = bodyOf(body);
  onlyKeys(input, ['tenancy_id', 'type', 'summary', 'description', 'priority']);
  if (typeof input.tenancy_id !== 'string' || !UUID.test(input.tenancy_id)) throw propError(400, 'tenancy_id is invalid');
  const type = input.type === undefined ? 'maintenance' : input.type;
  if (!TYPES.includes(type)) throw propError(400, `type must be one of: ${TYPES.join(', ')}`);
  const { summary, description } = heading({ summary: input.summary, description: input.description });
  const priority = tickets.normPriority(input.priority);
  const [[ty]] = await pool.query(
    `SELECT ty.id, ty.status, ty.property_id, ty.tenant_id, p.public_id AS property_public_id FROM \`tenancy\` ty
       JOIN \`property\` p ON p.id = ty.property_id AND p.owner_account_id = ty.owner_account_id WHERE ty.public_id = ? AND ty.owner_account_id = ? LIMIT 1`,
    [input.tenancy_id.toLowerCase(), owner]
  );
  if (!ty) throw notFound('tenancy');
  if (ty.status !== 'active') throw propError(409, 'this tenancy has ended, a new ticket can not be raised');
  const role = ctx.actorRole === 'staff' ? 'staff' : 'owner';
  const publicId = newPublicId();
  let ticketId = null;
  await withTransaction(async (conn) => {
    const [[open]] = await conn.query("SELECT COUNT(*) AS cnt FROM `tenant_request` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` IN ('open','in_progress')", [ty.id, owner]);
    if (n(open.cnt) >= MAX_OPEN) throw propError(429, 'this tenancy has many open tickets already');
    const made = await tickets.insertTicket(conn, { publicId, owner, propertyId: ty.property_id, tenancyId: ty.id, tenantId: ty.tenant_id, type, summary, description, priority, by: role });
    ticketId = made.id;
    await addMessage(conn, owner, made.id, role, ctx.actorUserId, 'message', description || summary);
    await audit.recordStrict(ctx, { action: ACTIONS.TENANT_REQUEST_CREATE, entityType: 'tenant_request', entityPublicId: publicId, propertyPublicId: ty.property_public_id, summary: `The host raised a ${type} ticket for a tenant` }, conn);
  });
  tickets.background(tickets.notifyTenant(ticketId));
  return hostGet(owner, publicId);
}

const hostPhoto = async (owner, publicId) => openPhoto(owner, await hostRow(owner, publicId));

module.exports = { tenantCreate, tenantList, getOwn, tenantReply, tenantPhoto, hostList, hostCount, hostGet, hostReply, hostCreate, hostStatus, hostPhoto, TYPES, STATUSES };
