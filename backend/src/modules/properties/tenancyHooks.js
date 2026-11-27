'use strict';

// True when any tenancy, open or ended, sits on the room or on one of its beds. History is never deleted, so once a room has
// had a tenant its rent basis can no longer change and it can not be deleted. The room service calls it through this module
// object so a test can replace it.
async function roomHasTenancyHistory(ownerAccountId, roomInternalId, db) {
  const pool = db || require('../../db/pool');
  const [[row]] = await pool.query(
    'SELECT 1 AS found FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = ? LIMIT 1',
    [ownerAccountId, roomInternalId]
  );
  return Boolean(row);
}

module.exports = { roomHasTenancyHistory };
