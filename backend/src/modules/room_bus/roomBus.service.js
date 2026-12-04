'use strict';

// Phase 5, the Room Bus: one synced channel per room for the people who live in it right now, plus the owner.
//
// Membership is the tenancy join, nothing is copied: a member is a tenant with an ACTIVE tenancy in the room (tenancy.status = 'active').
// A move in gives access at once, a move out takes live access away at once, and the old ledger of that tenant is not touched here.
//
// Privacy rules this file keeps:
//   * No rent amount, no UTR, no payment of one person is ever read here. The only money is the shared pool of a room's own utility bill
//     (a sub meter bill split between the room): total, how many paid, how many are pending, and the first names still pending.
//   * Status (at room, at office, sleeping, away) is the roommate's own choice, coarse, never a location, shown to roommates only.
//
// Delivery ladder (every WhatsApp message is money, a message in the app is free):
//   routine (asset hand off, shared bill posted, ticket update, announcement, room message): the app feed, always. WhatsApp only for a tenant who does
//     not use the app, only as free form text, only when that phone wrote to the business number in the last 24 hours, never while Sleeping / DND.
//   critical (the urgent ping): everyone in the room at once, DND ignored. Free form text when the 24 hour window is open, else ONE template
//     (WHATSAPP_ROOM_ALERT_TEMPLATE_NAME) and with no template named nothing is sent. At most 3 critical pings per room per IST day.
// Every send is best effort and never throws into the request. No message text and no phone number is logged.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const config = require('../../config/env');
const sender = require('../auth/whatsapp.sender');
const tickets = require('../tenantapp/ticket.service');
const audit = require('../audit/audit.service');
const { ACTIONS } = require('../audit/actions');
const { propError } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const { UUID } = require('../../middleware/requestId');
const ist = require('../../utils/ist');
const { n, notFound, pathId } = require('../tenancy/common');
const { selectedTenancy } = require('../tenantapp/guard');

const CRITICAL_DAILY_CAP = 3;
const MAX_POST_CHARS = 500;
const MAX_PING_CHARS = 300;
const MAX_NOTE_CHARS = 80;
const FEED_LIMIT = 30;
const HISTORY_KEEP = 15;
const HISTORY_SHOWN = 5;
const STATUS_FRESH_HOURS = 14;
const MAX_BROADCAST_ROOMS = 300;
const HOUR = 3600 * 1000;

const STATUSES = Object.freeze(['at_room', 'at_office', 'sleeping', 'away']);
const STATUS_LABEL = Object.freeze({ at_room: 'At Room', at_office: 'At Office', sleeping: 'Sleeping / DND', away: 'Away' });
const DEFAULT_ASSETS = Object.freeze([
  { kind: 'key', label: 'Room Key', icon: '🔑' },
  { kind: 'water', label: 'Water Can', icon: '💧' },
  { kind: 'gas', label: 'Gas/WiFi', icon: '🔥' },
]);
const ASSET_KINDS = ['key', 'water', 'gas', 'other'];
// One tap hand offs, shared by the app and the WhatsApp list. kind: the asset kind it applies to (any when missing).
const PRESETS = Object.freeze({
  took_key:  { kind: 'key', holder: 'me', note: 'Took to office' },
  shoe_rack: { kind: 'key', holder: 'none', note: 'At shoe-rack' },
  inside:    { kind: 'key', holder: 'none', note: 'Inside room' },
  empty:     { kind: 'water', holder: 'none', note: 'Empty' },
  refilled:  { kind: 'water', holder: 'none', note: 'Refilled' },
});
const SEEN_KINDS = ['critical', 'announce', 'broadcast'];

const first = (name) => String(name || '').trim().split(/\s+/)[0] || 'Someone';
const clip = (s, max) => (String(s || '').length > max ? `${String(s).slice(0, max - 1).trimEnd()}…` : String(s || ''));
const clean = (s) => String(s || '').replace(/[\r\t]+/g, ' ').trim();
const appActive = (access) => ['invited', 'active'].includes(access);
const rupeesText = (paise) => {
  const r = n(paise) / 100;
  return `₹${r.toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 })}`;
};

function text(value, name, max) {
  if (typeof value !== 'string' || clean(value).length === 0) throw propError(400, `${name} is required`);
  const out = clean(value);
  if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
  return out;
}
const bodyOf = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});
function onlyKeys(body, allowed) {
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 60)}`);
}

// ---------- who is calling ----------

// The tenant side: the caller's selected tenancy must be OPEN. An ended tenancy keeps its own ledger elsewhere but has no live room.
async function memberFromReq(req) {
  const { row } = await selectedTenancy(req);
  if (row.status !== 'active') throw propError(403, 'you are not living in a room right now');
  const [[room]] = await pool.query('SELECT `public_id`, `unit_category` FROM `room` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [row.room_id, req.tenant.accountId]);
  const UNIT_WORD = { flat: 'Flat', house: 'House', shop: 'Shop', office: 'Office', cabin: 'Cabin' };
  return {
    unitWord: UNIT_WORD[room.unit_category] || 'Room',
    owner: req.tenant.accountId, roomId: row.room_id, roomPublicId: room.public_id, roomName: row.room_name, propertyName: row.property_name,
    tenantId: req.tenant.id, name: req.tenant.name, userId: req.context.userId || null,
  };
}

// The WhatsApp side: t is what bot.service findTenant returned (an active tenant with an active tenancy; room_id is selected there).
function memberFromBot(t, roomName) {
  return { owner: t.owner_account_id, roomId: t.room_id, roomPublicId: null, roomName: roomName || '', propertyName: t.property_name, tenantId: t.tenant_id, name: t.name, userId: t.user_id || null };
}

async function hostRoom(owner, roomPublicId) {
  const id = pathId(roomPublicId, 'room');
  const [[r]] = await pool.query(
    `SELECT r.id, r.public_id, r.name, r.status, p.id AS property_id, p.public_id AS property_public_id, p.name AS property_name
       FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id JOIN \`building\` b ON b.id = f.building_id
       JOIN \`property\` p ON p.id = b.property_id AND p.owner_account_id = r.owner_account_id
      WHERE r.public_id = ? AND r.owner_account_id = ? LIMIT 1`, [id, owner]);
  if (!r) throw notFound('room');
  return r;
}

