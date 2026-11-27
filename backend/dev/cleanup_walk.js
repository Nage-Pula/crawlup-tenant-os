'use strict';

// Development only. Removes the data the layout guard's real create flows (npm run check:320 -- --flows) leave behind:
// every tenant of the stress owner whose name starts with "T2 Walk", with their tenancies, charges, payments, receipts and audit
// lines, and puts the beds they used back to vacant. The application can not delete this history, so the guard calls this script.
// It lives in backend/dev, outside src, because it deletes audit lines (the application code never does). Not part of a release.
// Refuses to run in production, and only ever touches the stress account.

require('dotenv').config();
require('dns').setDefaultResultOrder('ipv4first');
const mysql = require('mysql2/promise');
const { getStorage } = require('../src/storage');

const STRESS_ACCOUNT = '00000000-0000-0000-0000-000000009901';
const WALK_VPA = 'p1.walk@okaxis';

if ((process.env.NODE_ENV || 'production') === 'production') {
  console.error('cleanup_walk refused: NODE_ENV is production.');
  process.exit(1);
}

// Brick U6 walk: units named "U6 Walk ..." (and their beds) and staff users named "U6 Walk ...", with the audit lines they left.
// Runs after the tenants of the walk are gone, because a unit with tenancy history can not be deleted while its tenancies exist.
async function u6Clean(c, accountId) {
  const marks = (list) => list.map(() => '?').join(',');
  const [rooms] = await c.query("SELECT `id`, `public_id` FROM `room` WHERE `owner_account_id` = ? AND `name` LIKE 'U6 Walk%'", [accountId]);
  let lines = 0;
  if (rooms.length > 0) {
    const ids = rooms.map((r) => r.id);
    const [beds] = await c.query(`SELECT \`public_id\` FROM \`bed\` WHERE \`room_id\` IN (${marks(ids)})`, ids);
    const entityIds = [...rooms.map((r) => r.public_id), ...beds.map((b) => b.public_id)];
    const [r1] = await c.query(`DELETE FROM \`activity_log\` WHERE \`owner_account_id\` = ? AND \`entity_public_id\` IN (${marks(entityIds)})`, [accountId, ...entityIds]);
    lines += r1.affectedRows;
    await c.query(`DELETE FROM \`room\` WHERE \`id\` IN (${marks(ids)})`, ids);
  }
  const [staff] = await c.query("SELECT `id`, `public_id` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'staff' AND `name` LIKE 'U6 Walk%'", [accountId]);
  if (staff.length > 0) {
    const ids = staff.map((u) => u.id);
    const pubs = staff.map((u) => u.public_id);
    const [r2] = await c.query(`DELETE FROM \`activity_log\` WHERE \`owner_account_id\` = ? AND (\`entity_public_id\` IN (${marks(pubs)}) OR \`actor_user_id\` IN (${marks(ids)}))`, [accountId, ...pubs, ...ids]);
    lines += r2.affectedRows;
    await c.query(`DELETE FROM \`user\` WHERE \`id\` IN (${marks(ids)})`, ids);
  }
  const [r3] = await c.query("DELETE FROM `activity_log` WHERE `owner_account_id` = ? AND `summary` LIKE '%U6 Walk%'", [accountId]);
  lines += r3.affectedRows;
  // Brick D1 walk: properties named "D1 Walk ..." with their rooms, beds, rate card and audit lines (their tenants are gone by now).
  const [props] = await c.query("SELECT `id`, `public_id` FROM `property` WHERE `owner_account_id` = ? AND (`name` LIKE 'D1 Walk%' OR `name` LIKE 'E1 Walk%' OR `name` LIKE 'IM1 Walk%')", [accountId]);
  let removedProps = 0;
  if (props.length > 0) {
    const pubs = props.map((p) => p.public_id);
    const [r4] = await c.query(`DELETE FROM \`activity_log\` WHERE \`owner_account_id\` = ? AND (\`property_public_id\` IN (${marks(pubs)}) OR \`entity_public_id\` IN (${marks(pubs)}))`, [accountId, ...pubs, ...pubs]);
    lines += r4.affectedRows;
    await c.query(`DELETE FROM \`property\` WHERE \`id\` IN (${marks(props.map((p) => p.id))})`, props.map((p) => p.id));
    removedProps = props.length;
  }
  const [r5] = await c.query("DELETE FROM `activity_log` WHERE `owner_account_id` = ? AND (`summary` LIKE '%D1 Walk%' OR `summary` LIKE '%E1 Walk%' OR `summary` LIKE '%IM1 Walk%')", [accountId]);
  // Brick U4 walk: the properties it creates and deletes through the API leave their create and delete lines behind.
  const [r6] = await c.query("DELETE FROM `activity_log` WHERE `owner_account_id` = ? AND `summary` LIKE '%U4 Walk%'", [accountId]);
  lines += r6.affectedRows;
  lines += r5.affectedRows;
  if (rooms.length + staff.length + removedProps + lines > 0) console.log(`u6 and d1 walk data removed: ${rooms.length} units, ${staff.length} staff, ${removedProps} properties, ${lines} audit lines`);
}

