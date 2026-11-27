-- Brick E1: utilities and bills. Safe to run more than once: every step checks information_schema first.
--
--   utility_account       how one utility is charged for a property (room_id NULL) or for one room (a meter). The owner sets the method:
--                         submeter (readings times a rate), fixed (a monthly amount), govt (the board's bill, typed in or arriving by
--                         upload, email or BBPS later), or off. Nothing is on until the owner turns it on.
--   meter_reading         one reading per account per IST month: previous, current, units, the amount, and the photo.
--   utility_bill          what is to be shared among tenants. Born to_review; it only reaches tenants when it is distributed.
--   utility_charge_link   how one bill was split into rent_charge rows, so it can be undone cleanly.
--   rent_charge           gets kind 'utility' and utility_bill_id. The unique key now also holds the bill, so two utilities of
--                         one month do not collide.

CREATE TABLE IF NOT EXISTS `utility_account` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `room_id`          BIGINT UNSIGNED NULL,
  `utility_type`     ENUM('electricity','water','gas','other') NOT NULL,
  `label`            VARCHAR(40)     NULL,
  `charge_method`    ENUM('submeter','fixed','govt','off') NOT NULL DEFAULT 'off',
  `arrival`          ENUM('manual','upload','email','bbps') NULL,
  `rate_paise`       BIGINT UNSIGNED NULL,
  `meter_scope`      ENUM('room','bed','flat','property') NULL,
  `fixed_paise`      BIGINT UNSIGNED NULL,
  `fixed_basis`      ENUM('per_bed','per_unit','per_head') NULL,
  `split_rule`       ENUM('equal','by_reading','by_head','whole_unit') NOT NULL DEFAULT 'equal',
  `consumer_no`      VARCHAR(40)     NULL,
  `biller_name`      VARCHAR(60)     NULL,
  `pay_url`          VARCHAR(255)    NULL,
  `require_photo`    TINYINT(1)      NOT NULL DEFAULT 0,
  `active`           TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_utility_account_public_id` (`public_id`),
  UNIQUE KEY `uq_utility_account_id_owner` (`id`, `owner_account_id`),
  KEY `idx_utility_account_property` (`owner_account_id`, `property_id`, `active`),
  CONSTRAINT `fk_utility_account_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_utility_account_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_utility_account_room` FOREIGN KEY (`room_id`) REFERENCES `room` (`id`) ON DELETE CASCADE,
  CONSTRAINT `ck_utility_account_rate` CHECK (`rate_paise` IS NULL OR `rate_paise` > 0),
  CONSTRAINT `ck_utility_account_fixed` CHECK (`fixed_paise` IS NULL OR `fixed_paise` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `meter_reading` (
  `id`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`          CHAR(36)        NOT NULL,
  `owner_account_id`   BIGINT UNSIGNED NOT NULL,
  `utility_account_id` BIGINT UNSIGNED NOT NULL,
  `period_ym`          CHAR(7)         NOT NULL,
  `prev_reading`       INT UNSIGNED    NOT NULL,
  `curr_reading`       INT UNSIGNED    NOT NULL,
  `units`              INT UNSIGNED    NOT NULL,
  `photo_key`          VARCHAR(255)    NULL,
  `amount_paise`       BIGINT UNSIGNED NOT NULL,
  `rate_paise`         BIGINT UNSIGNED NOT NULL,
  `note`               VARCHAR(255)    NULL,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_meter_reading_public_id` (`public_id`),
  UNIQUE KEY `uq_meter_reading_period` (`utility_account_id`, `period_ym`),
  KEY `idx_meter_reading_owner` (`owner_account_id`),
  CONSTRAINT `fk_meter_reading_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_meter_reading_account` FOREIGN KEY (`utility_account_id`, `owner_account_id`) REFERENCES `utility_account` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `ck_meter_reading_order` CHECK (`curr_reading` >= `prev_reading` AND `units` = `curr_reading` - `prev_reading`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `utility_bill` (
  `id`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`          CHAR(36)        NOT NULL,
  `owner_account_id`   BIGINT UNSIGNED NOT NULL,
  `property_id`        BIGINT UNSIGNED NOT NULL,
  `utility_account_id` BIGINT UNSIGNED NOT NULL,
  `meter_reading_id`   BIGINT UNSIGNED NULL,
  `source`             ENUM('submeter','fixed','manual','upload','email','bbps') NOT NULL,
  `period_ym`          CHAR(7)         NOT NULL,
  `amount_paise`       BIGINT UNSIGNED NOT NULL,
  `due_date`           DATE            NULL,
  `units`              INT UNSIGNED    NULL,
  `consumer_no`        VARCHAR(40)     NULL,
  `doc_key`            VARCHAR(255)    NULL,
  `status`             ENUM('to_review','distributed','rejected') NOT NULL DEFAULT 'to_review',
  `reject_reason`      VARCHAR(255)    NULL,
  `distributed_at`     DATETIME        NULL,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `fixed_live`         TINYINT GENERATED ALWAYS AS (IF(`source` = 'fixed', 1, NULL)) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_utility_bill_public_id` (`public_id`),
  UNIQUE KEY `uq_utility_bill_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_utility_bill_fixed_period` (`utility_account_id`, `period_ym`, `fixed_live`),
  KEY `idx_utility_bill_status` (`owner_account_id`, `status`, `created_at`),
  KEY `idx_utility_bill_property` (`owner_account_id`, `property_id`, `status`),
  CONSTRAINT `fk_utility_bill_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_utility_bill_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_utility_bill_account` FOREIGN KEY (`utility_account_id`, `owner_account_id`) REFERENCES `utility_account` (`id`, `owner_account_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- rent_charge: the new kind, the bill it came from, and a unique key that tells two bills of one tenancy and month apart
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND column_name = 'kind' AND column_type LIKE '%utility%') = 0,
  'ALTER TABLE `rent_charge` MODIFY `kind` ENUM(''rent'',''extra'',''utility'') NOT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND column_name = 'utility_bill_id') = 0,
  'ALTER TABLE `rent_charge` ADD COLUMN `utility_bill_id` BIGINT UNSIGNED NULL AFTER `extra_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND column_name = 'utility_key') = 0,
  'ALTER TABLE `rent_charge` ADD COLUMN `utility_key` BIGINT UNSIGNED GENERATED ALWAYS AS (IFNULL(`utility_bill_id`, 0)) STORED', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND index_name = 'uq_rent_charge_period_u') = 0,
  'ALTER TABLE `rent_charge` ADD UNIQUE KEY `uq_rent_charge_period_u` (`tenancy_id`, `kind`, `extra_key`, `utility_key`, `period_start`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND index_name = 'uq_rent_charge_period') > 0,
  'ALTER TABLE `rent_charge` DROP INDEX `uq_rent_charge_period`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `utility_charge_link` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id`  BIGINT UNSIGNED NOT NULL,
  `utility_bill_id`   BIGINT UNSIGNED NOT NULL,
  `rent_charge_id`    BIGINT UNSIGNED NOT NULL,
  `tenancy_id`        BIGINT UNSIGNED NOT NULL,
  `amount_paise`      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_utility_link_bill_tenancy` (`utility_bill_id`, `tenancy_id`),
  UNIQUE KEY `uq_utility_link_charge` (`rent_charge_id`),
  KEY `idx_utility_link_owner` (`owner_account_id`),
  CONSTRAINT `fk_utility_link_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_utility_link_bill` FOREIGN KEY (`utility_bill_id`, `owner_account_id`) REFERENCES `utility_bill` (`id`, `owner_account_id`),
  CONSTRAINT `fk_utility_link_charge` FOREIGN KEY (`rent_charge_id`, `owner_account_id`) REFERENCES `rent_charge` (`id`, `owner_account_id`),
  CONSTRAINT `fk_utility_link_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
