'use strict';

// The only place of the import that deletes rows (Brick IM1, undo). Called by reverseImport after it has checked that nothing blocks:
// no real payment, no tenancy outside the batch, nothing made on top of what the batch created. History a user made is never removed here,
// only what the import itself created. Runs inside the caller's transaction, top down in reverse: charges, tenancies, tenants, structure.

async function removeBatchData(conn, owner, { tenancyIds, tenantIds, bedIds, roomIds, floorIds, usedBedPublicIds }) {
  if (tenancyIds.length) {
    for (const table of ['pay_link', 'rent_charge', 'tenancy_extra', 'tenancy_occupant', 'tenancy_rent_change', 'opening_entry']) {
      await conn.query(`DELETE FROM \`${table}\` WHERE \`owner_account_id\` = ? AND \`tenancy_id\` IN (?)`, [owner, tenancyIds]);
    }
    await conn.query('DELETE FROM `tenancy` WHERE `owner_account_id` = ? AND `id` IN (?)', [owner, tenancyIds]);
  }
  // A bed the import used but did not create goes back to vacant, unless someone else holds it.
  if (usedBedPublicIds.length) {
    await conn.query(
      "UPDATE `bed` SET `status` = 'vacant' WHERE `owner_account_id` = ? AND `public_id` IN (?) AND `id` NOT IN (SELECT `bed_id` FROM (SELECT `bed_id` FROM `tenancy` WHERE `owner_account_id` = ? AND `status` = 'active' AND `bed_id` IS NOT NULL) held)",
      [owner, usedBedPublicIds, owner]
    );
  }
  if (tenantIds.length) await conn.query('DELETE FROM `tenant` WHERE `owner_account_id` = ? AND `id` IN (?)', [owner, tenantIds]);
  if (bedIds.length) await conn.query('DELETE FROM `bed` WHERE `owner_account_id` = ? AND `id` IN (?)', [owner, bedIds]);
  if (roomIds.length) await conn.query('DELETE FROM `room` WHERE `owner_account_id` = ? AND `id` IN (?)', [owner, roomIds]);
  if (floorIds.length) await conn.query('DELETE FROM `floor` WHERE `owner_account_id` = ? AND `id` IN (?)', [owner, floorIds]);
}

module.exports = { removeBatchData };
