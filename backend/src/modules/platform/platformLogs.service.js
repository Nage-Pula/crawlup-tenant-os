'use strict';

// The cross subscription log viewer of the platform admin (read only). It reads system_event_log, which every API failure, sign in problem,
// WhatsApp send problem and background job writes to, each row tagged with the subscription, tenant, host or user and property where known.
// Filters: subscription (owner account), tenant, host or user, property, level, source, text, and a time range in IST. Names of people are
// masked; no secret is ever stored in a row (scrub.js runs before the write), and metadata is shown as stored.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { isUuid } = require('../../utils/ids');
const { LEVELS, SOURCES, parseDate } = require('../syslog/systemLog.service');
const pa = require('./audit');

const iso = (v) => (v ? new Date(v).toISOString() : null);
const maskName = (n) => (n ? String(n).trim().split(/\s+/).map((w) => `${w.slice(0, 1)}${'*'.repeat(Math.min(4, Math.max(0, w.length - 1)))}`).join(' ') : null);

// A plain date is an IST day. A date with a time (2026-12-01T14:30) is IST too unless it names its own zone.
function istTime(v, endOfDay) {
  if (typeof v !== 'string' || !v) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(v)) { const d = new Date(`${v}+05:30`); return Number.isNaN(d.getTime()) ? null : d; }
  return parseDate(v, endOfDay);
}

async function idOf(table, publicId, what) {
  if (!isUuid(publicId)) throw propError(400, `${what} is not a valid id`);
  const [[r]] = await pool.query(`SELECT \`id\` FROM \`${table}\` WHERE \`public_id\` = ? LIMIT 1`, [publicId.toLowerCase()]);
  // An unknown id is an empty result (id 0 matches no row), not an error, so the filter never confirms which ids exist.
  return r ? r.id : 0;
}

async function where(q) {
  const w = ['1 = 1']; const p = [];
  if (q.owner_account_id) { w.push('l.`owner_account_id` = ?'); p.push(await idOf('owner_account', q.owner_account_id, 'owner_account_id')); }
  if (q.tenant_id) { w.push('l.`tenant_id` = ?'); p.push(await idOf('tenant', q.tenant_id, 'tenant_id')); }
  if (q.user_id) { w.push('l.`user_id` = ?'); p.push(await idOf('user', q.user_id, 'user_id')); }
  if (q.property_id) { w.push('l.`property_id` = ?'); p.push(await idOf('property', q.property_id, 'property_id')); }
  if (q.level !== undefined && q.level !== '') { if (!LEVELS.includes(q.level)) throw propError(400, `level must be one of: ${LEVELS.join(', ')}`); w.push('l.`level` = ?'); p.push(q.level); }
  if (q.source !== undefined && q.source !== '') { if (!SOURCES.includes(q.source)) throw propError(400, `source must be one of: ${SOURCES.join(', ')}`); w.push('l.`source` = ?'); p.push(q.source); }
  if (q.scope === 'none') w.push('l.`owner_account_id` IS NULL');
  const s = typeof q.search === 'string' ? q.search.trim().slice(0, 100) : '';
  if (s) {
    const like = `%${s.replace(/[\\%_]/g, '\\$&')}%`;
    w.push('(l.`message` LIKE ? OR l.`event_code` LIKE ? OR l.`route_path` LIKE ? OR l.`request_id` LIKE ?)');
    p.push(like, like, like, like);
  }
  const from = istTime(q.from, false); const to = istTime(q.to, true);
  if (q.from && !from) throw propError(400, 'from is not a valid date');
  if (q.to && !to) throw propError(400, 'to is not a valid date');
  if (from) { w.push('l.`created_at` >= ?'); p.push(from); }
  if (to) { w.push(/^\d{4}-\d{2}-\d{2}$/.test(q.to) ? 'l.`created_at` < ?' : 'l.`created_at` <= ?'); p.push(to); }
  return { sql: w.join(' AND '), params: p };
}

function view(r) {
  let meta = r.metadata_json;
  if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch (_e) { meta = null; } }
  return {
    id: r.public_id, level: r.level, source: r.source, event_code: r.event_code, message: r.message,
    http_method: r.http_method, route_path: r.route_path, status_code: r.status_code, duration_ms: r.duration_ms,
    request_id: r.request_id, created_at: iso(r.created_at), metadata: meta || null,
    subscription: r.account_public_id ? { public_id: r.account_public_id, name: r.account_name } : null,
    tenant: r.tenant_public_id ? { public_id: r.tenant_public_id, name_masked: maskName(r.tenant_name) } : null,
    user: r.user_public_id ? { public_id: r.user_public_id, role: r.user_role, name_masked: maskName(r.user_name) } : null,
    property: r.property_public_id ? { public_id: r.property_public_id, name: r.property_name } : null,
  };
}

const FROM = `FROM \`system_event_log\` l
  LEFT JOIN \`owner_account\` a ON a.id = l.owner_account_id
  LEFT JOIN \`tenant\` t ON t.id = l.tenant_id
  LEFT JOIN \`user\` u ON u.id = l.user_id
  LEFT JOIN \`property\` pr ON pr.id = l.property_id`;

async function listLogs(admin, q = {}) {
  const limit = Math.min(200, Math.max(1, parseInt(q.limit, 10) || 50));
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const f = await where(q);
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM \`system_event_log\` l WHERE ${f.sql}`, f.params);
  const [rows] = await pool.query(
    `SELECT l.*, a.public_id AS account_public_id, a.name AS account_name, t.public_id AS tenant_public_id, t.name AS tenant_name,
            u.public_id AS user_public_id, u.role AS user_role, u.name AS user_name, pr.public_id AS property_public_id, pr.name AS property_name
       ${FROM} WHERE ${f.sql} ORDER BY l.\`created_at\` DESC, l.\`id\` DESC LIMIT ? OFFSET ?`,
    [...f.params, limit, (page - 1) * limit]
  );
  const c = await where({ ...q, level: undefined });
  const [lv] = await pool.query(`SELECT l.\`level\`, COUNT(*) AS n FROM \`system_event_log\` l WHERE ${c.sql} GROUP BY l.\`level\``, c.params);
  const counts = { info: 0, warn: 0, error: 0, critical: 0 };
  for (const r of lv) counts[r.level] = Number(r.n);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.LOGS_VIEWED, meta: { filtered: Boolean(q.owner_account_id || q.tenant_id || q.user_id || q.property_id || q.level || q.source || q.search || q.from || q.to) } });
  return { items: rows.map(view), total: Number(total), page, limit, counts, options: { levels: LEVELS, sources: SOURCES } };
}

module.exports = { listLogs };
