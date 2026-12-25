'use strict';

// Platform admin: delete one subscription (owner account) and everything that belongs to it.
//
// What is removed, for that one account only: its people (owner, staff, renters and their sign in codes, trusted browsers and recovery codes),
// properties, buildings, floors, units, beds, tenants, tenancies, rent, payments, pay links and submissions, utilities and bills, imports,
// renter requests, notification bell rows, activity, analytics and in app logs scoped to it, its registration record, support sessions, and every stored file (payment
// screenshots, meter photos, bills, ID documents, import files). Nothing else is touched: every statement is bound to this account id.
//
// The money tables point at each other with RESTRICT keys, so they are emptied child to parent, inside one transaction: either all of it goes or
// none of it. Files are removed from storage after the commit (storage has no transactions); a file that fails to delete is counted in the answer.
// The platform audit row is written inside the transaction, keeps the account's public id and counts (never a name, phone or email), and stays
// forever: the audit log has no foreign key to the account.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { isUuid } = require('../../utils/ids');
const authCache = require('../../middleware/authCache');
const pa = require('./audit');

// Columns that hold a storage key.
const FILE_COLUMNS = [
  ['payment_submission', 'screenshot_key'], ['import_batch', 'file_key'], ['meter_reading', 'photo_key'],
  ['utility_bill', 'doc_key'], ['tenant', 'id_doc_key'], ['tenant_request', 'photo_key'],
];

// Child to parent. Every table has owner_account_id.
const ACCOUNT_TABLES = [
  'room_post_seen', 'room_post', 'room_asset_event', 'room_asset', 'room_member_status',
  'tenant_request_message', 'tenant_request', 'structure_import',
  'import_row', 'import_mapping_pref', 'import_batch', 'opening_entry',
  'utility_charge_link', 'utility_bill', 'meter_reading', 'utility_account',
  'payment_submission', 'pay_link', 'payment_allocation', 'payment_reversal', 'payment',
  'vacate_notice', 'tenancy_deposit_deduction', 'unit_monthly_charge_item', 'rent_charge', 'tenancy_rent_change', 'tenancy_extra', 'tenancy_occupant', 'tenancy', 'tenant', 'receipt_counter',
  'building_expense', 'building_recurring_bill', 'building_expense_category', 'property_charge_head',
  'sharing_rent', 'recurring_charge_default', 'rent_reminder_slot', 'rent_reminder_log', 'property_config',
  'bed', 'room', 'meter_group', 'floor', 'building', 'property',
  'px_analytics_event', 'activity_log', 'system_event_log', 'owner_registration', 'user',
];

// Tables keyed by account_id, in delete order.
const ACCOUNT_ID_TABLES = ['onboarding_submission', 'onboarding_form', 'whatsapp_broadcast_log', 'whatsapp_custom_template', 'whatsapp_bot_custom_item', 'whatsapp_message_log', 'whatsapp_api_key', 'whatsapp_connected_account'];

const KEY = /^[0-9a-f]{32}\.(jpg|png|webp|pdf)$/;

async function counts(conn, accountId) {
  const one = async (sql) => Number((await conn.query(sql, [accountId]))[0][0].c);
  return {
    users: await one('SELECT COUNT(*) AS c FROM `user` WHERE `owner_account_id` = ?'),
    properties: await one('SELECT COUNT(*) AS c FROM `property` WHERE `owner_account_id` = ?'),
    units: await one('SELECT COUNT(*) AS c FROM `room` WHERE `owner_account_id` = ?'),
    tenants: await one('SELECT COUNT(*) AS c FROM `tenant` WHERE `owner_account_id` = ?'),
    payments: await one('SELECT COUNT(*) AS c FROM `payment` WHERE `owner_account_id` = ?'),
    rent_charges: await one('SELECT COUNT(*) AS c FROM `rent_charge` WHERE `owner_account_id` = ?'),
    utility_bills: await one('SELECT COUNT(*) AS c FROM `utility_bill` WHERE `owner_account_id` = ?'),
    requests: await one('SELECT COUNT(*) AS c FROM `tenant_request` WHERE `owner_account_id` = ?'),
  };
}

// What a delete would wipe, shown in the confirmation window before anything is removed. Read only.
async function preview(publicId) {
  if (!isUuid(publicId)) throw propError(404, 'account not found');
  const [[a]] = await pool.query('SELECT `id`, `public_id`, `name` FROM `owner_account` WHERE `public_id` = ? LIMIT 1', [publicId.toLowerCase()]);
  if (!a) throw propError(404, 'account not found');
  const c = await counts(pool, a.id);
  return { account_public_id: a.public_id, name: a.name, counts: c, records: Object.values(c).reduce((x, y) => x + y, 0) };
}

