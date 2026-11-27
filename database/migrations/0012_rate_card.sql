-- Brick D1: the owner's rate card. Safe to run more than once: every step checks information_schema first (the migration runner has no
-- transaction and DDL commits by itself, so each step must be repeatable on its own).
--
-- NOTHING here is a default of the app. Every new column is NULL or off, and the two new tables start empty: a value fills a new
-- room or a new tenancy only after the owner has set it in Property settings, Rate card.
--
--   property_config.deposit_mode / deposit_months / deposit_fixed_paise   the deposit rule: months of rent, or a fixed amount. NULL means "not set".
--   property_config.due_day_default                                       a SUGGESTED due day. Every tenancy keeps its own due_day.
--   property_config.late_fee_*                                            late fee settings (off by default). Stored only; no late fee is charged yet.
--   sharing_rent               rent per bed by sharing type (pg and hostel only, checked by the service).
--   recurring_charge_default   monthly extras (food, maintenance) copied onto a new tenancy as tenancy_extra rows.
--   tenancy.late_fee_*         the late fee settings as they were when the tenancy was created (a snapshot, for a later brick).
--   tenancy_extra.recurring_default_id   which default an extra was copied from (NULL for an extra typed by hand). No foreign key:
--                                        a default that was used is switched off (active = 0), never removed from under the history.

-- 1. property_config columns
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'deposit_mode') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `deposit_mode` ENUM(''months'',''fixed'') NULL AFTER `proration_enabled`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'deposit_months') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `deposit_months` TINYINT UNSIGNED NULL AFTER `deposit_mode`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'deposit_fixed_paise') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `deposit_fixed_paise` BIGINT UNSIGNED NULL AFTER `deposit_months`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'due_day_default') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `due_day_default` TINYINT UNSIGNED NULL AFTER `deposit_fixed_paise`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'late_fee_enabled') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `late_fee_enabled` TINYINT(1) NOT NULL DEFAULT 0 AFTER `due_day_default`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'late_fee_paise_per_day') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `late_fee_paise_per_day` BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER `late_fee_enabled`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'property_config' AND column_name = 'late_fee_grace_days') = 0,
  'ALTER TABLE `property_config` ADD COLUMN `late_fee_grace_days` TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER `late_fee_paise_per_day`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. CHECK guards (the service rules, as a safety net)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = 'property_config' AND constraint_name = 'ck_pc_deposit') = 0,
  'ALTER TABLE `property_config` ADD CONSTRAINT `ck_pc_deposit` CHECK (`deposit_mode` IS NULL OR (`deposit_mode` = ''months'' AND `deposit_months` BETWEEN 1 AND 24) OR (`deposit_mode` = ''fixed'' AND `deposit_fixed_paise` > 0))', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = 'property_config' AND constraint_name = 'ck_pc_due_day') = 0,
  'ALTER TABLE `property_config` ADD CONSTRAINT `ck_pc_due_day` CHECK (`due_day_default` IS NULL OR `due_day_default` BETWEEN 1 AND 28)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = 'property_config' AND constraint_name = 'ck_pc_late_fee') = 0,
  'ALTER TABLE `property_config` ADD CONSTRAINT `ck_pc_late_fee` CHECK (`late_fee_grace_days` <= 30 AND (`late_fee_enabled` = 0 OR `late_fee_paise_per_day` > 0))', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. rent per bed by sharing type
CREATE TABLE IF NOT EXISTS `sharing_rent` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `sharing_type`     ENUM('single','double','triple','four') NOT NULL,
  `rent_paise`       BIGINT UNSIGNED NOT NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sharing_rent_public_id` (`public_id`),
  UNIQUE KEY `uq_sharing_rent_property_type` (`property_id`, `sharing_type`),
  KEY `idx_sharing_rent_owner` (`owner_account_id`),
  CONSTRAINT `fk_sharing_rent_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_sharing_rent_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `ck_sharing_rent_amount` CHECK (`rent_paise` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. monthly extras a new tenancy starts with
CREATE TABLE IF NOT EXISTS `recurring_charge_default` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `name`             VARCHAR(60)     NOT NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL,
  `basis`            ENUM('per_bed','per_unit') NOT NULL,
  `prorate`          TINYINT(1)      NOT NULL DEFAULT 1,
  `active`           TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_recurring_default_public_id` (`public_id`),
  KEY `idx_recurring_default_property` (`property_id`, `active`),
  KEY `idx_recurring_default_owner` (`owner_account_id`),
  CONSTRAINT `fk_recurring_default_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_recurring_default_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `ck_recurring_default_amount` CHECK (`amount_paise` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. the late fee snapshot on a tenancy, and where an extra came from
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'late_fee_enabled') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `late_fee_enabled` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'late_fee_paise_per_day') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `late_fee_paise_per_day` BIGINT UNSIGNED NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'late_fee_grace_days') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `late_fee_grace_days` TINYINT UNSIGNED NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy_extra' AND column_name = 'recurring_default_id') = 0,
  'ALTER TABLE `tenancy_extra` ADD COLUMN `recurring_default_id` BIGINT UNSIGNED NULL, ADD KEY `idx_tenancy_extra_default` (`recurring_default_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
