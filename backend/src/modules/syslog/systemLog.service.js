'use strict';

// In app system log. logSystemEvent() never throws and never waits: it is fire and forget, so a log failure can not break a request.
const pool = require('../../db/pool');
const { newPublicId, UUID_PATTERN } = require('../../utils/ids');
const { scrub } = require('../../observability/scrub');
const { notifySlack } = require('../runtime_settings/slack');
const { forwardSystemEvent } = require('../../observability/logger');

const LEVELS = ['info', 'warn', 'error', 'critical'];
const SOURCES = ['api', 'auth', 'ocr', 'whatsapp', 'import', 'billing', 'system', 'platform'];
const MAX_META = 8000;

const cut = (v, n) => (v === null || v === undefined ? null : String(v).slice(0, n));

const uuidOrNull = (v) => (typeof v === 'string' && UUID_PATTERN.test(v) ? v.toLowerCase() : null);

// The scope of an event, so the platform can filter logs per subscription (owner account), tenant, host or user and property, like a Datadog
// facet. ctx may be an Express req, or { ownerAccountId, requestId, actorUserId }. Anything unknown stays null, but the field is always there.
//   owner     the subscription
//   user      the signed in person (a host, a staff member or a renter)
//   tenant    a renter: named by a :tenantId path value, or the renter who is signed in
//   property  named by a :propertyId path value, a property_id query or body value
// Tenant and property arrive as PUBLIC ids and are turned into rows inside the INSERT, always inside the owner's own account, so another
// account's record can never be tagged.
function scopeOf(ctx, e) {
  const req = ctx && ctx.method && ctx.originalUrl ? ctx : null;
  const c = (ctx && ctx.context) || {};
  const owner = e.ownerAccountId || c.ownerAccountId || (ctx && ctx.ownerAccountId) || null;
  const rid = (ctx && (ctx.id || ctx.requestId)) || null;
  return {
    owner,
    userId: e.userId || c.userId || (ctx && ctx.actorUserId) || null,
    tenantPublic: uuidOrNull(e.tenantPublicId) || uuidOrNull(req && req.params && req.params.tenantId),
    tenantUserId: c.role === 'tenant' ? c.userId : null,
    propertyPublic: uuidOrNull(e.propertyPublicId) || uuidOrNull(req && req.params && req.params.propertyId) || uuidOrNull(req && req.query && req.query.property_id) || uuidOrNull(req && req.body && req.body.property_id),
    requestId: rid && UUID_PATTERN.test(rid) ? rid : null,
    req,
    publicIds: { subscription_id: c.ownerAccountPublicId || null, user_id: c.userPublicId || null },
  };
}

function logSystemEvent(ctx, e) {
  try {
    const sc = scopeOf(ctx, e);
    const req = sc.req;
    let meta = e.metadata ? JSON.stringify(scrub(e.metadata)) : null;
    if (meta && meta.length > MAX_META) meta = JSON.stringify({ truncated: true });
    const level = LEVELS.includes(e.level) ? e.level : 'info';
    const source = SOURCES.includes(e.source) ? e.source : 'api';
    const row = {
      method: cut(e.method || (req && req.method), 10), route: cut(e.route || (req && req.originalUrl.split('?')[0]), 255),
      status: Number.isInteger(e.status) ? e.status : null, durationMs: Number.isInteger(e.durationMs) ? Math.max(0, e.durationMs) : null,
      message: cut(scrub(e.message || ''), 500), code: cut(e.code || 'event', 64),
    };
    forwardSystemEvent({
      level, source, code: row.code, message: row.message, method: row.method, route: row.route, status: row.status, durationMs: row.durationMs,
      requestId: sc.requestId, subscriptionId: sc.publicIds.subscription_id, userId: sc.publicIds.user_id,
      tenantId: sc.tenantPublic, propertyId: sc.propertyPublic,
    });
    if (e.level === 'critical') notifySlack(`CrawlUP critical: ${row.code}`);
    pool.query(
      `INSERT INTO \`system_event_log\` (\`public_id\`, \`owner_account_id\`, \`tenant_id\`, \`user_id\`, \`property_id\`, \`level\`, \`source\`, \`event_code\`, \`message\`, \`http_method\`, \`route_path\`, \`status_code\`, \`duration_ms\`, \`metadata_json\`, \`request_id\`)
       VALUES (?, ?,
         COALESCE((SELECT t.id FROM \`tenant\` t WHERE t.public_id = ? AND t.owner_account_id = ? LIMIT 1), (SELECT t2.id FROM \`tenant\` t2 WHERE t2.user_id = ? AND t2.owner_account_id = ? LIMIT 1)),
         ?,
         (SELECT p.id FROM \`property\` p WHERE p.public_id = ? AND p.owner_account_id = ? LIMIT 1),
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newPublicId(), sc.owner,
        sc.tenantPublic, sc.owner, sc.tenantUserId, sc.owner,
        sc.userId,
        sc.propertyPublic, sc.owner,
        level, source, row.code, row.message, row.method, row.route, row.status, row.durationMs, meta, sc.requestId,
      ]
    ).catch((err) => console.warn(`system log write failed code=${err && err.code}`));
  } catch (err) {
    console.warn(`system log failed name=${err && err.name}`);
  }
}

function parseDate(v, endOfDay) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(v)) return null;
  // A plain date is an IST calendar day: 00:00 IST = 18:30 UTC the day before.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00+05:30`) : new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(v)) d.setUTCDate(d.getUTCDate() + 1);
  return d;
}

