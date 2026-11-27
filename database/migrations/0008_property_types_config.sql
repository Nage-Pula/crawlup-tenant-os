-- Property types, per property config and granular rent basis. Safe to run more than once: every step checks information_schema first
-- (the migration runner has no transaction and DDL commits by itself, so each step must be repeatable on its own).
--
-- Meaning of columns after this migration:
--   property.type            pg, hostel, residential, independent_house, commercial, mixed_use, coworking. The DB default stays
--                            'residential'; the API still requires a type on create.
--   property_config          one row per property: display labels, UPI details, GST default, rent escalation default, proration.
--                            property_config.upi_vpa falls back to owner_account.default_upi_vpa, the payee to owner_account.payee_name.
--   room.unit_category       what kind of unit it is: room, flat, shop, office, house, cabin.
--   room.rent_basis          the amount in room.base_rent_paise is per: bed, flat, shop, office, house, desk or sq ft.
--                            per_bed and per_desk units have bed rows, every other basis has none.
--   room.base_rent_paise     rent for ONE unit of the basis. For per_sqft it is the rate per sq ft, monthly rent is rate times area.
--   room.gst_override        NULL inherits property_config, 0 is off, 1 is on. gst_rate_bps_override only applies when it is 1.
-- Which category and basis are allowed for which property type is enforced by the service (backend unitRules), not by the database.
-- The only table constraints here are CHECKs that mirror the service rules as a safety net.

-- 1. property.type gets the new values (existing values and the default stay)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property' AND column_name = 'type' AND column_type LIKE '%coworking%') = 0,
  'ALTER TABLE `property` MODIFY `type` ENUM(''pg'',''residential'',''hostel'',''commercial'',''independent_house'',''mixed_use'',''coworking'') NOT NULL DEFAULT ''residential''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. property needs UNIQUE (id, owner_account_id) so a config row can reference both columns and never point at another owner's property
SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'property' AND index_name = 'uq_property_id_owner') = 0,
  'ALTER TABLE `property` ADD UNIQUE KEY `uq_property_id_owner` (`id`, `owner_account_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. one config row per property
CREATE TABLE IF NOT EXISTS `property_config` (
  `id`                      BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `public_id`               CHAR(36)         NOT NULL,
  `owner_account_id`        BIGINT UNSIGNED  NOT NULL,
  `property_id`             BIGINT UNSIGNED  NOT NULL,
  `unit_label`              VARCHAR(30)      NULL,
  `unit_label_plural`       VARCHAR(40)      NULL,
  `upi_vpa`                 VARCHAR(191)     NULL,
  `upi_payee_name`          VARCHAR(100)     NULL,
  `gst_enabled`             TINYINT(1)       NOT NULL DEFAULT 0,
  `gst_rate_bps`            INT UNSIGNED     NOT NULL DEFAULT 0,
  `escalation_enabled`      TINYINT(1)       NOT NULL DEFAULT 0,
  `escalation_pct_bps`      INT UNSIGNED     NOT NULL DEFAULT 0,
  `escalation_cycle_months` TINYINT UNSIGNED NOT NULL DEFAULT 12,
  `proration_enabled`       TINYINT(1)       NOT NULL DEFAULT 1,
  `created_at`              DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`              DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_property_config_public_id` (`public_id`),
  UNIQUE KEY `uq_property_config_property` (`property_id`),
  KEY `idx_property_config_owner` (`owner_account_id`),
  CONSTRAINT `fk_property_config_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_property_config_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `ck_pc_gst` CHECK (`gst_rate_bps` <= 2800 AND (`gst_enabled` = 0 OR `gst_rate_bps` > 0)),
  CONSTRAINT `ck_pc_esc` CHECK (`escalation_pct_bps` <= 5000 AND `escalation_cycle_months` BETWEEN 1 AND 60 AND (`escalation_enabled` = 0 OR `escalation_pct_bps` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- UUID() (not RANDOM_BYTES, which MariaDB lacks) gives the same 8-4-4-4-12 public id shape on MySQL and MariaDB. On an empty database
-- this selects no rows.
-- One row for every property that has none. Nothing that touches money starts on by itself, for any property type: GST is off
-- (rate 0) and the host turns it on. The same holds for every property created later (the service uses the same defaults).
INSERT INTO `property_config` (`public_id`, `owner_account_id`, `property_id`, `gst_enabled`, `gst_rate_bps`)
SELECT LOWER(UUID()),
       p.`owner_account_id`, p.`id`,
       0, 0
  FROM `property` p
 WHERE NOT EXISTS (SELECT 1 FROM `property_config` c WHERE c.`property_id` = p.`id`);

-- 4. room: category and GST override
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'unit_category') = 0,
  'ALTER TABLE `room` ADD COLUMN `unit_category` ENUM(''room'',''flat'',''shop'',''office'',''house'',''cabin'') NOT NULL DEFAULT ''room'' AFTER `capacity`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'gst_override') = 0,
  'ALTER TABLE `room` ADD COLUMN `gst_override` TINYINT(1) NULL AFTER `furnishing`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'gst_rate_bps_override') = 0,
  'ALTER TABLE `room` ADD COLUMN `gst_rate_bps_override` INT UNSIGNED NULL AFTER `gst_override`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 5. rent_basis: expand the enum, convert per_unit (whole flats from Brick T0) to per_flat, then shrink the enum
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'rent_basis' AND column_type LIKE '%per_flat%') = 0,
  'ALTER TABLE `room` MODIFY `rent_basis` ENUM(''per_bed'',''per_unit'',''per_flat'',''per_shop'',''per_office'',''per_house'',''per_desk'',''per_sqft'') NOT NULL DEFAULT ''per_bed''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Whole flats get the flat category, everything else keeps the column default (room). No grandfathering beyond this.
UPDATE `room` SET `unit_category` = 'flat' WHERE `rent_basis` IN ('per_unit', 'per_flat') AND `unit_category` = 'room';
UPDATE `room` SET `rent_basis` = 'per_flat' WHERE `rent_basis` = 'per_unit';

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'rent_basis' AND column_type LIKE '%per_unit%') > 0,
  'ALTER TABLE `room` MODIFY `rent_basis` ENUM(''per_bed'',''per_flat'',''per_shop'',''per_office'',''per_house'',''per_desk'',''per_sqft'') NOT NULL DEFAULT ''per_bed''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 6. furnishing gains the two commercial values
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'furnishing' AND column_type LIKE '%bare_shell%') = 0,
  'ALTER TABLE `room` MODIFY `furnishing` ENUM(''unfurnished'',''semi_furnished'',''fully_furnished'',''bare_shell'',''warm_shell'') NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 7. CHECK constraints (new to this schema). The service validates the same rules first; these are the safety net.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = 'room' AND constraint_name = 'ck_room_gst') = 0,
  'ALTER TABLE `room` ADD CONSTRAINT `ck_room_gst` CHECK (`gst_rate_bps_override` IS NULL OR (COALESCE(`gst_override`, 0) = 1 AND `gst_rate_bps_override` BETWEEN 1 AND 2800))', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = 'room' AND constraint_name = 'ck_room_sqft') = 0,
  'ALTER TABLE `room` ADD CONSTRAINT `ck_room_sqft` CHECK (`rent_basis` <> ''per_sqft'' OR (`area_sqft` IS NOT NULL AND `area_sqft` > 0))', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
