'use strict';

// In app system log. logSystemEvent() never throws and never waits: it is fire and forget, so a log failure can not break a request.
const pool = require('../../db/pool');
const { newPublicId, UUID_PATTERN } = require('../../utils/ids');
const { scrub } = require('../../observability/scrub');
const { notifySlack } = require('../runtime_settings/slack');

const LEVELS = ['info', 'warn', 'error', 'critical'];
const SOURCES = ['api', 'auth', 'ocr', 'whatsapp', 'import', 'billing', 'system'];
const MAX_META = 8000;

const cut = (v, n) => (v === null || v === undefined ? null : String(v).slice(0, n));

// ctx may be an Express req, or { ownerAccountId, requestId }.
function ownerAndRequest(ctx) {
  if (!ctx) return { owner: null, requestId: null };
  const owner = (ctx.context && ctx.context.ownerAccountId) || ctx.ownerAccountId || null;
  const rid = ctx.id || ctx.requestId || null;
  return { owner, requestId: rid && UUID_PATTERN.test(rid) ? rid : null };
}

function logSystemEvent(ctx, e) {
  try {
    const { owner, requestId } = ownerAndRequest(ctx);
    const req = ctx && ctx.method && ctx.originalUrl ? ctx : null;
    let meta = e.metadata ? JSON.stringify(scrub(e.metadata)) : null;
    if (meta && meta.length > MAX_META) meta = JSON.stringify({ truncated: true });
    const row = [
      newPublicId(), e.ownerAccountId || owner,
      LEVELS.includes(e.level) ? e.level : 'info', SOURCES.includes(e.source) ? e.source : 'api',
      cut(e.code || 'event', 64), cut(scrub(e.message || ''), 500),
      cut(e.method || (req && req.method), 10), cut(e.route || (req && req.originalUrl.split('?')[0]), 255),
      Number.isInteger(e.status) ? e.status : null, Number.isInteger(e.durationMs) ? Math.max(0, e.durationMs) : null,
      meta, requestId,
    ];
    if (e.level === 'critical') notifySlack(`CrawlUP critical: ${cut(e.code || 'event', 64)}`);
    pool.query(
      `INSERT INTO \`system_event_log\` (\`public_id\`, \`owner_account_id\`, \`level\`, \`source\`, \`event_code\`, \`message\`, \`http_method\`, \`route_path\`, \`status_code\`, \`duration_ms\`, \`metadata_json\`, \`request_id\`)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, row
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

module.exports = { logSystemEvent, listSystemLogs, LEVELS, SOURCES };