// ---------- members, status ----------

async function members(owner, roomId) {
  const [rows] = await pool.query(
    `SELECT te.id AS tenant_id, te.name, te.phone, te.app_access, MIN(ty.created_at) AS joined_at, s.status AS st, s.updated_at AS st_at
       FROM \`tenancy\` ty
       JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id AND te.status = 'active'
       LEFT JOIN \`room_member_status\` s ON s.room_id = ty.room_id AND s.tenant_id = te.id
      WHERE ty.room_id = ? AND ty.owner_account_id = ? AND ty.status = 'active'
      GROUP BY te.id, te.name, te.phone, te.app_access, s.status, s.updated_at
      ORDER BY MIN(ty.id)`, [roomId, owner]);
  const now = Date.now();
  return rows.map((r) => ({
    tenantId: r.tenant_id, name: r.name, first: first(r.name), phone: r.phone, appAccess: r.app_access, joinedAt: r.joined_at,
    status: r.st && now - new Date(r.st_at).getTime() <= STATUS_FRESH_HOURS * HOUR ? r.st : null,
  }));
}

async function setStatus(m, value) {
  if (value !== null && !STATUSES.includes(value)) throw propError(400, `status must be one of: ${STATUSES.join(', ')} (or null to stop sharing)`);
  if (value === null) await pool.query('DELETE FROM `room_member_status` WHERE `room_id` = ? AND `tenant_id` = ? AND `owner_account_id` = ?', [m.roomId, m.tenantId, m.owner]);
  else {
    await pool.query(
      'INSERT INTO `room_member_status` (`owner_account_id`, `room_id`, `tenant_id`, `status`, `updated_at`) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE `status` = VALUES(`status`), `updated_at` = VALUES(`updated_at`)',
      [m.owner, m.roomId, m.tenantId, value, new Date()]
    );
  }
  return { status: value, label: value ? STATUS_LABEL[value] : null };
}

const whoIsInside = (list) => {
  const inRoom = list.filter((x) => x.status === 'at_room').map((x) => x.first);
  const sleeping = list.filter((x) => x.status === 'sleeping').map((x) => x.first);
  let answer;
  if (inRoom.length) answer = `${inRoom.join(', ')} ${inRoom.length === 1 ? 'is' : 'are'} in the room${sleeping.length ? ` (${sleeping.join(', ')} sleeping)` : ''}`;
  else if (sleeping.length) answer = `${sleeping.join(', ')} ${sleeping.length === 1 ? 'is' : 'are'} sleeping in the room`;
  else answer = 'Nobody has said they are in the room';
  return { at_room: inRoom, sleeping, count: inRoom.length + sleeping.length, answer };
};

// ---------- shared assets ----------

async function ensureAssets(owner, roomId) {
  const [[c]] = await pool.query('SELECT COUNT(*) AS c FROM `room_asset` WHERE `room_id` = ? AND `owner_account_id` = ?', [roomId, owner]);
  if (n(c.c) > 0) return;
  await withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `room` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [roomId, owner]);
    const [[again]] = await conn.query('SELECT COUNT(*) AS c FROM `room_asset` WHERE `room_id` = ? AND `owner_account_id` = ?', [roomId, owner]);
    if (n(again.c) > 0) return;
    let order = 0;
    for (const a of DEFAULT_ASSETS) {
      order += 1;
      await conn.query('INSERT INTO `room_asset` (`public_id`, `owner_account_id`, `room_id`, `kind`, `label`, `icon`, `sort_order`) VALUES (?, ?, ?, ?, ?, ?, ?)', [newPublicId(), owner, roomId, a.kind, a.label, a.icon, order]);
    }
  });
}

async function listAssets(owner, roomId, memberList, meId) {
  await ensureAssets(owner, roomId);
  const [rows] = await pool.query('SELECT * FROM `room_asset` WHERE `room_id` = ? AND `owner_account_id` = ? AND `active` = 1 ORDER BY `sort_order`, `id`', [roomId, owner]);
  const [events] = rows.length
    ? await pool.query('SELECT `asset_id`, `holder_name`, `status_note`, `created_at` FROM `room_asset_event` WHERE `owner_account_id` = ? AND `room_id` = ? ORDER BY `id` DESC LIMIT 200', [owner, roomId])
    : [[]];
  return rows.map((a) => {
    const holder = a.holder_tenant_id ? memberList.find((x) => x.tenantId === a.holder_tenant_id) : null;
    const history = events.filter((e) => e.asset_id === a.id).slice(0, HISTORY_SHOWN).map((e) => ({ at: new Date(e.created_at).toISOString(), holder: e.holder_name || null, note: e.status_note || null }));
    return {
      public_id: a.public_id, kind: a.kind, label: a.label, icon: a.icon,
      holder: holder ? { name: holder.first, is_me: holder.tenantId === meId } : null,
      status_note: a.status_note || null, updated_at: new Date(a.updated_at).toISOString(), history,
    };
  });
}