// Brick E1 walk: the utilities of properties named "E1 Walk ...": the charges of their bills (and any allocation on them), the links, the bills,
// the readings (with their photos), the accounts and the audit lines. Runs before the tenants of the walk are removed.
async function e1Clean(c, accountId) {
  const marks = (list) => list.map(() => '?').join(',');
  const [props] = await c.query("SELECT `id`, `public_id` FROM `property` WHERE `owner_account_id` = ? AND `name` LIKE 'E1 Walk%'", [accountId]);
  let lines = 0;
  if (props.length > 0) {
    const pids = props.map((p) => p.id);
    const pubs = props.map((p) => p.public_id);
    const [bills] = await c.query(`SELECT \`id\`, \`public_id\`, \`doc_key\` FROM \`utility_bill\` WHERE \`property_id\` IN (${marks(pids)})`, pids);
    const [readings] = await c.query(`SELECT m.\`id\`, m.\`public_id\`, m.\`photo_key\` FROM \`meter_reading\` m JOIN \`utility_account\` u ON u.id = m.utility_account_id WHERE u.\`property_id\` IN (${marks(pids)})`, pids);
    const [accts] = await c.query(`SELECT \`id\`, \`public_id\` FROM \`utility_account\` WHERE \`property_id\` IN (${marks(pids)})`, pids);
    if (bills.length > 0) {
      const bIds = bills.map((b) => b.id);
      await c.query(`DELETE FROM \`utility_charge_link\` WHERE \`utility_bill_id\` IN (${marks(bIds)})`, bIds);
      await c.query(`DELETE a FROM \`payment_allocation\` a JOIN \`rent_charge\` r ON r.id = a.charge_id WHERE r.\`utility_bill_id\` IN (${marks(bIds)})`, bIds);
      await c.query(`DELETE FROM \`rent_charge\` WHERE \`utility_bill_id\` IN (${marks(bIds)})`, bIds);
      await c.query(`DELETE FROM \`utility_bill\` WHERE \`id\` IN (${marks(bIds)})`, bIds);
    }
    if (readings.length > 0) await c.query(`DELETE FROM \`meter_reading\` WHERE \`id\` IN (${marks(readings.map((r) => r.id))})`, readings.map((r) => r.id));
    if (accts.length > 0) await c.query(`DELETE FROM \`utility_account\` WHERE \`id\` IN (${marks(accts.map((a) => a.id))})`, accts.map((a) => a.id));
    for (const key of [...bills.map((b) => b.doc_key), ...readings.map((r) => r.photo_key)].filter(Boolean)) { try { await getStorage().delete(key); } catch { /* already gone */ } }
    const entities = [...bills.map((b) => b.public_id), ...readings.map((r) => r.public_id), ...accts.map((a) => a.public_id)];
    if (entities.length > 0) { const [r] = await c.query(`DELETE FROM \`activity_log\` WHERE \`owner_account_id\` = ? AND \`entity_public_id\` IN (${marks(entities)})`, [accountId, ...entities]); lines += r.affectedRows; }
    const [r2] = await c.query(`DELETE FROM \`activity_log\` WHERE \`owner_account_id\` = ? AND \`property_public_id\` IN (${marks(pubs)}) AND (\`action\` LIKE 'utility%' OR \`action\` LIKE 'meter_reading%')`, [accountId, ...pubs]);
    lines += r2.affectedRows;
    console.log(`e1 walk data removed: ${accts.length} utility accounts, ${bills.length} bills, ${readings.length} readings, ${lines} audit lines`);
  }
}

