'use strict';

// The host notification bell. notify() is called from the places where something happens that the owner should notice; it never throws into the
// request that triggered it (a bell row is a convenience, the event itself already succeeded). Reading is per account: owner and staff share one bell.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { newPublicId, isUuid } = require('../../utils/ids');

const CATEGORIES = Object.freeze(['payment', 'ticket', 'sla', 'vacate', 'room_alert', 'onboarding']);
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

const clip = (s, max) => (String(s || '').length > max ? `${String(s).slice(0, max - 1).trimEnd()}…` : String(s || ''));
const iso = (v) => (v ? (v instanceof Date ? v.toISOString() : new Date(v).toISOString()) : null);

// targetUrl must be a path inside the host app (starts with one slash), so a row can never send the owner to another site.
async function notify(owner, { category, title, body = null, targetUrl = null }) {
  try {
    if (!owner || !CATEGORIES.includes(category)) return null;
    const url = typeof targetUrl === 'string' && /^\/(?!\/)[\w\-./?=&%]*$/.test(targetUrl) ? targetUrl.slice(0, 200) : null;
    const publicId = newPublicId();
    await pool.query(
      'INSERT INTO `owner_notification` (`public_id`, `account_id`, `category`, `title`, `body`, `target_url`) VALUES (?, ?, ?, ?, ?, ?)',
      [publicId, owner, category, clip(title, 160), body ? clip(body, 400) : null, url]
    );
    return publicId;
  } catch (_e) {
    return null;
  }
}

const view = (r) => ({
  public_id: r.public_id, category: r.category, title: r.title, body: r.body || null, target_url: r.target_url || null,
  is_read: Boolean(r.is_read), read_at: iso(r.read_at), created_at: iso(r.created_at),
});

async function unreadCount(owner) {
  const [[c]] = await pool.query('SELECT COUNT(*) AS c FROM `owner_notification` WHERE `account_id` = ? AND `is_read` = 0', [owner]);
  return Number(c.c);
}

// GET /notifications?filter=all|unread&limit=30
async function list(owner, query) {
  const q = query || {};
  const filter = q.filter === undefined ? 'all' : q.filter;
  if (!['all', 'unread'].includes(filter)) throw propError(400, 'filter must be all or unread');
  let limit = DEFAULT_LIMIT;
  if (q.limit !== undefined) {
    if (!/^\d{1,3}$/.test(String(q.limit)) || Number(q.limit) < 1 || Number(q.limit) > MAX_LIMIT) throw propError(400, `limit must be a whole number from 1 to ${MAX_LIMIT}`);
    limit = Number(q.limit);
  }
  const [rows] = await pool.query(
    `SELECT * FROM \`owner_notification\` WHERE \`account_id\` = ?${filter === 'unread' ? ' AND `is_read` = 0' : ''} ORDER BY \`id\` DESC LIMIT ?`,
    [owner, limit]
  );
  return { items: rows.map(view), unread_count: await unreadCount(owner) };
}

// PATCH /notifications/:id { is_read: true | false }
async function setRead(owner, publicId, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (k !== 'is_read') throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  if (typeof body.is_read !== 'boolean') throw propError(400, 'is_read must be true or false');
  if (!isUuid(publicId)) throw propError(404, 'notification not found');
  const [res] = await pool.query(
    'UPDATE `owner_notification` SET `is_read` = ?, `read_at` = IF(?, UTC_TIMESTAMP(), NULL) WHERE `public_id` = ? AND `account_id` = ?',
    [body.is_read ? 1 : 0, body.is_read ? 1 : 0, publicId.toLowerCase(), owner]
  );
  if (res.affectedRows === 0) {
    const [[exists]] = await pool.query('SELECT 1 AS x FROM `owner_notification` WHERE `public_id` = ? AND `account_id` = ? LIMIT 1', [publicId.toLowerCase(), owner]);
    if (!exists) throw propError(404, 'notification not found');
  }
  const [[row]] = await pool.query('SELECT * FROM `owner_notification` WHERE `public_id` = ? AND `account_id` = ? LIMIT 1', [publicId.toLowerCase(), owner]);
  return { notification: view(row), unread_count: await unreadCount(owner) };
}

async function markAllRead(owner) {
  const [res] = await pool.query('UPDATE `owner_notification` SET `is_read` = 1, `read_at` = UTC_TIMESTAMP() WHERE `account_id` = ? AND `is_read` = 0', [owner]);
  return { updated: res.affectedRows, unread_count: 0 };
}

// ---- the five events (each one is best effort and returns nothing) ----

async function paymentToVerify(owner, tenancyId, amountPaise, utr) {
  try {
    const [[r]] = await pool.query(
      'SELECT te.name AS tenant_name, ro.name AS room_name FROM `tenancy` t JOIN `tenant` te ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id JOIN `room` ro ON ro.id = t.room_id WHERE t.id = ? AND t.owner_account_id = ? LIMIT 1',
      [tenancyId, owner]
    );
    const who = r ? `${r.tenant_name} (${r.room_name})` : 'A tenant';
    await notify(owner, { category: 'payment', title: 'Payment to verify', body: `${who} sent Rs ${(Number(amountPaise) / 100).toFixed(2)}, UTR ending ${String(utr).slice(-4)}.`, targetUrl: '/verify' });
  } catch (_e) { /* best effort */ }
}

const ticketNew = (owner, code, summary, tenantName) => notify(owner, { category: 'ticket', title: `New ticket ${code}`, body: `${tenantName ? `${tenantName}: ` : ''}${summary}`, targetUrl: '/requests' });
const ticketReply = (owner, code, tenantName) => notify(owner, { category: 'ticket', title: `Tenant replied on ${code}`, body: tenantName ? `${tenantName} wrote back.` : null, targetUrl: '/requests' });
const slaBreach = (owner, code, summary) => notify(owner, { category: 'sla', title: `SLA breached: ${code}`, body: summary, targetUrl: '/requests' });
const vacateNotice = (owner, tenantName, date) => notify(owner, { category: 'vacate', title: 'Vacate notice filed', body: `${tenantName || 'A tenant'} plans to move out on ${date}.`, targetUrl: '/home' });
const roomAlert = (owner, roomName, who, message) => notify(owner, { category: 'room_alert', title: `Urgent @room alert, room ${roomName}`, body: `${who}: ${message}`, targetUrl: '/rooms' });

module.exports = { CATEGORIES, notify, list, setRead, markAllRead, unreadCount, paymentToVerify, ticketNew, ticketReply, slaBreach, vacateNotice, roomAlert };