async function deleteAccount(admin, publicId, body, opts = {}) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['confirm', 'reason'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 5 || reason.length > 200) throw propError(400, 'a reason of 5 to 200 characters is required');
  if (!isUuid(publicId)) throw propError(404, 'account not found');

  const done = await withTransaction(async (conn) => {
    const [[a]] = await conn.query('SELECT `id`, `public_id`, `name`, `plan` FROM `owner_account` WHERE `public_id` = ? LIMIT 1 FOR UPDATE', [publicId.toLowerCase()]);
    if (!a) throw propError(404, 'account not found');
    // The phrase is typed in full: DELETE, a space, then the account name exactly as shown.
    if (typeof body.confirm !== 'string' || body.confirm !== `DELETE ${a.name}`) throw propError(400, `to confirm, type: DELETE ${a.name}`);

    const before = await counts(conn, a.id);
    const keys = [];
    for (const [table, column] of FILE_COLUMNS) {
      const [rows] = await conn.query(`SELECT \`${column}\` AS k FROM \`${table}\` WHERE \`owner_account_id\` = ? AND \`${column}\` IS NOT NULL`, [a.id]);
      for (const r of rows) if (typeof r.k === 'string' && KEY.test(r.k)) keys.push(r.k);
    }
    await conn.query('DELETE FROM `platform_impersonation` WHERE `account_id` = ?', [a.id]);
    // The notification bell rows are keyed by account_id (not owner_account_id), so they go here rather than through ACCOUNT_TABLES.
    await conn.query('DELETE FROM `owner_notification` WHERE `account_id` = ?', [a.id]);
    // Sprint 3 tables are keyed by account_id. Submissions first (they point at tenants and tenancies), then the forms; the WhatsApp hub rows point at rooms and properties.
    for (const table of ACCOUNT_ID_TABLES) {
      await conn.query(`DELETE FROM \`${table}\` WHERE \`account_id\` = ?`, [a.id]);
    }
    // WhatsApp bot chat state hangs off the tenant (no owner column), so it goes first, through the tenant.
    await conn.query('DELETE s FROM `whatsapp_bot_session` s JOIN `tenant` t ON t.id = s.tenant_id WHERE t.owner_account_id = ?', [a.id]);
    for (const table of ACCOUNT_TABLES) await conn.query(`DELETE FROM \`${table}\` WHERE \`owner_account_id\` = ?`, [a.id]);
    await conn.query('DELETE FROM `owner_account` WHERE `id` = ?', [a.id]);
    await pa.record(conn, { adminId: admin.id, action: opts.action || pa.ACTIONS.ACCOUNT_DELETED, targetAccountId: null, reason, meta: { ...(opts.userPublicId ? { user_public_id: opts.userPublicId } : {}), account_public_id: a.public_id, plan: a.plan, removed: before, files: keys.length } });
    return { publicId: a.public_id, before, keys };
  });

  authCache.clear();
  let removed = 0; let failed = 0;
  if (done.keys.length > 0) {
    const storage = require('../../storage').getStorage();
    for (const key of done.keys) {
      try { await storage.delete(key); removed += 1; } catch (_e) { failed += 1; }
    }
  }
  return { deleted: true, account_public_id: done.publicId, removed: done.before, files: { removed, failed } };
}

// DELETE /platform/users/:userId. Only the owner (host) user of a subscription can be deleted this way, and doing so removes the whole
// subscription with everything under it (same transaction, same confirmation phrase: DELETE, a space, the account name). Staff and renters
// are removed with their account or switched off, never one by one here.
async function deleteOwnerUser(admin, userPublicId, body) {
  if (!isUuid(userPublicId)) throw propError(404, 'user not found');
  const [[u]] = await pool.query('SELECT u.`role`, a.`public_id` AS account_public_id FROM `user` u JOIN `owner_account` a ON a.`id` = u.`owner_account_id` WHERE u.`public_id` = ? LIMIT 1', [userPublicId.toLowerCase()]);
  if (!u) throw propError(404, 'user not found');
  if (u.role !== 'owner') throw propError(409, 'only a host (owner) user can be deleted here, which removes the whole subscription; switch staff and renters off instead');
  const r = await deleteAccount(admin, u.account_public_id, body, { action: pa.ACTIONS.USER_CASCADE_DELETED, userPublicId: userPublicId.toLowerCase() });
  return { ...r, user_public_id: userPublicId.toLowerCase() };
}

module.exports = { ACCOUNT_ID_TABLES, deleteAccount, deleteOwnerUser, preview, ACCOUNT_TABLES };