async function assetOf(owner, roomId, publicId) {
  const [[a]] = await pool.query('SELECT * FROM `room_asset` WHERE `public_id` = ? AND `room_id` = ? AND `owner_account_id` = ? AND `active` = 1 LIMIT 1', [pathId(publicId, 'asset'), roomId, owner]);
  if (!a) throw notFound('asset');
  return a;
}

// input: { preset } or { holder: 'me' | 'none', note }. Returns the asset as the screens show it.
async function handoff(m, asset, input) {
  const body = bodyOf(input);
  onlyKeys(body, ['preset', 'holder', 'note']);
  let holder; let note;
  if (body.preset !== undefined) {
    const p = PRESETS[body.preset];
    if (!p) throw propError(400, `preset must be one of: ${Object.keys(PRESETS).join(', ')}`);
    if (p.kind !== asset.kind && !(p.kind === 'water' && ['water', 'gas', 'other'].includes(asset.kind))) throw propError(400, 'that quick action is not for this item');
    holder = p.holder; note = p.note;
  } else {
    if (!['me', 'none'].includes(body.holder)) throw propError(400, "holder must be 'me' or 'none'");
    holder = body.holder;
    note = body.note === undefined || body.note === null || body.note === '' ? null : text(body.note, 'note', MAX_NOTE_CHARS);
  }
  const holderId = holder === 'me' ? m.tenantId : null;
  await withTransaction(async (conn) => {
    await conn.query('UPDATE `room_asset` SET `holder_tenant_id` = ?, `status_note` = ?, `updated_at` = ? WHERE `id` = ? AND `room_id` = ? AND `owner_account_id` = ?', [holderId, note, new Date(), asset.id, m.roomId, m.owner]);
    await conn.query('INSERT INTO `room_asset_event` (`owner_account_id`, `room_id`, `asset_id`, `holder_name`, `status_note`) VALUES (?, ?, ?, ?, ?)', [m.owner, m.roomId, asset.id, holder === 'me' ? first(m.name) : null, note]);
    await conn.query(
      'DELETE FROM `room_asset_event` WHERE `asset_id` = ? AND `id` NOT IN (SELECT `id` FROM (SELECT `id` FROM `room_asset_event` WHERE `asset_id` = ? ORDER BY `id` DESC LIMIT ?) keep)',
      [asset.id, asset.id, HISTORY_KEEP]
    );
  });
  const line = holder === 'me' ? `${asset.icon} ${asset.label}: ${first(m.name)} has it${note ? ` (${note.toLowerCase()})` : ''}` : `${asset.icon} ${asset.label}: ${note || 'not with anyone'} (${first(m.name)})`;
  await post(m, { kind: 'asset', authorRole: 'tenant', body: line, notify: 'routine' });
  const list = await members(m.owner, m.roomId);
  return (await listAssets(m.owner, m.roomId, list, m.tenantId)).find((a) => a.public_id === asset.public_id);
}

// WhatsApp: a preset by its code on the first active asset of the right kind.
async function presetByCode(m, code) {
  const p = PRESETS[code];
  if (!p) throw propError(400, 'unknown quick action');
  await ensureAssets(m.owner, m.roomId);
  const [rows] = await pool.query('SELECT * FROM `room_asset` WHERE `room_id` = ? AND `owner_account_id` = ? AND `active` = 1 ORDER BY (`kind` = ?) DESC, `sort_order`, `id` LIMIT 1', [m.roomId, m.owner, p.kind]);
  if (!rows[0] || rows[0].kind !== p.kind) throw propError(404, `this room has no ${p.kind} item to update`);
  return handoff(m, rows[0], { preset: code });
}

// Owner: add, rename, hide an asset. Only owner; the labels are free text (40 characters), the icon one emoji or short symbol.
async function hostAddAsset(owner, roomPublicId, body, ctx) {
  const room = await hostRoom(owner, roomPublicId);
  const input = bodyOf(body);
  onlyKeys(input, ['label', 'icon', 'kind']);
  const label = text(input.label, 'label', 40);
  const icon = input.icon === undefined ? '📦' : text(input.icon, 'icon', 8);
  const kind = input.kind === undefined ? 'other' : input.kind;
  if (!ASSET_KINDS.includes(kind)) throw propError(400, `kind must be one of: ${ASSET_KINDS.join(', ')}`);
  await ensureAssets(owner, room.id);
  const [[c]] = await pool.query('SELECT COUNT(*) AS c, COALESCE(MAX(`sort_order`), 0) AS o FROM `room_asset` WHERE `room_id` = ? AND `owner_account_id` = ? AND `active` = 1', [room.id, owner]);
  if (n(c.c) >= 12) throw propError(409, 'a room can have at most 12 shared items');
  const publicId = newPublicId();
  await pool.query('INSERT INTO `room_asset` (`public_id`, `owner_account_id`, `room_id`, `kind`, `label`, `icon`, `sort_order`) VALUES (?, ?, ?, ?, ?, ?, ?)', [publicId, owner, room.id, kind, label, icon, n(c.o) + 1]);
  await audit.record(ctx, { action: ACTIONS.ROOM_BUS_ASSET, entityType: 'room_asset', entityPublicId: publicId, propertyPublicId: room.property_public_id, summary: `Added the shared item ${audit.quote(label)} to room ${audit.quote(room.name)}` });
  return hostRoomView(owner, room.public_id);
}

