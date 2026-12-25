'use strict';

// The message log of the gateway: writing a row for a send, moving it forward from Meta's status webhook, and the delivery reports.
const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { newPublicId, isUuid } = require('../../utils/ids');
const { iso } = require('../tenancy/common');
const ist = require('../../utils/ist');
const { toCsv } = require('../imports/exports');

const STATUSES = ['queued', 'sent', 'delivered', 'read', 'failed'];
const EXPORT_MAX = 50000;
const clip = (v, n) => (v === null || v === undefined || v === '' ? null : String(v).replace(/[\r\n\t]+/g, ' ').slice(0, n));

async function open(owner, { source, to, type, templateName = null, category = null }) {
  const publicId = newPublicId();
  await pool.query('INSERT INTO `whatsapp_message_log` (`public_id`, `account_id`, `source`, `recipient_phone`, `message_type`, `template_name`, `category`, `created_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [publicId, owner, source, to, type, clip(templateName, 512), clip(category, 30), new Date()]);
  return publicId;
}

const accepted = (publicId, wamid) => pool.query('UPDATE `whatsapp_message_log` SET `wamid` = ? WHERE `public_id` = ?', [clip(wamid, 191), publicId]);

const refused = (publicId, code, reason) => pool.query("UPDATE `whatsapp_message_log` SET `status` = 'failed', `error_code` = ?, `error_reason` = ? WHERE `public_id` = ?", [clip(code, 20), clip(reason, 255), publicId]);

const drop = (publicId) => pool.query('DELETE FROM `whatsapp_message_log` WHERE `public_id` = ?', [publicId]);

// One status object of the webhook. Meta may deliver them late, twice or out of order, so a status only ever moves forward:
// queued, sent, delivered, read. "failed" only applies to a message that never arrived. Each UPDATE is a single atomic statement.
async function applyStatus(s) {
  const wamid = typeof s.id === 'string' ? s.id.slice(0, 191) : '';
  if (!wamid) return;
  const seconds = Number(s.timestamp);
  const at = Number.isFinite(seconds) && seconds > 0 && seconds < 4102444800 ? new Date(seconds * 1000) : new Date();
  const category = clip(s.pricing && s.pricing.category, 30);
  const where = 'WHERE `wamid` = ?';
  if (s.status === 'sent') {
    await pool.query(`UPDATE \`whatsapp_message_log\` SET \`sent_at\` = COALESCE(\`sent_at\`, ?), \`category\` = COALESCE(?, \`category\`), \`status\` = IF(\`status\` = 'queued', 'sent', \`status\`) ${where}`, [at, category, wamid]);
  } else if (s.status === 'delivered') {
    await pool.query(`UPDATE \`whatsapp_message_log\` SET \`delivered_at\` = COALESCE(\`delivered_at\`, ?), \`sent_at\` = COALESCE(\`sent_at\`, ?), \`category\` = COALESCE(?, \`category\`), \`status\` = IF(\`status\` = 'read', 'read', 'delivered') ${where}`, [at, at, category, wamid]);
  } else if (s.status === 'read') {
    await pool.query(`UPDATE \`whatsapp_message_log\` SET \`read_at\` = COALESCE(\`read_at\`, ?), \`delivered_at\` = COALESCE(\`delivered_at\`, ?), \`sent_at\` = COALESCE(\`sent_at\`, ?), \`category\` = COALESCE(?, \`category\`), \`status\` = 'read' ${where}`, [at, at, at, category, wamid]);
  } else if (s.status === 'failed') {
    const e = Array.isArray(s.errors) && s.errors[0] ? s.errors[0] : {};
    await pool.query(`UPDATE \`whatsapp_message_log\` SET \`error_code\` = ?, \`error_reason\` = ?, \`status\` = 'failed' ${where} AND \`status\` IN ('queued', 'sent')`,
      [clip(e.code, 20), clip((e.error_data && e.error_data.details) || e.title || e.message, 255), wamid]);
  }
}

// ---- reports ----

function filters(owner, query) {
  const where = ['`account_id` = ?'];
  const args = [owner];
  const one = (k) => {
    const v = query[k];
    if (v === undefined || v === '') return null;
    if (typeof v !== 'string') throw propError(400, `${k} is invalid`);
    return v.trim();
  };
  const status = one('status');
  if (status) {
    if (!STATUSES.includes(status)) throw propError(400, `status must be one of ${STATUSES.join(', ')}`);
    where.push('`status` = ?'); args.push(status);
  }
  // Days are Indian calendar days.
  for (const [k, op, add] of [['from', '>=', 0], ['to', '<', 1]]) {
    const v = one(k);
    if (!v) continue;
    if (!ist.isValidDate(v)) throw propError(400, `${k} must be a date as YYYY-MM-DD`);
    where.push(`\`created_at\` ${op} ?`);
    args.push(new Date(Date.parse(`${v}T00:00:00+05:30`) + add * 86400000));
  }
  const q = one('q');
  if (q) {
    const like = `%${q.slice(0, 60).replace(/[\\%_]/g, '\\$&')}%`;
    where.push('(`recipient_phone` LIKE ? OR `template_name` LIKE ?)'); args.push(like, like);
  }
  return { where, args };
}

const view = (r) => ({
  public_id: r.public_id, message_id: r.wamid, source: r.source, recipient_phone: r.recipient_phone, type: r.message_type, template_name: r.template_name,
  category: r.category, status: r.status, error_code: r.error_code, error_reason: r.error_reason, created_at: iso(r.created_at),
  sent_at: r.sent_at ? iso(r.sent_at) : null, delivered_at: r.delivered_at ? iso(r.delivered_at) : null, read_at: r.read_at ? iso(r.read_at) : null,
});

async function list(owner, query) {
  const { where, args } = filters(owner, query);
  let limit = 50;
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !/^[1-9]\d{0,9}$/.test(query.limit)) throw propError(400, 'limit must be a whole number of 1 or more');
    limit = Math.min(Number(query.limit), 100);
  }
  if (query.before !== undefined) {
    const before = query.before;
    const [[c]] = typeof before === 'string' && isUuid(before) ? await pool.query('SELECT `id` FROM `whatsapp_message_log` WHERE `public_id` = ? AND `account_id` = ?', [before.toLowerCase(), owner]) : [[undefined]];
    if (!c) throw propError(400, 'before is not a valid cursor');
    where.push('`id` < ?'); args.push(c.id);
  }
  const [rows] = await pool.query(`SELECT * FROM \`whatsapp_message_log\` WHERE ${where.join(' AND ')} ORDER BY \`id\` DESC LIMIT ?`, [...args, limit + 1]);
  const page = rows.slice(0, limit);
  return { items: page.map(view), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

// "Sent" counts every message Meta took and did not fail; delivered includes read. The two percentages are of "sent".
async function stats(owner, query) {
  const { where, args } = filters(owner, { ...query, status: undefined });
  const [[r]] = await pool.query(`SELECT COUNT(*) AS total, SUM(\`status\` = 'failed') AS failed, SUM(\`status\` IN ('delivered','read')) AS delivered, SUM(\`status\` = 'read') AS seen,
      SUM(\`status\` <> 'failed' AND \`wamid\` IS NOT NULL) AS sent FROM \`whatsapp_message_log\` WHERE ${where.join(' AND ')}`, args);
  const n = (v) => Number(v || 0);
  const pct = (a) => (n(r.sent) ? Math.round((n(a) * 1000) / n(r.sent)) / 10 : 0);
  return { total: n(r.total), total_sent: n(r.sent), delivered: n(r.delivered), read: n(r.seen), failed: n(r.failed), delivered_percent: pct(r.delivered), read_percent: pct(r.seen) };
}

async function exportCsv(owner, query) {
  const { where, args } = filters(owner, query);
  const [rows] = await pool.query(`SELECT * FROM \`whatsapp_message_log\` WHERE ${where.join(' AND ')} ORDER BY \`id\` DESC LIMIT ?`, [...args, EXPORT_MAX]);
  const head = ['Created (UTC)', 'Message id', 'Source', 'Recipient', 'Type', 'Template', 'Category', 'Status', 'Sent', 'Delivered', 'Read', 'Error code', 'Error reason'];
  const body = rows.map((r) => { const v = view(r); return [v.created_at, v.message_id, v.source, v.recipient_phone, v.type, v.template_name, v.category, v.status, v.sent_at, v.delivered_at, v.read_at, v.error_code, v.error_reason]; });
  return { filename: `whatsapp-delivery-report-${new Date(Date.now() + 19800000).toISOString().slice(0, 10)}.csv`, body: toCsv([head, ...body]) };
}

module.exports = { open, accepted, refused, drop, applyStatus, list, stats, exportCsv };
