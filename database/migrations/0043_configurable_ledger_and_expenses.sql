-- 0043: configurable charge heads and the Master Sheet, building expenses and net profit, primary contact (POC) and ID proof status.
-- (0042 is the reminder schedule.) Idempotent, MariaDB 10.6 and MySQL 8 safe (no ADD COLUMN IF NOT EXISTS).
--
--   property_charge_head          the monthly columns of the Master Sheet, per property: code, label, billing mode, default amount, order, on/off.
--   tenancy_extra.charge_head_id  which head a recurring extra belongs to. A per-unit default of a head IS a tenancy_extra, so the existing
--                                 monthly charge generation, payment allocation, reversals and move out all keep working unchanged.
--   unit_monthly_charge_item      the itemised view of the ledger: one row per tenancy, month and head, pointing at the rent_charge and holding its
--                                 amount, is_paid and paid_at. Rebuilt from the real allocations (syncItems), never the source of truth for money.
--   building_expense_category     what the building spends on (electricity, water, WiFi, staff salary, cleaning ...), per account.
--   building_recurring_bill       a saved building bill or meter account (USC/SC number, floor, supplier) so a monthly bill takes seconds to log.
--   building_expense              one bill paid by the owner for a month, optionally from a saved recurring bill.
--   tenant.is_primary_contact     Primary Contact (POC). A non resident contact (parent, guardian) is a person (tenant row) with no stay.
--   tenant.id_proof_status        pending | uploaded | verified.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'is_primary_contact') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `is_primary_contact` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'id_proof_status') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `id_proof_status` ENUM(''pending'',''uploaded'',''verified'') NOT NULL DEFAULT ''pending''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- A tenant who already has an ID document stored is "uploaded" (never "verified": only a person can verify).
UPDATE `tenant` SET `id_proof_status` = 'uploaded' WHERE `id_doc_key` IS NOT NULL AND `id_proof_status` = 'pending';

CREATE TABLE IF NOT EXISTS `property_charge_head` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `code`             VARCHAR(40)     NOT NULL,
  `label`            VARCHAR(60)     NOT NULL,
  `billing_mode`     ENUM('fixed_monthly','variable_monthly','meter_ocr') NOT NULL DEFAULT 'fixed_monthly',
  `default_amount_paise` BIGINT UNSIGNED NULL,
  `sort_order`       INT             NOT NULL DEFAULT 0,
  `is_active`        TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_property_charge_head_public_id` (`public_id`),
  UNIQUE KEY `uq_property_charge_head_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_property_charge_head_code` (`property_id`, `code`),
  KEY `idx_property_charge_head_owner` (`owner_account_id`),
  CONSTRAINT `fk_property_charge_head_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_property_charge_head_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Default columns for every property that exists today (new properties get theirs the first time the sheet or the settings are opened).
INSERT INTO `property_charge_head` (`public_id`, `owner_account_id`, `property_id`, `code`, `label`, `billing_mode`, `sort_order`)
SELECT UUID(), p.`owner_account_id`, p.`id`, d.`code`, d.`label`, d.`billing_mode`, d.`sort_order`
  FROM `property` p
  JOIN (SELECT 'rent' AS code, 'Rent' AS label, 'fixed_monthly' AS billing_mode, 1 AS sort_order
        UNION ALL SELECT 'electricity', 'Electricity', 'meter_ocr', 2
        UNION ALL SELECT 'water', 'Water', 'variable_monthly', 3
        UNION ALL SELECT 'maintenance', 'Maintenance / WiFi', 'fixed_monthly', 4) d
 WHERE NOT EXISTS (SELECT 1 FROM `property_charge_head` h WHERE h.`property_id` = p.`id` AND h.`code` = d.`code`);

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy_extra' AND column_name = 'charge_head_id') = 0,
  'ALTER TABLE `tenancy_extra` ADD COLUMN `charge_head_id` BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'tenancy_extra' AND index_name = 'idx_tenancy_extra_head') = 0,
  'ALTER TABLE `tenancy_extra` ADD KEY `idx_tenancy_extra_head` (`charge_head_id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = 'tenancy_extra' AND constraint_name = 'fk_tenancy_extra_head') = 0,
  'ALTER TABLE `tenancy_extra` ADD CONSTRAINT `fk_tenancy_extra_head` FOREIGN KEY (`charge_head_id`) REFERENCES `property_charge_head` (`id`) ON DELETE SET NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `unit_monthly_charge_item` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `charge_head_id`   BIGINT UNSIGNED NOT NULL,
  `month_key`        CHAR(7)         NOT NULL,
  `rent_charge_id`   BIGINT UNSIGNED NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `is_paid`          TINYINT(1)      NOT NULL DEFAULT 0,
  `paid_at`          DATETIME        NULL,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_unit_item` (`tenancy_id`, `charge_head_id`, `month_key`),
  KEY `idx_unit_item_owner_month` (`owner_account_id`, `month_key`),
  KEY `idx_unit_item_head` (`charge_head_id`),
  CONSTRAINT `fk_unit_item_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_unit_item_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`),
  CONSTRAINT `fk_unit_item_head` FOREIGN KEY (`charge_head_id`) REFERENCES `property_charge_head` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `building_expense_category` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `name`             VARCHAR(60)     NOT NULL,
  `sort_order`       INT             NOT NULL DEFAULT 0,
  `is_active`        TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_building_expense_category_public_id` (`public_id`),
  UNIQUE KEY `uq_building_expense_category_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_building_expense_category_name` (`owner_account_id`, `name`),
  CONSTRAINT `fk_building_expense_category_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `building_recurring_bill` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `category_id`      BIGINT UNSIGNED NOT NULL,
  `label`            VARCHAR(80)     NOT NULL,
  `account_ref`      VARCHAR(60)     NULL,
  `floor_label`      VARCHAR(40)     NULL,
  `supplier`         VARCHAR(80)     NULL,
  `default_amount_paise` BIGINT UNSIGNED NULL,
  `is_active`        TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_building_recurring_bill_public_id` (`public_id`),
  UNIQUE KEY `uq_building_recurring_bill_id_owner` (`id`, `owner_account_id`),
  KEY `idx_building_recurring_bill_property` (`property_id`),
  CONSTRAINT `fk_building_recurring_bill_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_building_recurring_bill_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_building_recurring_bill_category` FOREIGN KEY (`category_id`, `owner_account_id`) REFERENCES `building_expense_category` (`id`, `owner_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `building_expense` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `category_id`      BIGINT UNSIGNED NOT NULL,
  `recurring_bill_id` BIGINT UNSIGNED NULL,
  `month_key`        CHAR(7)         NOT NULL,
  `expense_date`     DATE            NOT NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL,
  `vendor`           VARCHAR(80)     NULL,
  `note`             VARCHAR(255)    NULL,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_building_expense_public_id` (`public_id`),
  KEY `idx_building_expense_owner_month` (`owner_account_id`, `month_key`),
  KEY `idx_building_expense_property_month` (`property_id`, `month_key`),
  KEY `idx_building_expense_bill` (`recurring_bill_id`),
  CONSTRAINT `fk_building_expense_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_building_expense_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_building_expense_category` FOREIGN KEY (`category_id`, `owner_account_id`) REFERENCES `building_expense_category` (`id`, `owner_account_id`),
  CONSTRAINT `fk_building_expense_bill` FOREIGN KEY (`recurring_bill_id`) REFERENCES `building_recurring_bill` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_building_expense_user` FOREIGN KEY (`created_by_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL,
  CONSTRAINT `ck_building_expense_amount` CHECK (`amount_paise` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
