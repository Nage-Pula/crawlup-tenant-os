'use strict';

// Record deletion: take a mistaken record out of the books without breaking the ledger.
//
// One set of transactional operations, used by two callers:
//   * the host app (owner only, bound to the owner's own account id), through ../purge/purge.routes.js, audited in activity_log;
//   * the platform admin, for ANY subscription, through platform.routes.js, audited in platform_audit (platform.record_deleted).
//
// The ledger model (see tenancy/ledger.js): a payment is allocated to the oldest unpaid charges first, what is left is advance credit, and
// credit is re-applied to unpaid charges by settleCredit. So "restore the exact unpaid balance" is: remove the payment and its allocations,
// then settleCredit. The balance is never stored, it is always derived from charges minus allocations, so nothing else has to be patched.
//
// Every operation runs inside the caller's transaction (conn), takes the tenancy row lock first (the same order as recording or reversing a
// payment, so no two requests can interleave), and returns what was removed plus the storage keys of files to delete AFTER the commit.
// Every statement is bound to the owner account id, so another account's rows can not be reached: an id from another account is a 404.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { UUID } = require('../../middleware/requestId');
const ist = require('../../utils/ist');
const ledger = require('../tenancy/ledger');
const audit = require('../audit/audit.service');
const { ACTIONS } = require('../audit/actions');
const pa = require('../platform/audit');
const authCache = require('../../middleware/authCache');
const { propertyRepo, floorRepo, roomRepo, bedRepo, lockRoomsBelow } = require('../properties/properties.repo');

const n = (v) => Number(v);
const KEY = /^[0-9a-f]{32}\.(jpg|png|webp|pdf)$/;
const rupees = (paise) => `Rs ${(n(paise) / 100).toFixed(2)}`;
const notFound = (what) => propError(404, `${what} not found`);

function pid(value, what) {
  if (typeof value !== 'string' || !UUID.test(value)) throw notFound(what);
  return value.toLowerCase();
}

function addKey(keys, k) { if (typeof k === 'string' && KEY.test(k)) keys.push(k); }

// ---- shared pieces -------------------------------------------------------------------------------------------------------------------

// Frees every payment allocation of the given charges (the money becomes advance credit of its payment).
async function freeAllocations(conn, owner, chargeIds) {
  if (chargeIds.length === 0) return;
  await conn.query(`DELETE FROM \`payment_allocation\` WHERE \`owner_account_id\` = ? AND \`charge_id\` IN (${chargeIds.map(() => '?').join(',')})`, [owner, ...chargeIds]);
}

// ---- payment -------------------------------------------------------------------------------------------------------------------------