(async () => {
  const c = await mysql.createConnection({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER, password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME });
  try {
    const [[acct]] = await c.query('SELECT `id` FROM `owner_account` WHERE `public_id` = ?', [STRESS_ACCOUNT]);
    if (!acct) { console.log('no stress account, nothing to clean'); return; }
    // Brick P1 walk: "upi-on" gives the stress hostel a UPI id for the walk (so the pay page can draw its QR). Every normal run puts it back.
    // It is set here, straight in the database, so the walk leaves no audit lines behind.
    if (process.argv[2] === 'upi-on') {
      const [r] = await c.query("UPDATE `property_config` pc JOIN `property` p ON p.id = pc.property_id AND p.owner_account_id = pc.owner_account_id SET pc.`upi_vpa` = ?, pc.`upi_payee_name` = 'P1 Walk Payee' WHERE pc.`owner_account_id` = ? AND p.`name` LIKE 'Sri Venkateswara Sai Residency Boys%'", [WALK_VPA, acct.id]);
      console.log(`walk upi id set on ${r.affectedRows} property`);
      return;
    }
    await c.query("UPDATE `property_config` SET `upi_vpa` = NULL, `upi_payee_name` = NULL WHERE `owner_account_id` = ? AND `upi_vpa` = ?", [acct.id, WALK_VPA]);
    await e1Clean(c, acct.id);
    const [tenants] = await c.query("SELECT `id` FROM `tenant` WHERE `owner_account_id` = ? AND `name` LIKE 'T2 Walk%'", [acct.id]);
    if (tenants.length === 0) { await u6Clean(c, acct.id); console.log('walk data: none'); return; }
    const tenantIds = tenants.map((t) => t.id);
    const marks = (list) => list.map(() => '?').join(',');
    const [tenancies] = await c.query(`SELECT \`id\`, \`bed_id\` FROM \`tenancy\` WHERE \`owner_account_id\` = ? AND \`tenant_id\` IN (${marks(tenantIds)})`, [acct.id, ...tenantIds]);
    const tIds = tenancies.map((t) => t.id);
    await c.beginTransaction();
    if (tIds.length > 0) {
      const m = marks(tIds);
      // Payment claims first (they point at payments and pay links), and the screenshot files they kept.
      // Their audit lines carry no tenant name (a claim has no actor and the link text has no name), so they are found by entity id.
      const [ids] = await c.query(`SELECT \`public_id\` FROM \`payment_submission\` WHERE \`tenancy_id\` IN (${m}) UNION SELECT \`public_id\` FROM \`pay_link\` WHERE \`tenancy_id\` IN (${m})`, [...tIds, ...tIds]);
      if (ids.length > 0) await c.query(`DELETE FROM \`activity_log\` WHERE \`owner_account_id\` = ? AND \`entity_public_id\` IN (${marks(ids)})`, [acct.id, ...ids.map((x) => x.public_id)]);
      const [shots] = await c.query(`SELECT \`screenshot_key\` FROM \`payment_submission\` WHERE \`tenancy_id\` IN (${m}) AND \`screenshot_key\` IS NOT NULL`, tIds);
      for (const row of shots) { try { await getStorage().delete(row.screenshot_key); } catch { /* already gone */ } }
      await c.query(`DELETE FROM \`payment_submission\` WHERE \`tenancy_id\` IN (${m})`, tIds);
      await c.query(`DELETE FROM \`pay_link\` WHERE \`tenancy_id\` IN (${m})`, tIds);
      await c.query(`DELETE a FROM \`payment_allocation\` a JOIN \`payment\` p ON p.id = a.payment_id WHERE p.\`tenancy_id\` IN (${m})`, tIds);
      await c.query(`DELETE r FROM \`payment_reversal\` r JOIN \`payment\` p ON p.id = r.payment_id WHERE p.\`tenancy_id\` IN (${m})`, tIds);
      for (const table of ['payment', 'tenancy_deposit_deduction', 'rent_charge', 'tenancy_rent_change', 'tenancy_extra', 'tenancy_occupant', 'opening_entry']) {
        await c.query(`DELETE FROM \`${table}\` WHERE \`tenancy_id\` IN (${m})`, tIds);
      }
      await c.query(`DELETE FROM \`tenancy\` WHERE \`id\` IN (${m})`, tIds);
      for (const t of tenancies.filter((x) => x.bed_id)) {
        await c.query("UPDATE `bed` SET `status` = 'vacant' WHERE `id` = ? AND NOT EXISTS (SELECT 1 FROM `tenancy` WHERE `bed_id` = ? AND `status` = 'active')", [t.bed_id, t.bed_id]);
      }
    }
    await c.query(`DELETE FROM \`tenant\` WHERE \`id\` IN (${marks(tenantIds)})`, tenantIds);
    const [log] = await c.query("DELETE FROM `activity_log` WHERE `owner_account_id` = ? AND `summary` LIKE '%T2 Walk%'", [acct.id]);
    // receipt numbers carry on from the highest one left, as if the walk never happened
    await c.query('UPDATE `receipt_counter` SET `last_no` = COALESCE((SELECT MAX(`receipt_no`) FROM `payment` WHERE `owner_account_id` = ?), 0) WHERE `owner_account_id` = ?', [acct.id, acct.id]);
    await c.commit();
    console.log(`walk data removed: ${tenants.length} tenants, ${tenancies.length} tenancies, ${log.affectedRows} audit lines`);
    await u6Clean(c, acct.id);
  } catch (err) {
    try { await c.rollback(); } catch { /* none open */ }
    throw err;
  } finally {
    await c.end();
  }
})().catch((err) => { console.error('cleanup_walk failed:', err.code || err.message); process.exit(1); });