function where(owner, q) {
  const w = ['`owner_account_id` = ?']; const p = [owner];
  if (LEVELS.includes(q.level)) { w.push('`level` = ?'); p.push(q.level); }
  if (SOURCES.includes(q.source)) { w.push('`source` = ?'); p.push(q.source); }
  const s = typeof q.search === 'string' ? q.search.trim().slice(0, 100) : '';
  if (s) {
    const like = `%${s.replace(/[\\%_]/g, '\\$&')}%`;
    w.push('(`message` LIKE ? OR `event_code` LIKE ? OR `route_path` LIKE ? OR `request_id` LIKE ?)');
    p.push(like, like, like, like);
  }
  const from = parseDate(q.from, false); const to = parseDate(q.to, true);
  if (from) { w.push('`created_at` >= ?'); p.push(from); }
  if (to) { w.push(q.to.length === 10 ? '`created_at` < ?' : '`created_at` <= ?'); p.push(to); }
  return { sql: w.join(' AND '), params: p };
}

function view(r) {
  let meta = r.metadata_json;
  if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch (_e) { meta = null; } }
  return {
    id: r.public_id, level: r.level, source: r.source, event_code: r.event_code, message: r.message,
    http_method: r.http_method, route_path: r.route_path, status_code: r.status_code, duration_ms: r.duration_ms,
    metadata: meta || null, request_id: r.request_id, created_at: new Date(r.created_at).toISOString(),
  };
}

// GET /system-logs?level&source&search&from&to&page&limit. Owner scoped. Also returns counts per level for the same filters (ignoring level).
async function listSystemLogs(owner, q = {}) {
  const limit = Math.min(200, Math.max(1, parseInt(q.limit, 10) || 25));
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const f = where(owner, q);
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM \`system_event_log\` WHERE ${f.sql}`, f.params);
  const [rows] = await pool.query(
    `SELECT * FROM \`system_event_log\` WHERE ${f.sql} ORDER BY \`created_at\` DESC, \`id\` DESC LIMIT ? OFFSET ?`,
    [...f.params, limit, (page - 1) * limit]
  );
  const c = where(owner, { ...q, level: undefined });
  const [lv] = await pool.query(`SELECT \`level\`, COUNT(*) AS n FROM \`system_event_log\` WHERE ${c.sql} GROUP BY \`level\``, c.params);
  const counts = { info: 0, warn: 0, error: 0, critical: 0 };
  for (const r of lv) counts[r.level] = Number(r.n);
  return { items: rows.map(view), total: Number(total), page, limit, counts };
}

module.exports = { logSystemEvent, listSystemLogs, parseDate, LEVELS, SOURCES };
