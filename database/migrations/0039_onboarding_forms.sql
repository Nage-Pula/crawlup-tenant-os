-- Sprint 3, part 1: the self-service tenant onboarding form. Idempotent, MariaDB 10.6 and MySQL 8 safe (no ADD COLUMN IF NOT EXISTS).
--   tenant gets the profile fields a form can collect (gender, date of birth, emergency contact, work or study, vehicle, home address) and a mark of
--   the form it came from (onboarded_form_id, onboarded_at: the "Onboarded via Form" badge).
--   onboarding_form        one public link per property: which fields are included and required (fields_config_json).
--   onboarding_submission  one row per person who filled it. The submitter can never change it. Holds a masked copy of what was sent (the ID number
--                          is cut to its last 4 digits, the same as tenant.id_last4).
-- Both new tables have a public_id and are removed when the account is deleted from the platform (accountPurge.service.js).

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'gender') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `gender` VARCHAR(12) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'date_of_birth') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `date_of_birth` DATE NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'emergency_contact_name') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `emergency_contact_name` VARCHAR(120) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'emergency_contact_phone') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `emergency_contact_phone` VARCHAR(20) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'occupation') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `occupation` VARCHAR(120) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'company_or_college') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `company_or_college` VARCHAR(150) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'work_shift') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `work_shift` VARCHAR(12) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'vehicle_number') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `vehicle_number` VARCHAR(20) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'home_address') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `home_address` VARCHAR(300) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'onboarded_form_id') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `onboarded_form_id` BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'onboarded_at') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `onboarded_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `onboarding_form` (
  `id`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`          CHAR(36)        NOT NULL,
  `slug`               VARCHAR(40)     NOT NULL,
  `account_id`         BIGINT UNSIGNED NOT NULL,
  `property_id`        BIGINT UNSIGNED NOT NULL,
  `property_type`      VARCHAR(20)     NOT NULL,
  `title`              VARCHAR(120)    NOT NULL,
  `description`        VARCHAR(400)    NULL,
  `fields_config_json` JSON            NULL,
  `auto_create_mode`   ENUM('active_or_pending') NOT NULL DEFAULT 'active_or_pending',
  `is_active`          TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_onboarding_form_public_id` (`public_id`),
  UNIQUE KEY `uq_onboarding_form_slug` (`slug`),
  KEY `idx_onboarding_form_account` (`account_id`, `property_id`),
  CONSTRAINT `fk_onboarding_form_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_onboarding_form_property` FOREIGN KEY (`property_id`) REFERENCES `property` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `onboarding_submission` (
  `id`                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`              CHAR(36)        NOT NULL,
  `reference`              VARCHAR(12)     NOT NULL,
  `form_id`                BIGINT UNSIGNED NOT NULL,
  `account_id`             BIGINT UNSIGNED NOT NULL,
  `tenant_id`              BIGINT UNSIGNED NULL,
  `tenancy_id`             BIGINT UNSIGNED NULL,
  `outcome`                ENUM('stay_created','pending_stay','existing_tenant') NOT NULL DEFAULT 'pending_stay',
  `submitted_payload_json` JSON            NULL,
  `ip_hash`                CHAR(64)        NULL,
  `created_at`             DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_onboarding_submission_public_id` (`public_id`),
  UNIQUE KEY `uq_onboarding_submission_reference` (`reference`),
  KEY `idx_onboarding_submission_form` (`form_id`, `id`),
  KEY `idx_onboarding_submission_tenant` (`tenant_id`),
  CONSTRAINT `fk_onboarding_submission_form` FOREIGN KEY (`form_id`) REFERENCES `onboarding_form` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_onboarding_submission_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_onboarding_submission_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenant` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_onboarding_submission_tenancy` FOREIGN KEY (`tenancy_id`) REFERENCES `tenancy` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