async function deletePayment(conn, owner, paymentPublicId) {
  const id = pid(paymentPublicId, 'payment');
  const [[found]] = await conn.query('SELECT `id`, `tenancy_id` FROM `payment` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [id, owner]);
  if (!found) throw notFound('payment');
  const t = await ledger.lockTenancy(conn, owner, 'id', found.tenancy_id);
  if (!t) throw notFound('payment');
  const [[pay]] = await conn.query('SELECT * FROM `payment` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [found.id, owner]);
  if (!pay) throw notFound('payment');
  const amount = n(pay.amount_paise);

  // The same guards as a reversal: the books must not go negative because of this delete.
  if (pay.status === 'recorded') {
    const [allocs] = await conn.query('SELECT COALESCE(SUM(`amount_paise`), 0) AS s FROM `payment_allocation` WHERE `payment_id` = ? AND `owner_account_id` = ?', [pay.id, owner]);
    const allocated = n(allocs[0].s);
    if (pay.kind === 'rent') {
      const credit = (await ledger.creditPool(conn, owner, t.id)).total;
      if (credit - (amount - allocated) < 0) throw propError(409, 'part of this payment was paid out as an advance refund, delete the refund first');
    } else if (pay.kind === 'deposit') {
      const dep = await ledger.depositState(conn, owner, t.id);
      if (dep.held_paise - amount < 0) throw propError(409, `deleting this deposit would leave a negative deposit held (held ${dep.held_paise} paise, payment ${amount} paise)`);
    }
  }

  const keys = [];
  const [subs] = await conn.query('SELECT `screenshot_key` FROM `payment_submission` WHERE `payment_id` = ? AND `owner_account_id` = ?', [pay.id, owner]);
  for (const s of subs) addKey(keys, s.screenshot_key);
  const [[te]] = await conn.query('SELECT te.`name` FROM `tenancy` ty JOIN `tenant` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id WHERE ty.id = ? AND ty.owner_account_id = ? LIMIT 1', [t.id, owner]);

  await conn.query('DELETE FROM `payment_allocation` WHERE `payment_id` = ? AND `owner_account_id` = ?', [pay.id, owner]);
  await conn.query('DELETE FROM `payment_reversal` WHERE `payment_id` = ? AND `owner_account_id` = ?', [pay.id, owner]);
  await conn.query('DELETE FROM `payment_submission` WHERE `payment_id` = ? AND `owner_account_id` = ?', [pay.id, owner]);
  await conn.query('DELETE FROM `payment` WHERE `id` = ? AND `owner_account_id` = ?', [pay.id, owner]);
  await ledger.settleCredit(conn, owner, t.id);

  const due = await tenancyDue(conn, owner, t.id);
  return {
    keys, propertyPublicId: t.property_public_id, tenancyPublicId: t.public_id, tenantName: te ? te.name : null,
    action: ACTIONS.PAYMENT_DELETED, entityType: 'payment', entityPublicId: pay.public_id,
    snapshot: { kind: pay.kind, status: pay.status, amount_paise: amount, receipt_no: n(pay.receipt_no), method: pay.method, paid_on: pay.paid_on, tenancy_id: t.public_id },
    summary: `Deleted ${pay.status === 'reversed' ? 'reversed ' : ''}${pay.kind} payment of ${rupees(amount)} from ${audit.quote(te ? te.name : 'a tenant')} (receipt ${n(pay.receipt_no)}), balance due is now ${rupees(due)}`,
    result: { amount_paise: amount, due_paise: due },
  };
}

// Unpaid on the tenancy: charges minus allocations (never negative per charge).
async function tenancyDue(conn, owner, tenancyId) {
  return (await ledger.outstandingCharges(conn, owner, tenancyId)).reduce((s, c) => s + n(c.outstanding), 0);
}

// ---- payment submission --------------------------------------------------------------------------------------------------------------

async function deleteSubmission(conn, owner, submissionPublicId) {
  const id = pid(submissionPublicId, 'submission');
  const [[sub]] = await conn.query('SELECT s.*, p.`public_id` AS property_public_id FROM `payment_submission` s JOIN `property` p ON p.id = s.property_id AND p.owner_account_id = s.owner_account_id WHERE s.`public_id` = ? AND s.`owner_account_id` = ? LIMIT 1', [id, owner]);
  if (!sub) throw notFound('submission');
  // An approved claim made a payment. Taking the claim out takes that payment out too, and the balance is restored.
  if (sub.payment_id) {
    const [[pay]] = await conn.query('SELECT `public_id` FROM `payment` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [sub.payment_id, owner]);
    if (pay) {
      const r = await deletePayment(conn, owner, pay.public_id);
      return { ...r, action: ACTIONS.PAYMENT_SUBMISSION_DELETED, entityType: 'payment_submission', entityPublicId: sub.public_id, snapshot: { ...r.snapshot, status_was: sub.status, also_payment: pay.public_id }, summary: `Deleted payment claim and its payment: ${r.summary}` };
    }
  }
  const t = await ledger.lockTenancy(conn, owner, 'id', sub.tenancy_id);
  const keys = [];
  addKey(keys, sub.screenshot_key);
  await conn.query('DELETE FROM `payment_submission` WHERE `id` = ? AND `owner_account_id` = ?', [sub.id, owner]);
  return {
    keys, propertyPublicId: sub.property_public_id, action: ACTIONS.PAYMENT_SUBMISSION_DELETED, entityType: 'payment_submission', entityPublicId: sub.public_id,
    snapshot: { status_was: sub.status, amount_paise: n(sub.amount_paise), tenancy_id: t ? t.public_id : null },
    summary: `Deleted a ${sub.status} payment claim of ${rupees(sub.amount_paise)}`,
    result: { amount_paise: n(sub.amount_paise) },
  };
}

// ---- rent charge ---------------------------------------------------------------------------------------------------------------------

// Opening balances (money owed from before the app) can be removed. Rent and extra charges are generated from the tenancy every month, so a
// deleted one inside the generated range would simply come back: change the rent, the extra or the tenancy instead. A utility charge is
// removed by deleting its bill.
async function deleteCharge(conn, owner, chargePublicId) {
  const id = pid(chargePublicId, 'charge');
  const [[found]] = await conn.query('SELECT `id`, `tenancy_id` FROM `rent_charge` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [id, owner]);
  if (!found) throw notFound('charge');
  const t = await ledger.lockTenancy(conn, owner, 'id', found.tenancy_id);
  if (!t) throw notFound('charge');
  const [[c]] = await conn.query('SELECT * FROM `rent_charge` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [found.id, owner]);
  if (!c) throw notFound('charge');
  if (c.kind === 'utility') throw propError(409, 'this charge comes from a utility bill, delete the bill instead');
  if (c.kind === 'rent' || c.kind === 'extra') {
    const last = t.end_date ? ist.minDate(ist.monthStart(ist.todayIST()), ist.monthStart(t.end_date)) : ist.monthStart(ist.todayIST());
    if (c.period_start >= ist.monthStart(t.start_date) && c.period_start <= last) {
      throw propError(409, 'rent and extra charges are made from the tenancy every month, so a deleted one would come back. Change the rent or the extra, or delete the tenancy, instead');
    }
  }
  const [[alloc]] = await conn.query('SELECT COALESCE(SUM(`amount_paise`), 0) AS s FROM `payment_allocation` WHERE `charge_id` = ? AND `owner_account_id` = ?', [c.id, owner]);
  const paid = n(alloc.s);
  await freeAllocations(conn, owner, [c.id]);
  await conn.query('DELETE FROM `rent_charge` WHERE `id` = ? AND `owner_account_id` = ?', [c.id, owner]);
  await ledger.settleCredit(conn, owner, t.id);
  const [[te]] = await conn.query('SELECT te.`name` FROM `tenancy` ty JOIN `tenant` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id WHERE ty.id = ? AND ty.owner_account_id = ? LIMIT 1', [t.id, owner]);
  const due = await tenancyDue(conn, owner, t.id);
  return {
    keys: [], propertyPublicId: t.property_public_id, tenancyPublicId: t.public_id, tenantName: te ? te.name : null,
    action: ACTIONS.RENT_CHARGE_DELETED, entityType: 'rent_charge', entityPublicId: c.public_id,
    snapshot: { kind: c.kind, amount_paise: n(c.amount_paise), period_start: c.period_start, paid_paise_released: paid, tenancy_id: t.public_id },
    summary: `Deleted ${c.kind} charge of ${rupees(c.amount_paise)} (${c.period_start}) of ${audit.quote(te ? te.name : 'a tenant')}${paid > 0 ? `, ${rupees(paid)} of payments went back to advance credit` : ''}, balance due is now ${rupees(due)}`,
    result: { amount_paise: n(c.amount_paise), released_paise: paid, due_paise: due },
  };
}

// ---- utility bill --------------------------------------------------------------------------------------------------------------------

async function deleteBill(conn, owner, billPublicId) {
  const id = pid(billPublicId, 'utility bill');
  const [[bill]] = await conn.query(
    'SELECT b.*, p.`public_id` AS property_public_id FROM `utility_bill` b JOIN `property` p ON p.id = b.property_id AND p.owner_account_id = b.owner_account_id WHERE b.`public_id` = ? AND b.`owner_account_id` = ? LIMIT 1',
    [id, owner]
  );
  if (!bill) throw notFound('utility bill');
  const [links] = await conn.query('SELECT `rent_charge_id`, `tenancy_id` FROM `utility_charge_link` WHERE `utility_bill_id` = ? AND `owner_account_id` = ? ORDER BY `tenancy_id`', [bill.id, owner]);
  const tenancyIds = [...new Set(links.map((l) => l.tenancy_id))];
  for (const tid of tenancyIds) await ledger.lockTenancy(conn, owner, 'id', tid);
  await conn.query('SELECT `id` FROM `utility_bill` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [bill.id, owner]);
  const chargeIds = links.map((l) => l.rent_charge_id);
  let released = 0;
  if (chargeIds.length > 0) {
    const [[s]] = await conn.query(`SELECT COALESCE(SUM(\`amount_paise\`), 0) AS s FROM \`payment_allocation\` WHERE \`owner_account_id\` = ? AND \`charge_id\` IN (${chargeIds.map(() => '?').join(',')})`, [owner, ...chargeIds]);
    released = n(s.s);
  }
  await freeAllocations(conn, owner, chargeIds);
  await conn.query('DELETE FROM `utility_charge_link` WHERE `utility_bill_id` = ? AND `owner_account_id` = ?', [bill.id, owner]);
  if (chargeIds.length > 0) await conn.query(`DELETE FROM \`rent_charge\` WHERE \`owner_account_id\` = ? AND \`id\` IN (${chargeIds.map(() => '?').join(',')})`, [owner, ...chargeIds]);
  await conn.query('DELETE FROM `utility_bill` WHERE `id` = ? AND `owner_account_id` = ?', [bill.id, owner]);
  // A wrong sub meter bill leaves its reading behind, which would block entering that month again, so the reading goes with it.
  if (bill.meter_reading_id) await conn.query('DELETE FROM `meter_reading` WHERE `id` = ? AND `owner_account_id` = ?', [bill.meter_reading_id, owner]);
  for (const tid of tenancyIds) await ledger.settleCredit(conn, owner, tid);
  const keys = [];
  addKey(keys, bill.doc_key);
  return {
    keys, propertyPublicId: bill.property_public_id, action: ACTIONS.UTILITY_BILL_DELETED, entityType: 'utility_bill', entityPublicId: bill.public_id,
    snapshot: { period_ym: bill.period_ym, amount_paise: n(bill.amount_paise), status_was: bill.status, source: bill.source, charges_removed: chargeIds.length, released_paise: released },
    summary: `Deleted ${bill.status} utility bill ${bill.period_ym} of ${rupees(bill.amount_paise)}${chargeIds.length > 0 ? `: ${chargeIds.length} tenant charge${chargeIds.length === 1 ? '' : 's'} removed${released > 0 ? `, ${rupees(released)} of payments went back to advance credit` : ''}` : ''}`,
    result: { charges_removed: chargeIds.length, released_paise: released },
  };
}

// ---- tenancy and tenant --------------------------------------------------------------------------------------------------------------

// The tenancy row is already locked by the caller. Removes everything that hangs off it, in foreign key order. The tenant stays.
async function purgeTenancyRows(conn, owner, t, keys) {
  const tid = t.id;
  const [bills] = await conn.query('SELECT DISTINCT `utility_bill_id` AS b FROM `utility_charge_link` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  const [[pc]] = await conn.query('SELECT COUNT(*) AS c, COALESCE(SUM(`amount_paise`), 0) AS s FROM `payment` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  const [[cc]] = await conn.query('SELECT COUNT(*) AS c FROM `rent_charge` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE a FROM `payment_allocation` a JOIN `payment` p ON p.id = a.payment_id AND p.owner_account_id = a.owner_account_id WHERE p.`tenancy_id` = ? AND p.`owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE r FROM `payment_reversal` r JOIN `payment` p ON p.id = r.payment_id AND p.owner_account_id = r.owner_account_id WHERE p.`tenancy_id` = ? AND p.`owner_account_id` = ?', [tid, owner]);
  const [subs] = await conn.query('SELECT `screenshot_key` FROM `payment_submission` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  for (const s of subs) addKey(keys, s.screenshot_key);
  await conn.query('DELETE FROM `payment_submission` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `payment` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `pay_link` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `unit_monthly_charge_item` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `utility_charge_link` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `rent_charge` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  // A bill that no longer reaches any tenant goes back to waiting for review (it is not lost).
  for (const b of bills) {
    await conn.query(
      "UPDATE `utility_bill` SET `status` = 'to_review', `distributed_at` = NULL WHERE `id` = ? AND `owner_account_id` = ? AND `status` = 'distributed' AND NOT EXISTS (SELECT 1 FROM `utility_charge_link` l WHERE l.`utility_bill_id` = `utility_bill`.`id`)",
      [b.b, owner]
    );
  }
  await conn.query('DELETE FROM `tenancy_deposit_deduction` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `opening_entry` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `tenancy_rent_change` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `tenancy_occupant` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `vacate_notice` WHERE `tenancy_id` = ?', [tid]);
  const [reqs] = await conn.query('SELECT `photo_key` FROM `tenant_request` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  for (const r of reqs) addKey(keys, r.photo_key);
  await conn.query('DELETE m FROM `tenant_request_message` m JOIN `tenant_request` q ON q.id = m.request_id WHERE q.`tenancy_id` = ? AND q.`owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `tenant_request` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [tid, owner]);
  await conn.query('DELETE FROM `rent_reminder_log` WHERE `tenancy_id` = ?', [tid]);
  await conn.query('DELETE FROM `rent_reminder_slot` WHERE `tenancy_id` = ?', [tid]);
  await conn.query('DELETE FROM `tenancy` WHERE `id` = ? AND `owner_account_id` = ?', [tid, owner]);
  // The unit is free again. A whole unit is vacant by having no tenancy; a bed also has a stored status, set back unless someone else holds it.
  if (t.bed_id) {
    await conn.query(
      "UPDATE `bed` SET `status` = 'vacant' WHERE `id` = ? AND `owner_account_id` = ? AND `status` = 'occupied' AND NOT EXISTS (SELECT 1 FROM `tenancy` x WHERE x.`bed_id` = `bed`.`id` AND x.`status` = 'active')",
      [t.bed_id, owner]
    );
  }
  return { payments: n(pc.c), payments_paise: n(pc.s), charges: n(cc.c) };
}

async function deleteTenancy(conn, owner, tenancyPublicId) {
  const id = pid(tenancyPublicId, 'tenancy');
  const t = await ledger.lockTenancy(conn, owner, 'public_id', id);
  if (!t) throw notFound('tenancy');
  const [[te]] = await conn.query('SELECT `name` FROM `tenant` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [t.tenant_id, owner]);
  const keys = [];
  const gone = await purgeTenancyRows(conn, owner, t, keys);
  return {
    keys, propertyPublicId: t.property_public_id, action: ACTIONS.TENANCY_DELETED, entityType: 'tenancy', entityPublicId: t.public_id,
    snapshot: { status_was: t.status, ...gone },
    summary: `Deleted ${t.status} tenancy of ${audit.quote(te ? te.name : 'a tenant')} with ${gone.payments} payment${gone.payments === 1 ? '' : 's'} and ${gone.charges} charge${gone.charges === 1 ? '' : 's'}; the unit is vacant again`,
    result: gone,
  };
}

async function deleteTenant(conn, owner, tenantPublicId) {
  const id = pid(tenantPublicId, 'tenant');
  const [[te]] = await conn.query('SELECT * FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [id, owner]);
  if (!te) throw notFound('tenant');
  const [tenancies] = await conn.query('SELECT `id` FROM `tenancy` WHERE `tenant_id` = ? AND `owner_account_id` = ? ORDER BY `id`', [te.id, owner]);
  const keys = [];
  const total = { tenancies: 0, payments: 0, payments_paise: 0, charges: 0 };
  let propertyPublicId = null;
  for (const row of tenancies) {
    const t = await ledger.lockTenancy(conn, owner, 'id', row.id);
    if (!t) continue;
    propertyPublicId = propertyPublicId || t.property_public_id;
    const g = await purgeTenancyRows(conn, owner, t, keys);
    total.tenancies += 1; total.payments += g.payments; total.payments_paise += g.payments_paise; total.charges += g.charges;
  }
  // Tenant level rows: the bot chat state, the room feed (status, posts they wrote, who saw what), their tickets, then the tenant, then the login.
  await conn.query('DELETE FROM `whatsapp_bot_session` WHERE `tenant_id` = ?', [te.id]);
  await conn.query('DELETE FROM `room_member_status` WHERE `tenant_id` = ?', [te.id]);
  await conn.query('DELETE s FROM `room_post_seen` s JOIN `room_post` p ON p.id = s.post_id WHERE p.`author_tenant_id` = ? AND p.`owner_account_id` = ?', [te.id, owner]);
  await conn.query('DELETE FROM `room_post_seen` WHERE `tenant_id` = ?', [te.id]);
  await conn.query('DELETE FROM `room_post` WHERE `author_tenant_id` = ? AND `owner_account_id` = ?', [te.id, owner]);
  const [reqs] = await conn.query('SELECT `photo_key` FROM `tenant_request` WHERE `tenant_id` = ? AND `owner_account_id` = ?', [te.id, owner]);
  for (const r of reqs) addKey(keys, r.photo_key);
  await conn.query('DELETE m FROM `tenant_request_message` m JOIN `tenant_request` q ON q.id = m.request_id WHERE q.`tenant_id` = ? AND q.`owner_account_id` = ?', [te.id, owner]);
  await conn.query('DELETE FROM `tenant_request` WHERE `tenant_id` = ? AND `owner_account_id` = ?', [te.id, owner]);
  addKey(keys, te.id_doc_key);
  await conn.query('DELETE FROM `tenant` WHERE `id` = ? AND `owner_account_id` = ?', [te.id, owner]);
  let login = false;
  if (te.user_id) {
    const [[shared]] = await conn.query('SELECT COUNT(*) AS c FROM `tenant` WHERE `user_id` = ?', [te.user_id]);
    if (n(shared.c) === 0) {
      const [r] = await conn.query("DELETE FROM `user` WHERE `id` = ? AND `owner_account_id` = ? AND `role` = 'tenant'", [te.user_id, owner]);
      login = r.affectedRows > 0;
    }
  }
  authCache.clear();
  return {
    keys, propertyPublicId, action: ACTIONS.TENANT_DELETED, entityType: 'tenant', entityPublicId: te.public_id,
    snapshot: { ...total, login_removed: login },
    summary: `Deleted tenant ${audit.quote(te.name)} with ${total.tenancies} tenanc${total.tenancies === 1 ? 'y' : 'ies'}, ${total.payments} payment${total.payments === 1 ? '' : 's'} and ${total.charges} charge${total.charges === 1 ? '' : 's'}; their unit is vacant again`,
    result: { ...total, login_removed: login },
  };
}

// ---- ticket --------------------------------------------------------------------------------------------------------------------------

async function deleteTicket(conn, owner, ticketPublicId) {
  const id = pid(ticketPublicId, 'request');
  const [[q]] = await conn.query(
    'SELECT q.*, p.`public_id` AS property_public_id FROM `tenant_request` q LEFT JOIN `property` p ON p.id = q.property_id AND p.owner_account_id = q.owner_account_id WHERE q.`public_id` = ? AND q.`owner_account_id` = ? LIMIT 1 FOR UPDATE',
    [id, owner]
  );
  if (!q) throw notFound('request');
  const keys = [];
  addKey(keys, q.photo_key);
  const [[mc]] = await conn.query('SELECT COUNT(*) AS c FROM `tenant_request_message` WHERE `request_id` = ? AND `owner_account_id` = ?', [q.id, owner]);
  await conn.query('DELETE FROM `tenant_request_message` WHERE `request_id` = ? AND `owner_account_id` = ?', [q.id, owner]);
  await conn.query('DELETE FROM `tenant_request` WHERE `id` = ? AND `owner_account_id` = ?', [q.id, owner]);
  return {
    keys, propertyPublicId: q.property_public_id || null, action: ACTIONS.TICKET_DELETED, entityType: 'tenant_request', entityPublicId: q.public_id,
    snapshot: { status_was: q.status, messages: n(mc.c) },
    summary: `Deleted a ${q.status} ticket with ${n(mc.c)} message${n(mc.c) === 1 ? '' : 's'}`,
    result: { messages: n(mc.c) },
  };
}

// ---- property, floor, room, bed with everything inside (cascade) ---------------------------------------------------------------------

const SCOPE = {
  property: { repo: propertyRepo, label: 'property', below: 'property', tenancySql: 'SELECT `id` FROM `tenancy` WHERE `owner_account_id` = ? AND `property_id` = ? ORDER BY `id`' },
  floor: { repo: floorRepo, label: 'floor', below: 'floor', tenancySql: 'SELECT t.`id` FROM `tenancy` t JOIN `room` r ON r.id = t.room_id WHERE t.`owner_account_id` = ? AND r.`floor_id` = ? ORDER BY t.`id`' },
  room: { repo: roomRepo, label: 'room', below: 'room', tenancySql: 'SELECT `id` FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = ? ORDER BY `id`' },
  bed: { repo: bedRepo, label: 'bed', below: null, tenancySql: 'SELECT `id` FROM `tenancy` WHERE `owner_account_id` = ? AND `bed_id` = ? ORDER BY `id`' },
};
const STRUCTURE_ACTION = { property: ACTIONS.PROPERTY_DELETE, floor: ACTIONS.FLOOR_DELETE, room: ACTIONS.ROOM_DELETE, bed: ACTIONS.BED_DELETE };

async function scopedRow(conn, owner, kind, publicId) {
  const row = await SCOPE[kind].repo.findByPublicId(owner, publicId, conn);
  return row || null;
}

async function tenanciesIn(conn, owner, kind, row) {
  const [rows] = await conn.query(SCOPE[kind].tenancySql, [owner, row.id]);
  return rows.map((r) => r.id);
}

async function deleteStructure(conn, owner, kind, publicId, opts = {}) {
  const id = pid(publicId, kind);
  const row = await scopedRow(conn, owner, kind, id);
  if (!row) throw notFound(kind);
  const name = row.name || row.label || kind;
  if (SCOPE[kind].below) await lockRoomsBelow(owner, SCOPE[kind].below, row.id, conn);
  const tenancyIds = await tenanciesIn(conn, owner, kind, row);
  if (tenancyIds.length > 0 && !opts.cascade) {
    throw Object.assign(propError(409, `this ${kind} has ${tenancyIds.length} tenanc${tenancyIds.length === 1 ? 'y' : 'ies'} (open or past). Delete with cascade to remove them with their payments and charges`), { extra: { tenancies: tenancyIds.length, cascade_required: true } });
  }
  const keys = [];
  const total = { tenancies: 0, payments: 0, payments_paise: 0, charges: 0 };
  let propertyPublicId = kind === 'property' ? row.public_id : null;
  for (const tid of tenancyIds) {
    const t = await ledger.lockTenancy(conn, owner, 'id', tid);
    if (!t) continue;
    propertyPublicId = propertyPublicId || t.property_public_id;
    const g = await purgeTenancyRows(conn, owner, t, keys);
    total.tenancies += 1; total.payments += g.payments; total.payments_paise += g.payments_paise; total.charges += g.charges;
  }
  // Bill documents of a deleted property are removed after the commit with the other files.
  if (kind === 'property') {
    const [bk] = await conn.query('SELECT `doc_key` AS k FROM `utility_bill` WHERE `owner_account_id` = ? AND `property_id` = ?', [owner, row.id]);
    for (const b of bk) addKey(keys, b.k);
  }
  await SCOPE[kind].repo.deleteByPublicId(owner, id, conn);
  return {
    keys, propertyPublicId, action: STRUCTURE_ACTION[kind], entityType: kind, entityPublicId: id,
    snapshot: { ...total },
    summary: `Deleted ${kind} ${audit.quote(name)} with everything inside it${total.tenancies > 0 ? `, including ${total.tenancies} tenanc${total.tenancies === 1 ? 'y' : 'ies'}, ${total.payments} payment${total.payments === 1 ? '' : 's'} and ${total.charges} charge${total.charges === 1 ? '' : 's'}` : ''}`,
    result: { ...total },
  };
}

// ---- previews (what the confirmation window shows) -----------------------------------------------------------------------------------

async function count(db, sql, params) { return n((await db.query(sql, params))[0][0].c); }

async function previewTenant(owner, tenantPublicId) {
  const id = pid(tenantPublicId, 'tenant');
  const [[te]] = await pool.query('SELECT `id`, `name` FROM `tenant` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [id, owner]);
  if (!te) throw notFound('tenant');
  const [tn] = await pool.query("SELECT `id`, `status` FROM `tenancy` WHERE `tenant_id` = ? AND `owner_account_id` = ?", [te.id, owner]);
  const ids = tn.map((t) => t.id);
  return { entity: 'tenant', name: te.name, counts: await tenancyCounts(owner, ids, tn, te.id) };
}

async function previewTenancy(owner, tenancyPublicId) {
  const id = pid(tenancyPublicId, 'tenancy');
  const [[ty]] = await pool.query('SELECT t.`id`, t.`status`, te.`name` FROM `tenancy` t JOIN `tenant` te ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id WHERE t.`public_id` = ? AND t.`owner_account_id` = ? LIMIT 1', [id, owner]);
  if (!ty) throw notFound('tenancy');
  return { entity: 'tenancy', name: ty.name, counts: await tenancyCounts(owner, [ty.id], [ty], null) };
}

async function tenancyCounts(owner, ids, tenancies, tenantId) {
  const base = { tenancies: ids.length, active_tenancies: tenancies.filter((t) => t.status === 'active').length, payments: 0, payments_paise: 0, charges: 0, tickets: 0 };
  if (ids.length === 0) return tenantId ? { ...base, tickets: await count(pool, 'SELECT COUNT(*) AS c FROM `tenant_request` WHERE `tenant_id` = ? AND `owner_account_id` = ?', [tenantId, owner]) } : base;
  const ph = ids.map(() => '?').join(',');
  const [[p]] = await pool.query(`SELECT COUNT(*) AS c, COALESCE(SUM(\`amount_paise\`), 0) AS s FROM \`payment\` WHERE \`owner_account_id\` = ? AND \`tenancy_id\` IN (${ph})`, [owner, ...ids]);
  base.payments = n(p.c); base.payments_paise = n(p.s);
  base.charges = await count(pool, `SELECT COUNT(*) AS c FROM \`rent_charge\` WHERE \`owner_account_id\` = ? AND \`tenancy_id\` IN (${ph})`, [owner, ...ids]);
  base.tickets = await count(pool, `SELECT COUNT(*) AS c FROM \`tenant_request\` WHERE \`owner_account_id\` = ? AND \`tenancy_id\` IN (${ph})`, [owner, ...ids]);
  return base;
}

async function previewStructure(owner, kind, publicId) {
  const id = pid(publicId, kind);
  const row = await scopedRow(pool, owner, kind, id);
  if (!row) throw notFound(kind);
  const ids = await tenanciesIn(pool, owner, kind, row);
  const [tn] = ids.length ? await pool.query(`SELECT \`id\`, \`status\` FROM \`tenancy\` WHERE \`owner_account_id\` = ? AND \`id\` IN (${ids.map(() => '?').join(',')})`, [owner, ...ids]) : [[]];
  return { entity: kind, name: row.name || row.label, counts: await tenancyCounts(owner, ids, tn, null) };
}

// ---- executors -----------------------------------------------------------------------------------------------------------------------

const OPS = {
  payment: (c, o, id) => deletePayment(c, o, id),
  submission: (c, o, id) => deleteSubmission(c, o, id),
  charge: (c, o, id) => deleteCharge(c, o, id),
  bill: (c, o, id) => deleteBill(c, o, id),
  tenant: (c, o, id) => deleteTenant(c, o, id),
  tenancy: (c, o, id) => deleteTenancy(c, o, id),
  ticket: (c, o, id) => deleteTicket(c, o, id),
  property: (c, o, id, opts) => deleteStructure(c, o, 'property', id, opts),
  floor: (c, o, id, opts) => deleteStructure(c, o, 'floor', id, opts),
  room: (c, o, id, opts) => deleteStructure(c, o, 'room', id, opts),
  bed: (c, o, id, opts) => deleteStructure(c, o, 'bed', id, opts),
};

function reasonOf(body, { required }) {
  if (body === undefined || body === null) body = {};
  if (typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!['reason', 'cascade'].includes(k)) throw propError(400, `field not allowed: ${String(k).slice(0, 40)}`);
  if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') throw propError(400, 'reason must be text');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length > 200) throw propError(400, 'reason must be at most 200 characters');
  if (required && reason.length < 5) throw propError(400, 'a reason of 5 to 200 characters is required');
  if (body.cascade !== undefined && typeof body.cascade !== 'boolean') throw propError(400, 'cascade must be true or false');
  return { reason: reason || null, cascade: body.cascade === true };
}

async function removeFiles(keys) {
  if (!keys || keys.length === 0) return { removed: 0, failed: 0 };
  const storage = require('../../storage').getStorage();
  let removed = 0; let failed = 0;
  for (const k of keys) { try { await storage.delete(k); removed += 1; } catch (_e) { failed += 1; } }
  return { removed, failed };
}

// Host: the owner's own account only. ctx is the audit context of the request.
async function hostDelete(owner, op, publicId, body, ctx, { cascade = false } = {}) {
  if (!OPS[op]) throw new Error('unknown delete operation');
  const input = reasonOf(body, { required: false });
  const r = await withTransaction(async (conn) => {
    const out = await OPS[op](conn, owner, publicId, { cascade: cascade || input.cascade });
    const summary = `${out.summary}${input.reason ? `. Reason: ${input.reason}` : ''}`.slice(0, 250);
    await audit.recordStrict(ctx, {
      action: out.action, entityType: out.entityType, entityPublicId: out.entityPublicId, propertyPublicId: out.propertyPublicId || null,
      summary, changes: { deleted: { from: out.snapshot, to: null } },
    }, conn);
    return out;
  });
  await removeFiles(r.keys);
  return { deleted: true, entity_type: r.entityType, entity_id: r.entityPublicId, ...r.result };
}

// Platform: any subscription, by its public id. A reason is required and the audit row (platform_audit) keeps public ids and numbers only.
async function platformDelete(admin, accountPublicId, op, publicId, body) {
  if (!OPS[op]) throw new Error('unknown delete operation');
  const input = reasonOf(body, { required: true });
  const apid = pid(accountPublicId, 'account');
  const r = await withTransaction(async (conn) => {
    const [[a]] = await conn.query('SELECT `id`, `public_id` FROM `owner_account` WHERE `public_id` = ? LIMIT 1', [apid]);
    if (!a) throw notFound('account');
    const out = await OPS[op](conn, a.id, publicId, { cascade: true });
    await pa.record(conn, {
      adminId: admin.id, action: pa.ACTIONS.RECORD_DELETED, targetAccountId: a.id, reason: input.reason,
      meta: { account_public_id: a.public_id, entity_type: out.entityType, entity_id: out.entityPublicId, snapshot: out.snapshot },
    });
    return out;
  });
  await removeFiles(r.keys);
  return { deleted: true, entity_type: r.entityType, entity_id: r.entityPublicId, ...r.result };
}

// ---- platform record inspector -------------------------------------------------------------------------------------------------------

const TABS = ['properties', 'units', 'tenants', 'payments', 'bills', 'tickets'];

function like(q) { return `%${String(q).replace(/[\\%_]/g, (m) => `\\${m}`)}%`; }

async function listRecords(admin, accountPublicId, query) {
  const apid = pid(accountPublicId, 'account');
  const tab = typeof query.tab === 'string' ? query.tab : 'tenants';
  if (!TABS.includes(tab)) throw propError(400, `tab must be one of: ${TABS.join(', ')}`);
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 60) : '';
  let limit = Number(query.limit === undefined ? 25 : query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw propError(400, 'limit must be 1 to 100');
  let before = null;
  if (query.before !== undefined && query.before !== '') {
    before = Number(query.before);
    if (!Number.isInteger(before) || before < 1) throw propError(400, 'before is not a valid cursor');
  }
  const [[a]] = await pool.query('SELECT `id`, `public_id`, `name` FROM `owner_account` WHERE `public_id` = ? LIMIT 1', [apid]);
  if (!a) throw notFound('account');
  const owner = a.id;
  const w = (alias, searchCols) => {
    const where = [`${alias}.\`owner_account_id\` = ?`]; const params = [owner];
    if (before) { where.push(`${alias}.\`id\` < ?`); params.push(before); }
    if (q) { where.push(`(${searchCols.map((c) => `${c} LIKE ?`).join(' OR ')})`); searchCols.forEach(() => params.push(like(q))); }
    return { where: where.join(' AND '), params };
  };
  let rows;
  if (tab === 'properties') {
    const x = w('p', ['p.`name`', 'p.`city`']);
    [rows] = await pool.query(`SELECT p.id, p.public_id, p.name AS title, CONCAT_WS(', ', p.area, p.city) AS subtitle, p.status AS badge, p.created_at FROM \`property\` p WHERE ${x.where} ORDER BY p.id DESC LIMIT ?`, [...x.params, limit + 1]);
  } else if (tab === 'units') {
    const x = w('r', ['r.`name`', 'pr.`name`']);
    [rows] = await pool.query(`SELECT r.id, r.public_id, r.name AS title, pr.name AS subtitle, r.status AS badge, r.created_at FROM \`room\` r JOIN \`floor\` f ON f.id = r.floor_id JOIN \`building\` b ON b.id = f.building_id JOIN \`property\` pr ON pr.id = b.property_id WHERE ${x.where} ORDER BY r.id DESC LIMIT ?`, [...x.params, limit + 1]);
  } else if (tab === 'tenants') {
    const x = w('t', ['t.`name`', 't.`phone`']);
    [rows] = await pool.query(`SELECT t.id, t.public_id, t.name AS title, t.phone AS subtitle, t.status AS badge, t.created_at FROM \`tenant\` t WHERE ${x.where} ORDER BY t.id DESC LIMIT ?`, [...x.params, limit + 1]);
  } else if (tab === 'payments') {
    const x = w('pay', ['te.`name`', 'pay.`reference`']);
    [rows] = await pool.query(`SELECT pay.id, pay.public_id, CONCAT(pay.kind, ' Rs ', FORMAT(pay.amount_paise / 100, 2)) AS title, CONCAT(te.name, ' - receipt ', pay.receipt_no, ' - ', pay.paid_on) AS subtitle, pay.status AS badge, pay.created_at FROM \`payment\` pay JOIN \`tenancy\` ty ON ty.id = pay.tenancy_id JOIN \`tenant\` te ON te.id = ty.tenant_id WHERE ${x.where} ORDER BY pay.id DESC LIMIT ?`, [...x.params, limit + 1]);
  } else if (tab === 'bills') {
    const x = w('b', ['b.`period_ym`', 'pr.`name`']);
    [rows] = await pool.query(`SELECT b.id, b.public_id, CONCAT(ua.utility_type, ' ', b.period_ym, ' Rs ', FORMAT(b.amount_paise / 100, 2)) AS title, pr.name AS subtitle, b.status AS badge, b.created_at FROM \`utility_bill\` b JOIN \`utility_account\` ua ON ua.id = b.utility_account_id JOIN \`property\` pr ON pr.id = b.property_id WHERE ${x.where} ORDER BY b.id DESC LIMIT ?`, [...x.params, limit + 1]);
  } else {
    const x = w('q', ['q.`summary`', 'q.`body`', 'te.`name`']);
    [rows] = await pool.query(`SELECT q.id, q.public_id, COALESCE(q.summary, LEFT(q.body, 80)) AS title, te.name AS subtitle, q.status AS badge, q.created_at FROM \`tenant_request\` q JOIN \`tenant\` te ON te.id = q.tenant_id WHERE ${x.where} ORDER BY q.id DESC LIMIT ?`, [...x.params, limit + 1]);
  }
  const page = rows.slice(0, limit);
  await pa.recordSoft(null, { adminId: admin.id, action: pa.ACTIONS.RECORDS_VIEWED, targetAccountId: owner, meta: { tab } });
  return {
    account: { public_id: a.public_id, name: a.name }, tab,
    records: page.map((r) => ({ id: r.public_id, title: r.title, subtitle: r.subtitle || '', badge: r.badge || null, created_at: r.created_at })),
    next_cursor: rows.length > limit ? String(page[page.length - 1].id) : null,
  };
}

module.exports = { hostDelete, platformDelete, listRecords, previewTenant, previewTenancy, previewStructure, TABS };