async function hostEditAsset(owner, assetPublicId, body, ctx) {
  const id = pathId(assetPublicId, 'asset');
  const [[a]] = await pool.query(
    `SELECT a.*, r.public_id AS room_public_id, r.name AS room_name, p.public_id AS property_public_id
       FROM \`room_asset\` a JOIN \`room\` r ON r.id = a.room_id JOIN \`floor\` f ON f.id = r.floor_id JOIN \`building\` b ON b.id = f.building_id JOIN \`property\` p ON p.id = b.property_id
      WHERE a.public_id = ? AND a.owner_account_id = ? LIMIT 1`, [id, owner]);
  if (!a) throw notFound('asset');
  const input = bodyOf(body);
  onlyKeys(input, ['label', 'icon', 'active']);
  const sets = []; const args = [];
  if (input.label !== undefined) { sets.push('`label` = ?'); args.push(text(input.label, 'label', 40)); }
  if (input.icon !== undefined) { sets.push('`icon` = ?'); args.push(text(input.icon, 'icon', 8)); }
  if (input.active !== undefined) {
    if (typeof input.active !== 'boolean') throw propError(400, 'active must be true or false');
    sets.push('`active` = ?'); args.push(input.active ? 1 : 0);
  }
  if (sets.length === 0) throw propError(400, 'nothing to change');
  await pool.query(`UPDATE \`room_asset\` SET ${sets.join(', ')} WHERE \`id\` = ? AND \`owner_account_id\` = ?`, [...args, a.id, owner]);
  await audit.record(ctx, { action: ACTIONS.ROOM_BUS_ASSET, entityType: 'room_asset', entityPublicId: a.public_id, propertyPublicId: a.property_public_id, summary: `Changed the shared item ${audit.quote(a.label)} of room ${audit.quote(a.room_name)}` });
  return hostRoomView(owner, a.room_public_id);
}

// ---------- posts and delivery ----------

async function insertPost(conn, p) {
  const publicId = newPublicId();
  const [ins] = await conn.query(
    'INSERT INTO `room_post` (`public_id`, `owner_account_id`, `room_id`, `kind`, `author_role`, `author_tenant_id`, `author_name`, `body`, `pinned`, `batch_id`, `created_at`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [publicId, p.owner, p.roomId, p.kind, p.authorRole, p.authorTenantId || null, p.authorName ? clip(first(p.authorName), 80) : null, clip(p.body, MAX_POST_CHARS), p.pinned ? 1 : 0, p.batchId || null, new Date()]
  );
  return { id: ins.insertId, public_id: publicId };
}

// A routine WhatsApp line, only for a tenant who does not use the app, only inside their free 24 hour window, never while Sleeping / DND.
async function deliverRoutine(owner, list, line, excludeTenantId) {
  const out = { sent: 0, skipped: 0 };
  for (const x of list) {
    if (x.tenantId === excludeTenantId) continue;
    if (appActive(x.appAccess) || x.status === 'sleeping' || !x.phone || !sender.whatsappConfigured() || !(await tickets.inWindow(x.phone))) { out.skipped += 1; continue; }
    const r = await sender.sendBotText(x.phone, line, { ownerAccountId: owner });
    if (r && r.sent) out.sent += 1; else out.skipped += 1;
  }
  return out;
}

// Free form when the window is open, else the one room alert template (if named). Sleeping / DND is ignored on purpose.
async function deliverCritical(owner, phone, line) {
  if (!phone || !sender.whatsappConfigured()) return { sent: false, skipped: 'not_configured' };
  try {
    if (await tickets.inWindow(phone)) return { ...(await sender.sendBotText(phone, line, { ownerAccountId: owner })), mode: 'free' };
    return { ...(await sender.sendRoomAlert(phone, line, { ownerAccountId: owner })), mode: 'template' };
  } catch (_e) { return { sent: false, error: true }; }
}

// Adds a post to a room feed and fans it out. notify: 'none' | 'routine'. Returns the stored post.
async function post(m, p) {
  const row = await insertPost(pool, { owner: m.owner, roomId: m.roomId, kind: p.kind, authorRole: p.authorRole, authorTenantId: p.authorRole === 'tenant' ? m.tenantId : null, authorName: p.authorRole === 'tenant' ? m.name : p.authorName, body: p.body, pinned: p.pinned, batchId: p.batchId });
  if (p.notify === 'routine') {
    tickets.background((async () => deliverRoutine(m.owner, await members(m.owner, m.roomId), `${p.authorRole === 'tenant' ? `[Room ${m.roomName}] ` : ''}${p.body}`, p.authorRole === 'tenant' ? m.tenantId : null))());
  }
  return row;
}

async function sendMessage(m, body) {
  const input = bodyOf(body);
  onlyKeys(input, ['body']);
  const textBody = text(input.body, 'body', MAX_POST_CHARS);
  const [[c]] = await pool.query('SELECT COUNT(*) AS c FROM `room_post` WHERE `room_id` = ? AND `author_tenant_id` = ? AND `kind` = ? AND `created_at` >= ?', [m.roomId, m.tenantId, 'message', new Date(Date.now() - 10 * 60 * 1000)]);
  if (n(c.c) >= 20) throw propError(429, 'slow down a little: too many messages in 10 minutes');
  await post(m, { kind: 'message', authorRole: 'tenant', body: textBody, notify: 'routine' });
  return { ok: true };
}

