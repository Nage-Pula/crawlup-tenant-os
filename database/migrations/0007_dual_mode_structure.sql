-- Dual mode structure: PGs and hostels rent by the bed, apartments rent by the whole flat. Safe to run more than once.
--
-- Meaning of existing columns:
--   room.base_rent_paise  monthly rent PER BED for a per_bed room, monthly rent of the WHOLE FLAT for a per_unit room.
--   room.capacity         number of beds for a per_bed room, maximum number of occupants (1 to 20) for a per_unit room.
--   room.sharing_type     a label for per_bed rooms. A per_unit room stores 'custom' and ignores it.
--   A per_unit room has no bed rows.
-- Rent resolution order for a bed (used by tenancies): explicit tenancy rent, then bed.rent_paise, then room.base_rent_paise.
-- Existing rooms stay per_bed. Nothing is converted. The application, not the database, picks the default for a new room:
-- per_unit for a residential property, per_bed for pg and hostel.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'rent_basis') = 0,
  'ALTER TABLE `room` ADD COLUMN `rent_basis` ENUM(''per_bed'',''per_unit'') NOT NULL DEFAULT ''per_bed'' AFTER `capacity`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'bhk') = 0,
  'ALTER TABLE `room` ADD COLUMN `bhk` VARCHAR(20) NULL AFTER `rent_basis`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'area_sqft') = 0,
  'ALTER TABLE `room` ADD COLUMN `area_sqft` INT UNSIGNED NULL AFTER `bhk`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'furnishing') = 0,
  'ALTER TABLE `room` ADD COLUMN `furnishing` ENUM(''unfurnished'',''semi_furnished'',''fully_furnished'') NULL AFTER `area_sqft`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'bed' AND column_name = 'rent_paise') = 0,
  'ALTER TABLE `bed` ADD COLUMN `rent_paise` BIGINT UNSIGNED NULL AFTER `status`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Lets a later table reference (bed_id, room_id) with a composite foreign key.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'bed' AND index_name = 'uq_bed_id_room') = 0,
  'ALTER TABLE `bed` ADD UNIQUE KEY `uq_bed_id_room` (`id`, `room_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
