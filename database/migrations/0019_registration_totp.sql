-- Brick R1: self registration and authenticator app sign in. Safe to run more than once.
--
--   user                  gets an authenticator secret (stored sealed, AES-256-GCM) and when it was confirmed. A user with a confirmed
--                         secret signs in with the 6 digit code from the app instead of a texted code.
--   owner_registration    what the owner typed on the register form, one row per self registered account. The platform admin reads it.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'totp_secret') = 0,
  'ALTER TABLE `user` ADD COLUMN `totp_secret` VARCHAR(255) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'totp_confirmed_at') = 0,
  'ALTER TABLE `user` ADD COLUMN `totp_confirmed_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'last_totp_step') = 0,
  'ALTER TABLE `user` ADD COLUMN `last_totp_step` BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `owner_registration` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`           CHAR(36)        NOT NULL,
  `owner_account_id`    BIGINT UNSIGNED NOT NULL,
  `user_id`             BIGINT UNSIGNED NOT NULL,
  `contact_name`        VARCHAR(100)    NOT NULL,
  `business_name`       VARCHAR(150)    NOT NULL,
  `email`               VARCHAR(190)    NOT NULL,
  `city`                VARCHAR(100)    NOT NULL,
  `expected_properties` INT UNSIGNED    NOT NULL DEFAULT 1,
  `terms_accepted_at`   DATETIME        NOT NULL,
  `created_at`          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_owner_registration_public_id` (`public_id`),
  UNIQUE KEY `uq_owner_registration_account` (`owner_account_id`),
  KEY `idx_owner_registration_created` (`created_at`),
  CONSTRAINT `fk_owner_registration_account` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_owner_registration_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