const istDayStart = () => new Date(`${ist.istDateOf(new Date())}T00:00:00+05:30`);

async function criticalUsed(owner, roomId) {
  const [[c]] = await pool.query("SELECT COUNT(*) AS c FROM `room_post` WHERE `room_id` = ? AND `owner_account_id` = ? AND `kind` = 'critical' AND `created_at` >= ?", [roomId, owner, istDayStart()]);
  return n(c.c);
}
const quota = (used) => ({ used, cap: CRITICAL_DAILY_CAP, remaining: Math.max(0, CRITICAL_DAILY_CAP - used) });

// The urgent room ping (PWA button or "@room text" on WhatsApp). At most 3 per room per IST day: the count and the insert run under a lock on the room row.
async function sendCritical(m, { message, notifyOwner = false } = {}) {
  const line = text(message, 'message', MAX_PING_CHARS);
  const made = await withTransaction(async (conn) => {
    await conn.query('SELECT `id` FROM `room` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [m.roomId, m.owner]);
    const [[c]] = await conn.query("SELECT COUNT(*) AS c FROM `room_post` WHERE `room_id` = ? AND `owner_account_id` = ? AND `kind` = 'critical' AND `created_at` >= ?", [m.roomId, m.owner, istDayStart()]);
    if (n(c.c) >= CRITICAL_DAILY_CAP) throw propError(429, `This room has already used its ${CRITICAL_DAILY_CAP} urgent pings today. Please call your roommates instead.`, { quota: quota(n(c.c)) });
    const row = await insertPost(conn, { owner: m.owner, roomId: m.roomId, kind: 'critical', authorRole: 'tenant', authorTenantId: m.tenantId, authorName: m.name, body: line });
    return { row, used: n(c.c) + 1 };
  });
  require('../notifications/notifications.service').roomAlert(m.owner, m.roomName, first(m.name), clip(line, 200));
  tickets.background(fanOutCritical(m, line, notifyOwner));
  return { post_id: made.row.public_id, quota: quota(made.used) };
}

async function fanOutCritical(m, line, notifyOwner) {
  const text1 = clip(`🚨 URGENT, room ${m.roomName}, from ${first(m.name)}: ${line}`, 400);
  const out = { free: 0, template: 0, skipped: 0 };
  const count = (r) => { if (r && r.sent) out[r.mode === 'free' ? 'free' : 'template'] += 1; else out.skipped += 1; };
  for (const x of await members(m.owner, m.roomId)) {
    if (x.tenantId === m.tenantId) continue;
    count(await deliverCritical(m.owner, x.phone, text1));
  }
  const [[a]] = await pool.query('SELECT `room_bus_critical_to_owner` AS flag FROM `owner_account` WHERE `id` = ? LIMIT 1', [m.owner]);
  if (notifyOwner || (a && a.flag)) {
    const [[u]] = await pool.query("SELECT `phone` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' AND `status` = 'active' ORDER BY `id` LIMIT 1", [m.owner]);
    if (u) count(await deliverCritical(m.owner, u.phone, text1));
  }
  return out;
}

// ---------- read receipts ----------

// The caller opened the room: every critical ping, announcement and megaphone post visible to them is marked seen (once).
async function markSeen(m) {
  const [r] = await pool.query(
    `INSERT IGNORE INTO \`room_post_seen\` (\`owner_account_id\`, \`post_id\`, \`tenant_id\`, \`seen_at\`)
     SELECT ?, p.id, ?, ? FROM \`room_post\` p WHERE p.room_id = ? AND p.owner_account_id = ? AND p.kind IN (${SEEN_KINDS.map(() => '?').join(',')})`,
    [m.owner, m.tenantId, new Date(), m.roomId, m.owner, ...SEEN_KINDS]
  );
  return { marked: r.affectedRows };
}

function seenText(seen, total, pending) {
  if (total === 0) return 'Nobody else is in the room';
  if (seen >= total) return `Seen by all ${total}`;
  return `${seen} of ${total} seen · ${pending.slice(0, 3).join(', ')}${pending.length > 3 ? ` +${pending.length - 3}` : ''} ${pending.length === 1 ? "hasn't" : "haven't"}`;
}

// ---------- the scoreboard of the room's shared bills ----------

// Only bills of a room's OWN meter account (utility_account.room_id) that were split between the room. Total, who paid, who is pending. No per person amount.
async function scoreboard(owner, roomId) {
  const [rows] = await pool.query(
    `SELECT b.id AS bill_id, b.period_ym, ua.utility_type, c.amount_paise, te.name,
            COALESCE((SELECT SUM(a.amount_paise) FROM \`payment_allocation\` a WHERE a.charge_id = c.id), 0) AS paid
       FROM \`utility_bill\` b
       JOIN \`utility_account\` ua ON ua.id = b.utility_account_id AND ua.owner_account_id = b.owner_account_id AND ua.room_id = ?
       JOIN \`rent_charge\` c ON c.utility_bill_id = b.id AND c.owner_account_id = b.owner_account_id AND c.kind = 'utility'
       JOIN \`tenancy\` ty ON ty.id = c.tenancy_id AND ty.owner_account_id = c.owner_account_id
       JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
      WHERE b.owner_account_id = ? AND b.status = 'distributed' AND b.period_ym >= ?
      ORDER BY b.period_ym DESC, b.id DESC LIMIT 200`,
    [roomId, owner, ist.monthKey(ist.addMonths(ist.istDateOf(new Date()), -3))]
  );
  const bills = new Map();
  for (const r of rows) {
    if (!bills.has(r.bill_id)) bills.set(r.bill_id, { period: r.period_ym, type: r.utility_type, total: 0, people: 0, paid: 0, pendingNames: [] });
    const b = bills.get(r.bill_id);
    b.total += n(r.amount_paise); b.people += 1;
    if (n(r.paid) >= n(r.amount_paise)) b.paid += 1; else b.pendingNames.push(first(r.name));
  }
  return [...bills.values()].slice(0, 3).map((b) => ({
    period: b.period, utility_type: b.type, total_paise: b.total, people: b.people, paid: b.paid, pending: b.people - b.paid, pending_names: b.pendingNames,
    text: `Total ${rupeesText(b.total)} · ${b.paid}/${b.people} Paid · ${b.people - b.paid} Pending`,
  }));
}

// After a bill is split between tenants: if it belongs to a room's own meter, the room feed gets one line with the scoreboard. In app, free.
async function runBillDistributed(owner, billPublicId) {
  try {
    const [[b]] = await pool.query(
      `SELECT b.id, b.period_ym, ua.room_id, ua.utility_type, r.name AS room_name FROM \`utility_bill\` b
         JOIN \`utility_account\` ua ON ua.id = b.utility_account_id AND ua.room_id IS NOT NULL JOIN \`room\` r ON r.id = ua.room_id
        WHERE b.public_id = ? AND b.owner_account_id = ? LIMIT 1`, [billPublicId, owner]);
    if (!b) return;
    const board = (await scoreboard(owner, b.room_id)).find((x) => x.period === b.period_ym && x.utility_type === b.utility_type);
    const label = b.utility_type === 'electricity' ? 'Electricity' : b.utility_type[0].toUpperCase() + b.utility_type.slice(1);
    const line = `🧾 ${label} bill ${b.period_ym} posted. ${board ? board.text : ''}`.trim();
    const m = { owner, roomId: b.room_id, roomName: b.room_name };
    await post(m, { kind: 'bill', authorRole: 'system', authorName: 'Bill', body: line, notify: 'routine' });
  } catch (_e) { /* a room feed line is never worth failing a bill */ }
}

// A maintenance ticket changed status. Only maintenance tickets (shared by nature), only the code and the new status, never the text.
async function runTicketStatus(owner, requestPublicId) {
  try {
    const [[q]] = await pool.query(
      `SELECT q.ticket_code, q.status, q.type, ty.room_id, r.name AS room_name FROM \`tenant_request\` q JOIN \`tenancy\` ty ON ty.id = q.tenancy_id JOIN \`room\` r ON r.id = ty.room_id
        WHERE q.public_id = ? AND q.owner_account_id = ? LIMIT 1`, [requestPublicId, owner]);
    if (!q || q.type !== 'maintenance') return;
    const words = { open: 'open', in_progress: 'being worked on', resolved: 'resolved', closed: 'closed' };
    await post({ owner, roomId: q.room_id, roomName: q.room_name }, { kind: 'ticket', authorRole: 'system', authorName: 'Tickets', body: `🔧 Maintenance ticket ${q.ticket_code} is ${words[q.status] || q.status}.`, notify: 'routine' });
  } catch (_e) { /* ignored */ }
}

// Run in the background (and remembered, so tests wait for them with tickets.settle()); neither can fail the request that triggered it.
const onBillDistributed = (owner, billPublicId) => tickets.background(runBillDistributed(owner, billPublicId));
const onTicketStatus = (owner, requestPublicId) => tickets.background(runTicketStatus(owner, requestPublicId));

// ---------- the feed and the two views ----------

async function feed(owner, roomId, memberList, { sinceJoin, meId } = {}) {
  const args = [roomId, owner];
  let where = 'p.room_id = ? AND p.owner_account_id = ?';
  // A newcomer does not read what the earlier tenants wrote; owner announcements pinned to the room stay.
  if (sinceJoin) { where += ' AND (p.created_at >= ? OR p.pinned = 1)'; args.push(sinceJoin); }
  const [rows] = await pool.query(`SELECT p.* FROM \`room_post\` p WHERE ${where} ORDER BY p.pinned DESC, p.id DESC LIMIT ?`, [...args, FEED_LIMIT]);
  const ids = rows.filter((r) => SEEN_KINDS.includes(r.kind)).map((r) => r.id);
  const [seenRows] = ids.length ? await pool.query(`SELECT \`post_id\`, \`tenant_id\` FROM \`room_post_seen\` WHERE \`post_id\` IN (${ids.map(() => '?').join(',')})`, ids) : [[]];
  return rows.map((r) => {
    const out = {
      public_id: r.public_id, kind: r.kind, pinned: Boolean(r.pinned), body: r.body, at: new Date(r.created_at).toISOString(),
      author: { name: r.author_name || (r.author_role === 'owner' ? 'Host' : 'Room'), role: r.author_role }, mine: Boolean(meId) && r.author_tenant_id === meId,
    };
    if (SEEN_KINDS.includes(r.kind)) {
      const audience = memberList.filter((x) => x.tenantId !== r.author_tenant_id);
      const seenSet = new Set(seenRows.filter((s) => s.post_id === r.id).map((s) => s.tenant_id));
      const pending = audience.filter((x) => !seenSet.has(x.tenantId)).map((x) => x.first);
      out.seen_by = { seen: audience.length - pending.length, total: audience.length, pending, text: seenText(audience.length - pending.length, audience.length, pending) };
    }
    return out;
  });
}

const memberView = (x, meId) => ({ name: x.first, status: x.status, status_label: x.status ? STATUS_LABEL[x.status] : null, is_me: x.tenantId === meId });

// GET /me/room
async function tenantHome(req) {
  const m = await memberFromReq(req);
  const list = await members(m.owner, m.roomId);
  const me = list.find((x) => x.tenantId === m.tenantId);
  const [assets, board, posts, used] = await Promise.all([
    listAssets(m.owner, m.roomId, list, m.tenantId), scoreboard(m.owner, m.roomId),
    feed(m.owner, m.roomId, list, { sinceJoin: me ? me.joinedAt : null, meId: m.tenantId }), criticalUsed(m.owner, m.roomId),
  ]);
  return {
    room: { public_id: m.roomPublicId, name: m.roomName, property: m.propertyName, unit_word: m.unitWord || 'Room' },
    me: { name: first(m.name), status: me ? me.status : null, status_label: me && me.status ? STATUS_LABEL[me.status] : null },
    statuses: STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })),
    members: list.map((x) => memberView(x, m.tenantId)),
    inside: whoIsInside(list),
    assets, scoreboard: board,
    pinned: posts.filter((p) => p.pinned), feed: posts.filter((p) => !p.pinned),
    critical: quota(used),
    presets: Object.entries(PRESETS).map(([code, p]) => ({ code, kind: p.kind, label: { took_key: 'Took key to office', shoe_rack: 'At shoe-rack', inside: 'Inside room', empty: 'Water can empty', refilled: 'Water can refilled' }[code] })),
  };
}

