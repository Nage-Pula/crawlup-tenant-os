-- Brick T1: tenants, tenancies, the rent ledger, payments and receipts. Safe to run more than once: every table is CREATE ... IF NOT EXISTS
-- and every ALTER checks information_schema first (the migration runner has no transaction and DDL commits by itself).
--
-- Money is integer paise everywhere. Calendar dates (move in, due date, paid on, rent period) are IST dates stored in DATE columns.
-- Timestamps are UTC.
--
-- History is never deleted by the application: payments, charges, allocations of recorded payments, reversals and tenancies have no delete path.
-- To make that true at the database too, every foreign key that points from the money tables to the structure tables (property, room, bed)
-- or between the money tables is RESTRICT. Only owner_account_id cascades, which is how a whole account is closed (that is a manual
-- operation: the money tables are emptied first, in child to parent order, see tests/helpers/fixtures.js cleanup).
--
-- Meaning of columns:
--   tenancy.rent_paise        the agreed monthly rent NOW. Rent changes and escalation move it forward, charges already made are never rewritten.
--   tenancy.due_day           the day of the month rent falls due, 1 to 28.
--   tenancy.*_enabled / *_bps / *_months   snapshots copied from the unit and the property when the tenancy is created.
--   tenancy.next_escalation_on   the date the next rent increase is due, NULL when escalation is off.
--   open_bed_key, open_room_key  generated columns: the bed (or whole unit) while the tenancy is active, else NULL. Two UNIQUE keys on them give
--                             "one open tenancy per bed and per whole unit" (MySQL allows many NULLs in a unique key).
--   rent_charge               one row per month per tenancy (kind rent) and per month per extra (kind extra). period_start is the 1st of the month.
--                             full_paise is the whole month amount before proration, base_paise is the part charged (full_paise times days_charged over
--                             days_in_period, half up), amount_paise = base_paise + gst_paise. The unique key makes generation idempotent.
--                             A charge is only ever rewritten when a tenancy ends (the move out month is cut to the days lived, later months go to 0).
--   payment                   kind rent, deposit, deposit_refund or rent_refund. Never edited or deleted. A reversal row marks it reversed.
--   payment_allocation        how a rent payment was applied to charges. Advance credit of a payment = amount minus its allocations.
--   receipt_counter           one row per account, locked FOR UPDATE inside the payment transaction to hand out the next receipt number.

CREATE TABLE IF NOT EXISTS `tenant` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `user_id`          BIGINT UNSIGNED NULL,
  `name`             VARCHAR(120)    NOT NULL,
  `phone`            VARCHAR(20)     NOT NULL,
  `email`            VARCHAR(190)    NULL,
  `id_proof_type`    VARCHAR(30)     NULL,
  `id_last4`         CHAR(4)         NULL,
  `business_name`    VARCHAR(150)    NULL,
  `gstin`            CHAR(15)        NULL,
  `notes`            VARCHAR(500)    NULL,
  `status`           ENUM('active','archived') NOT NULL DEFAULT 'active',
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenant_public_id` (`public_id`),
  UNIQUE KEY `uq_tenant_account_phone` (`owner_account_id`, `phone`),
  UNIQUE KEY `uq_tenant_id_owner` (`id`, `owner_account_id`),
  KEY `idx_tenant_owner_status_name` (`owner_account_id`, `status`, `name`),
  CONSTRAINT `fk_tenant_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_tenant_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tenancy` (
  `id`                      BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `public_id`               CHAR(36)         NOT NULL,
  `owner_account_id`        BIGINT UNSIGNED  NOT NULL,
  `property_id`             BIGINT UNSIGNED  NOT NULL,
  `tenant_id`               BIGINT UNSIGNED  NOT NULL,
  `room_id`                 BIGINT UNSIGNED  NOT NULL,
  `bed_id`                  BIGINT UNSIGNED  NULL,
  `start_date`              DATE             NOT NULL,
  `end_date`                DATE             NULL,
  `status`                  ENUM('active','ended') NOT NULL DEFAULT 'active',
  `rent_paise`              BIGINT UNSIGNED  NOT NULL,
  `due_day`                 TINYINT UNSIGNED NOT NULL DEFAULT 1,
  `deposit_expected_paise`  BIGINT UNSIGNED  NOT NULL DEFAULT 0,
  `proration_enabled`       TINYINT(1)       NOT NULL DEFAULT 1,
  `gst_enabled`             TINYINT(1)       NOT NULL DEFAULT 0,
  `gst_rate_bps`            INT UNSIGNED     NOT NULL DEFAULT 0,
  `escalation_enabled`      TINYINT(1)       NOT NULL DEFAULT 0,
  `escalation_pct_bps`      INT UNSIGNED     NOT NULL DEFAULT 0,
  `escalation_cycle_months` TINYINT UNSIGNED NOT NULL DEFAULT 12,
  `next_escalation_on`      DATE             NULL,
  `end_reason`              VARCHAR(255)     NULL,
  `notes`                   VARCHAR(500)     NULL,
  `open_bed_key`  BIGINT UNSIGNED GENERATED ALWAYS AS (IF(`status` = 'active' AND `bed_id` IS NOT NULL, `bed_id`, NULL)) STORED,
  `open_room_key` BIGINT UNSIGNED GENERATED ALWAYS AS (IF(`status` = 'active' AND `bed_id` IS NULL, `room_id`, NULL)) STORED,
  `created_at`              DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`              DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenancy_public_id` (`public_id`),
  UNIQUE KEY `uq_tenancy_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_tenancy_open_bed` (`open_bed_key`),
  UNIQUE KEY `uq_tenancy_open_room` (`open_room_key`),
  KEY `idx_tenancy_owner_property_status` (`owner_account_id`, `property_id`, `status`),
  KEY `idx_tenancy_tenant` (`tenant_id`),
  KEY `idx_tenancy_room` (`room_id`),
  KEY `idx_tenancy_bed` (`bed_id`),
  CONSTRAINT `fk_tenancy_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_tenancy_tenant` FOREIGN KEY (`tenant_id`, `owner_account_id`) REFERENCES `tenant` (`id`, `owner_account_id`),
  CONSTRAINT `fk_tenancy_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`),
  CONSTRAINT `fk_tenancy_room` FOREIGN KEY (`room_id`) REFERENCES `room` (`id`),
  CONSTRAINT `fk_tenancy_bed_room` FOREIGN KEY (`bed_id`, `room_id`) REFERENCES `bed` (`id`, `room_id`),
  CONSTRAINT `ck_tenancy_due_day` CHECK (`due_day` BETWEEN 1 AND 28),
  CONSTRAINT `ck_tenancy_dates` CHECK (`end_date` IS NULL OR `end_date` >= `start_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Co-occupants of a whole unit (family, flatmates). No rent is attached to an occupant.
