-- Lets the Activity list follow the property switcher: every audit row about a property, or about anything inside one
-- (building, floor, meter group, room, bed, config), now stores the public id of that property. Auth and account rows keep NULL.
-- Safe to run more than once: the column and the index are guarded, and the backfill only touches rows that are still NULL.
--
-- IMPORTANT: the backfill below is the only UPDATE ever run against activity_log, and it runs once, here, as a migration.
-- The application itself still never updates or deletes a row of this table (it only inserts and reads).
-- Rows whose entity no longer exists (a deleted building, room, bed ...) cannot be resolved and stay NULL.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'activity_log' AND column_name = 'property_public_id') = 0,
  'ALTER TABLE `activity_log` ADD COLUMN `property_public_id` CHAR(36) NULL AFTER `entity_public_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The list is read newest first by id, inside one account, optionally for one property.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'activity_log' AND index_name = 'idx_activity_account_property') = 0,
  'ALTER TABLE `activity_log` ADD KEY `idx_activity_account_property` (`owner_account_id`, `property_public_id`, `id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Rows about a property itself: the entity is the property (this also covers a property that was deleted later).
UPDATE `activity_log` SET `property_public_id` = `entity_public_id`
 WHERE `property_public_id` IS NULL AND `entity_type` IN ('property', 'property_config') AND `entity_public_id` IS NOT NULL;

UPDATE `activity_log` a
  JOIN `building` b ON b.`public_id` = a.`entity_public_id` AND b.`owner_account_id` = a.`owner_account_id`
  JOIN `property` p ON p.`id` = b.`property_id` AND p.`owner_account_id` = b.`owner_account_id`
   SET a.`property_public_id` = p.`public_id`
 WHERE a.`property_public_id` IS NULL AND a.`entity_type` = 'building';

UPDATE `activity_log` a
  JOIN `floor` f ON f.`public_id` = a.`entity_public_id` AND f.`owner_account_id` = a.`owner_account_id`
  JOIN `building` b ON b.`id` = f.`building_id` AND b.`owner_account_id` = f.`owner_account_id`
  JOIN `property` p ON p.`id` = b.`property_id` AND p.`owner_account_id` = b.`owner_account_id`
   SET a.`property_public_id` = p.`public_id`
 WHERE a.`property_public_id` IS NULL AND a.`entity_type` = 'floor';

UPDATE `activity_log` a
  JOIN `meter_group` m ON m.`public_id` = a.`entity_public_id` AND m.`owner_account_id` = a.`owner_account_id`
  JOIN `property` p ON p.`id` = m.`property_id` AND p.`owner_account_id` = m.`owner_account_id`
   SET a.`property_public_id` = p.`public_id`
 WHERE a.`property_public_id` IS NULL AND a.`entity_type` = 'meter_group';

UPDATE `activity_log` a
  JOIN `room` r ON r.`public_id` = a.`entity_public_id` AND r.`owner_account_id` = a.`owner_account_id`
  JOIN `floor` f ON f.`id` = r.`floor_id` AND f.`owner_account_id` = r.`owner_account_id`
  JOIN `building` b ON b.`id` = f.`building_id` AND b.`owner_account_id` = f.`owner_account_id`
  JOIN `property` p ON p.`id` = b.`property_id` AND p.`owner_account_id` = b.`owner_account_id`
   SET a.`property_public_id` = p.`public_id`
 WHERE a.`property_public_id` IS NULL AND a.`entity_type` = 'room';

UPDATE `activity_log` a
  JOIN `bed` d ON d.`public_id` = a.`entity_public_id` AND d.`owner_account_id` = a.`owner_account_id`
  JOIN `room` r ON r.`id` = d.`room_id` AND r.`owner_account_id` = d.`owner_account_id`
  JOIN `floor` f ON f.`id` = r.`floor_id` AND f.`owner_account_id` = r.`owner_account_id`
  JOIN `building` b ON b.`id` = f.`building_id` AND b.`owner_account_id` = f.`owner_account_id`
  JOIN `property` p ON p.`id` = b.`property_id` AND p.`owner_account_id` = b.`owner_account_id`
   SET a.`property_public_id` = p.`public_id`
 WHERE a.`property_public_id` IS NULL AND a.`entity_type` = 'bed';