async function tenantSetStatus(req, body) {
  const m = await memberFromReq(req);
  const input = bodyOf(body);
  onlyKeys(input, ['status']);
  if (input.status === undefined) throw propError(400, 'status is required (or null to stop sharing)');
  return setStatus(m, input.status);
}

async function tenantHandoff(req, assetPublicId, body) {
  const m = await memberFromReq(req);
  return { asset: await handoff(m, await assetOf(m.owner, m.roomId, assetPublicId), body) };
}

async function tenantMessage(req, body) { return sendMessage(await memberFromReq(req), body); }

async function tenantPing(req, body) {
  const m = await memberFromReq(req);
  const input = bodyOf(body);
  onlyKeys(input, ['message', 'notify_owner']);
  if (input.notify_owner !== undefined && typeof input.notify_owner !== 'boolean') throw propError(400, 'notify_owner must be true or false');
  return sendCritical(m, { message: input.message, notifyOwner: input.notify_owner === true });
}

async function tenantSeen(req) { return markSeen(await memberFromReq(req)); }

// ---------- the host side ----------

function doorOf(room) {
  const app = require('../../utils/appUrls').buildTenantAppDeepLink('room');
  const wa = String(process.env.WHATSAPP_BUSINESS_NUMBER || '').replace(/\D/g, '');
  return { app_url: app, whatsapp_url: wa ? `https://wa.me/${wa}?text=${encodeURIComponent('@room')}` : null, room_name: room.name, property: room.property_name };
}

