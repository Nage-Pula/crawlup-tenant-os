-- Notes:
-- "phone" is stored in E.164 form and is unique per owner_account (composite key),
-- not globally. Cross-owner tenant identity is a later concern.
-- "password_hash" is nullable because tenants log in by OTP (Brick 1) and only
-- owners or staff may set a password.

CREATE TABLE IF NOT EXISTS `owner_account` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `name`            VARCHAR(191)    NOT NULL,
  `plan`            ENUM('free','trial','pro') NOT NULL DEFAULT 'trial',
  `status`          ENUM('active','suspended') NOT NULL DEFAULT 'active',
  `trial_ends_at`   DATETIME        NULL,
  `default_upi_vpa` VARCHAR(191)    NULL,
  `payee_name`      VARCHAR(191)    NULL,
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_owner_account_public_id` (`public_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `user` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `role`             ENUM('owner','staff','tenant') NOT NULL,
  `name`             VARCHAR(191)    NOT NULL,
  `phone`            VARCHAR(20)     NOT NULL,
  `password_hash`    VARCHAR(191)    NULL,
  `status`           ENUM('active','inactive') NOT NULL DEFAULT 'active',
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_user_public_id` (`public_id`),
  UNIQUE KEY `uq_user_account_phone` (`owner_account_id`, `phone`),
  KEY `idx_user_owner_account` (`owner_account_id`),
  CONSTRAINT `fk_user_owner_account` FOREIGN KEY (`owner_account_id`)
    REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
