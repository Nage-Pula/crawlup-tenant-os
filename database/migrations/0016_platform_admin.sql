-- Brick PA1: platform super admin and read only support impersonation. Safe to run more than once.
--
--   platform_admin          CrawlUP staff. NOT users of any owner_account: a separate table, a separate login. totp_secret is stored encrypted.
--   platform_audit          append only: every admin login, account opened, change and impersonation start, end and request. No foreign keys, so it
--                           outlives an account. Nothing in the code updates or deletes it.
--   platform_impersonation  one read only support session on one account, with an expiry. The token names it, requireAuth checks it on every call.
--   owner_account           gets limits_json and feature_flags_json, set by an admin.

CREATE TABLE IF NOT EXISTS `platform_admin` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`         CHAR(36)        NOT NULL,
  `email`             VARCHAR(190)    NOT NULL,
  `name`              VARCHAR(120)    NOT NULL,
  `password_hash`     VARCHAR(255)    NOT NULL,
  `totp_secret`       VARCHAR(255)    NOT NULL,
  `totp_confirmed_at` DATETIME        NULL,
  `last_totp_step`    BIGINT UNSIGNED NULL,
  `status`            ENUM('active','disabled') NOT NULL DEFAULT 'active',
  `created_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_login_at`     DATETIME        NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_platform_admin_public_id` (`public_id`),
  UNIQUE KEY `uq_platform_admin_email` (`email`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `platform_audit` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`         CHAR(36)        NOT NULL,
  `admin_id`          BIGINT UNSIGNED NULL,
  `action`            VARCHAR(60)     NOT NULL,
  `target_account_id` BIGINT UNSIGNED NULL,
  `target_user_id`    BIGINT UNSIGNED NULL,
  `reason`            VARCHAR(200)    NULL,
  `meta`              JSON            NULL,
  `created_at`        DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_platform_audit_public_id` (`public_id`),
  KEY `idx_platform_audit_account` (`target_account_id`, `id`),
  KEY `idx_platform_audit_admin` (`admin_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `platform_impersonation` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`  CHAR(36)        NOT NULL,
  `admin_id`   BIGINT UNSIGNED NOT NULL,
  `account_id` BIGINT UNSIGNED NOT NULL,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `mode`       ENUM('read_only','act_as') NOT NULL DEFAULT 'read_only',
  `reason`     VARCHAR(200)    NOT NULL,
  `started_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` DATETIME        NOT NULL,
  `ended_at`   DATETIME        NULL,
  `end_kind`   ENUM('exit','expired','admin') NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_platform_impersonation_public_id` (`public_id`),
  KEY `idx_platform_impersonation_account` (`account_id`),
  CONSTRAINT `fk_platform_imp_admin` FOREIGN KEY (`admin_id`) REFERENCES `platform_admin` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'limits_json') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `limits_json` JSON NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'feature_flags_json') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `feature_flags_json` JSON NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