// GET /room-bus/rooms/:roomId: the live card of one room for the owner and staff (same as the tenants see, plus the door poster data).
async function hostRoomView(owner, roomPublicId) {
  const room = await hostRoom(owner, roomPublicId);
  const list = await members(owner, room.id);
  const [assets, board, posts, used] = await Promise.all([listAssets(owner, room.id, list, null), scoreboard(owner, room.id), feed(owner, room.id, list, {}), criticalUsed(owner, room.id)]);
  const [[a]] = await pool.query('SELECT `room_bus_critical_to_owner` AS flag FROM `owner_account` WHERE `id` = ? LIMIT 1', [owner]);
  return {
    room: { public_id: room.public_id, name: room.name, property: room.property_name, property_id: room.property_public_id, active: room.status === 'active' },
    members: list.map((x) => memberView(x, null)), inside: whoIsInside(list), assets, scoreboard: board,
    pinned: posts.filter((p) => p.pinned), feed: posts.filter((p) => !p.pinned), critical: quota(used),
    critical_to_owner: Boolean(a && a.flag), door: doorOf(room),
  };
}

// POST /room-bus/broadcast: scope 'all' (every active room of a property), 'rooms' (a list) or 'room' (one). The post is pinned unless pin is false. Routine delivery.
async function broadcast(owner, body, ctx) {
  const input = bodyOf(body);
  onlyKeys(input, ['scope', 'property_id', 'room_ids', 'body', 'pin']);
  if (!['all', 'rooms', 'room'].includes(input.scope)) throw propError(400, "scope must be 'all', 'rooms' or 'room'");
  const message = text(input.body, 'body', MAX_POST_CHARS);
  if (input.pin !== undefined && typeof input.pin !== 'boolean') throw propError(400, 'pin must be true or false');
  const pin = input.pin !== false;
  let rooms;
  let propertyPublic = null;
  if (input.scope === 'all') {
    if (typeof input.property_id !== 'string' || !UUID.test(input.property_id)) throw propError(400, 'property_id is invalid');
    const [[p]] = await pool.query('SELECT `id`, `public_id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [input.property_id.toLowerCase(), owner]);
    if (!p) throw notFound('property');
    propertyPublic = p.public_id;
    [rooms] = await pool.query(
      "SELECT r.id, r.name FROM `room` r JOIN `floor` f ON f.id = r.floor_id JOIN `building` b ON b.id = f.building_id WHERE b.property_id = ? AND r.owner_account_id = ? AND r.status = 'active' ORDER BY r.id", [p.id, owner]);
    rooms = require('../../utils/naturalSort').sortNatural(rooms, 'name');
  } else {
    const ids = input.scope === 'room' ? (typeof input.room_ids === 'string' ? [input.room_ids] : input.room_ids) : input.room_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BROADCAST_ROOMS || (input.scope === 'room' && ids.length !== 1)) throw propError(400, input.scope === 'room' ? 'room_ids must hold exactly one room id' : 'room_ids must be a list of room ids');
    for (const id of ids) if (typeof id !== 'string' || !UUID.test(id)) throw propError(400, 'room_ids is invalid');
    const unique = [...new Set(ids.map((x) => x.toLowerCase()))];
    [rooms] = await pool.query(`SELECT r.id, r.name FROM \`room\` r WHERE r.owner_account_id = ? AND r.public_id IN (${unique.map(() => '?').join(',')})`, [owner, ...unique]);
    if (rooms.length !== unique.length) throw notFound('room');
  }
  if (rooms.length === 0) throw propError(409, 'there is no active room to send this to');
  const batch = newPublicId();
  await withTransaction(async (conn) => {
    for (const r of rooms) await insertPost(conn, { owner, roomId: r.id, kind: 'broadcast', authorRole: 'owner', authorName: 'Host', body: message, pinned: pin, batchId: batch });
  });
  tickets.background((async () => {
    for (const r of rooms) await deliverRoutine(owner, await members(owner, r.id), `📢 Host: ${message}`, null);
  })());
  await audit.record(ctx, {
    action: ACTIONS.ROOM_BUS_BROADCAST, entityType: 'room_post', entityPublicId: batch, ...(propertyPublic ? { propertyPublicId: propertyPublic } : {}),
    summary: `Sent a building megaphone to ${rooms.length} room${rooms.length === 1 ? '' : 's'}${pin ? ' (pinned)' : ''}`,
  });
  return { batch_id: batch, rooms: rooms.length, pinned: pin };
}