CREATE TABLE IF NOT EXISTS `tenancy_occupant` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `name`             VARCHAR(120)    NOT NULL,
  `relation`         VARCHAR(40)     NULL,
  `id_last4`         CHAR(4)         NULL,
  `phone`            VARCHAR(20)     NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenancy_occupant_public_id` (`public_id`),
  KEY `idx_tenancy_occupant_tenancy` (`tenancy_id`),
  CONSTRAINT `fk_tenancy_occupant_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_tenancy_occupant_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Recurring monthly extras (maintenance, food, parking). active = 0 stops future charges, charges already made stay.
CREATE TABLE IF NOT EXISTS `tenancy_extra` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `name`             VARCHAR(80)     NOT NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL,
  `prorate`          TINYINT(1)      NOT NULL DEFAULT 1,
  `active`           TINYINT(1)      NOT NULL DEFAULT 1,
  `start_date`       DATE            NOT NULL,
  `end_date`         DATE            NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenancy_extra_public_id` (`public_id`),
  KEY `idx_tenancy_extra_tenancy` (`tenancy_id`),
  CONSTRAINT `fk_tenancy_extra_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_tenancy_extra_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A rent change posted for a first period that may still be in the future. Applied (applied_at set) when the charge of that period is generated.
CREATE TABLE IF NOT EXISTS `tenancy_rent_change` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id`  BIGINT UNSIGNED NOT NULL,
  `tenancy_id`        BIGINT UNSIGNED NOT NULL,
  `effective_from`    DATE            NOT NULL,
  `effective_period`  DATE            NOT NULL,
  `new_rent_paise`    BIGINT UNSIGNED NOT NULL,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `applied_at`        DATETIME        NULL,
  `created_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_rent_change_tenancy` (`tenancy_id`, `applied_at`, `effective_period`),
  CONSTRAINT `fk_rent_change_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rent_change_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`),
  CONSTRAINT `fk_rent_change_user` FOREIGN KEY (`created_by_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `rent_charge` (
  `id`               BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)         NOT NULL,
  `owner_account_id` BIGINT UNSIGNED  NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED  NOT NULL,
  `extra_id`         BIGINT UNSIGNED  NULL,
  `kind`             ENUM('rent','extra') NOT NULL,
  `period_start`     DATE             NOT NULL,
  `period_end`       DATE             NOT NULL,
  `due_date`         DATE             NOT NULL,
  `days_in_period`   TINYINT UNSIGNED NOT NULL,
  `days_charged`     TINYINT UNSIGNED NOT NULL,
  `full_paise`       BIGINT UNSIGNED  NOT NULL,
  `base_paise`       BIGINT UNSIGNED  NOT NULL,
  `gst_paise`        BIGINT UNSIGNED  NOT NULL DEFAULT 0,
  `amount_paise`     BIGINT UNSIGNED  NOT NULL,
  `description`      VARCHAR(120)     NULL,
  `extra_key`        BIGINT UNSIGNED GENERATED ALWAYS AS (IFNULL(`extra_id`, 0)) STORED,
  `created_at`       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rent_charge_public_id` (`public_id`),
  UNIQUE KEY `uq_rent_charge_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_rent_charge_period` (`tenancy_id`, `kind`, `extra_key`, `period_start`),
  KEY `idx_rent_charge_owner_due` (`owner_account_id`, `due_date`),
  KEY `idx_rent_charge_tenancy_due` (`tenancy_id`, `due_date`),
  CONSTRAINT `fk_rent_charge_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rent_charge_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`),
  CONSTRAINT `fk_rent_charge_extra` FOREIGN KEY (`extra_id`) REFERENCES `tenancy_extra` (`id`),
  CONSTRAINT `ck_rent_charge_amount` CHECK (`amount_paise` = `base_paise` + `gst_paise`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `receipt_counter` (
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `last_no`          BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (`owner_account_id`),
  CONSTRAINT `fk_receipt_counter_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `payment` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`           CHAR(36)        NOT NULL,
  `owner_account_id`    BIGINT UNSIGNED NOT NULL,
  `tenancy_id`          BIGINT UNSIGNED NOT NULL,
  `property_id`         BIGINT UNSIGNED NOT NULL,
  `kind`                ENUM('rent','deposit','deposit_refund','rent_refund') NOT NULL,
  `amount_paise`        BIGINT UNSIGNED NOT NULL,
  `method`              ENUM('upi','cash','bank','other') NOT NULL,
  `reference`           VARCHAR(40)     NULL,
  `paid_on`             DATE            NOT NULL,
  `receipt_no`          BIGINT UNSIGNED NOT NULL,
  `receipt_snapshot`    JSON            NULL,
  `note`                VARCHAR(255)    NULL,
  `status`              ENUM('recorded','reversed') NOT NULL DEFAULT 'recorded',
  `recorded_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_public_id` (`public_id`),
  UNIQUE KEY `uq_payment_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_payment_receipt` (`owner_account_id`, `receipt_no`),
  KEY `idx_payment_owner_paid_on` (`owner_account_id`, `paid_on`),
  KEY `idx_payment_owner_property_paid_on` (`owner_account_id`, `property_id`, `paid_on`),
  KEY `idx_payment_tenancy_kind` (`tenancy_id`, `kind`, `status`),
  CONSTRAINT `fk_payment_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_payment_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`),
  CONSTRAINT `fk_payment_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`),
  CONSTRAINT `fk_payment_user` FOREIGN KEY (`recorded_by_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL,
  CONSTRAINT `ck_payment_amount` CHECK (`amount_paise` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One reversal per payment. removed_allocations keeps what the reversal took off the charges, so the history is not lost.
CREATE TABLE IF NOT EXISTS `payment_reversal` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id`    BIGINT UNSIGNED NOT NULL,
  `payment_id`          BIGINT UNSIGNED NOT NULL,
  `reason`              VARCHAR(255)    NOT NULL,
  `reversed_by_user_id` BIGINT UNSIGNED NULL,
  `reversed_at`         DATETIME        NOT NULL,
  `removed_allocations` JSON            NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_reversal_payment` (`payment_id`),
  CONSTRAINT `fk_payment_reversal_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_payment_reversal_payment` FOREIGN KEY (`payment_id`, `owner_account_id`) REFERENCES `payment` (`id`, `owner_account_id`),
  CONSTRAINT `fk_payment_reversal_user` FOREIGN KEY (`reversed_by_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `payment_allocation` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `payment_id`       BIGINT UNSIGNED NOT NULL,
  `charge_id`        BIGINT UNSIGNED NOT NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL,
  `base_paise`       BIGINT UNSIGNED NOT NULL,
  `gst_paise`        BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_allocation_pair` (`payment_id`, `charge_id`),
  KEY `idx_payment_allocation_charge` (`charge_id`),
  CONSTRAINT `fk_payment_allocation_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_payment_allocation_payment` FOREIGN KEY (`payment_id`, `owner_account_id`) REFERENCES `payment` (`id`, `owner_account_id`),
  CONSTRAINT `fk_payment_allocation_charge` FOREIGN KEY (`charge_id`, `owner_account_id`) REFERENCES `rent_charge` (`id`, `owner_account_id`),
  CONSTRAINT `ck_payment_allocation_split` CHECK (`amount_paise` = `base_paise` + `gst_paise`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tenancy_deposit_deduction` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `reason`           VARCHAR(120)    NOT NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_deposit_deduction_tenancy` (`tenancy_id`),
  CONSTRAINT `fk_deposit_deduction_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_deposit_deduction_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Guarded index for the dashboard trend and the dues list on databases where an earlier, partial run created the tables without it.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND index_name = 'idx_rent_charge_owner_due') = 0,
  'ALTER TABLE `rent_charge` ADD KEY `idx_rent_charge_owner_due` (`owner_account_id`, `due_date`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'payment' AND index_name = 'idx_payment_owner_paid_on') = 0,
  'ALTER TABLE `payment` ADD KEY `idx_payment_owner_paid_on` (`owner_account_id`, `paid_on`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