// PATCH /room-bus/posts/:postId: unpin (or pin again). DELETE removes the post from that room's feed.
async function hostPostLookup(owner, postPublicId) {
  const [[p]] = await pool.query('SELECT p.*, r.public_id AS room_public_id FROM `room_post` p JOIN `room` r ON r.id = p.room_id WHERE p.public_id = ? AND p.owner_account_id = ? LIMIT 1', [pathId(postPublicId, 'post'), owner]);
  if (!p) throw notFound('post');
  return p;
}
async function hostPinPost(owner, postPublicId, body) {
  const p = await hostPostLookup(owner, postPublicId);
  const input = bodyOf(body);
  onlyKeys(input, ['pinned']);
  if (typeof input.pinned !== 'boolean') throw propError(400, 'pinned must be true or false');
  if (!['broadcast', 'announce'].includes(p.kind)) throw propError(409, 'only a host announcement can be pinned');
  await pool.query('UPDATE `room_post` SET `pinned` = ? WHERE `id` = ?', [input.pinned ? 1 : 0, p.id]);
  return hostRoomView(owner, p.room_public_id);
}
async function hostDeletePost(owner, postPublicId, ctx) {
  const p = await hostPostLookup(owner, postPublicId);
  await pool.query('DELETE FROM `room_post` WHERE `id` = ?', [p.id]);
  await audit.record(ctx, { action: ACTIONS.ROOM_BUS_BROADCAST, entityType: 'room_post', entityPublicId: p.public_id, summary: 'Removed a post from a room feed' });
  return hostRoomView(owner, p.room_public_id);
}

async function getSettings(owner) {
  const [[a]] = await pool.query('SELECT `room_bus_critical_to_owner` AS flag FROM `owner_account` WHERE `id` = ? LIMIT 1', [owner]);
  return { critical_to_owner: Boolean(a && a.flag), daily_cap: CRITICAL_DAILY_CAP };
}
async function putSettings(owner, body, ctx) {
  const input = bodyOf(body);
  onlyKeys(input, ['critical_to_owner']);
  if (typeof input.critical_to_owner !== 'boolean') throw propError(400, 'critical_to_owner must be true or false');
  const [[acct]] = await pool.query('SELECT `public_id` FROM `owner_account` WHERE `id` = ? LIMIT 1', [owner]);
  await pool.query('UPDATE `owner_account` SET `room_bus_critical_to_owner` = ? WHERE `id` = ?', [input.critical_to_owner ? 1 : 0, owner]);
  await audit.record(ctx, { action: ACTIONS.ACCOUNT_UPDATE, entityType: 'owner_account', entityPublicId: acct.public_id, summary: `Turned urgent room pings to the owner ${input.critical_to_owner ? 'on' : 'off'}` });
  return getSettings(owner);
}

// "Who is inside?" for the WhatsApp bot.
async function insideAnswer(m) { return whoIsInside(await members(m.owner, m.roomId)).answer; }

module.exports = {
  CRITICAL_DAILY_CAP, STATUSES, STATUS_LABEL, PRESETS,
  members, memberFromReq, memberFromBot, setStatus, presetByCode, sendCritical, sendMessage, insideAnswer, criticalUsed, quota,
  onBillDistributed, onTicketStatus,
  tenantHome, tenantSetStatus, tenantHandoff, tenantMessage, tenantPing, tenantSeen,
  hostRoomView, hostAddAsset, hostEditAsset, broadcast, hostPinPost, hostDeletePost, getSettings, putSettings,
};
