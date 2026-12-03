-- Brick TA: the tenant (renter) app. Safe to run more than once. Timestamps are UTC. MySQL 8.4 and MariaDB 10.6 safe (no JSON defaults, ids are made by Node).
--
--   tenant.app_access      whether the owner let this tenant sign in to the tenant app: not_enabled (default), invited, active (first sign in done),
--                          disabled. The login user is the existing tenant.user_id row (role tenant, two_factor_method whatsapp_otp), created on enable.
--   tenant.app_invited_at  when the owner last enabled or re invited the tenant.
--   tenant_request         a maintenance request, complaint or question raised by a tenant for one tenancy. The owner side sees it in the Requests inbox.
--   tenant_request_message the thread: the first text, tenant follow ups, owner replies and status changes (kind status). Never edited or deleted.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'app_access') = 0,
  "ALTER TABLE `tenant` ADD COLUMN `app_access` ENUM('not_enabled','invited','active','disabled') NOT NULL DEFAULT 'not_enabled'", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'app_invited_at') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `app_invited_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- A payment claim can now also come from the signed in tenant app (channel tenant_app), next to the public pay link and WhatsApp.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'payment_submission' AND column_name = 'channel' AND column_type LIKE '%tenant_app%') = 0,
  "ALTER TABLE `payment_submission` MODIFY COLUMN `channel` ENUM('web_link','whatsapp','tenant_app') NOT NULL", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `tenant_request` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `tenant_id`        BIGINT UNSIGNED NOT NULL,
  `type`             ENUM('maintenance','complaint','question','other') NOT NULL,
  `body`             VARCHAR(1000)   NOT NULL,
  `photo_key`        VARCHAR(255)    NULL,
  `status`           ENUM('open','in_progress','resolved','closed') NOT NULL DEFAULT 'open',
  `last_updated_by`  ENUM('tenant','owner','staff') NOT NULL DEFAULT 'tenant',
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenant_request_public_id` (`public_id`),
  KEY `idx_tenant_request_owner_status` (`owner_account_id`, `status`, `id`),
  KEY `idx_tenant_request_owner_property` (`owner_account_id`, `property_id`, `status`),
  KEY `idx_tenant_request_tenancy` (`tenancy_id`, `id`),
  CONSTRAINT `fk_tenant_request_owner`   FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_tenant_request_tenancy` FOREIGN KEY (`tenancy_id`)       REFERENCES `tenancy` (`id`)       ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tenant_request_message` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `request_id`       BIGINT UNSIGNED NOT NULL,
  `author_role`      ENUM('tenant','owner','staff') NOT NULL,
  `author_user_id`   BIGINT UNSIGNED NULL,
  `kind`             ENUM('message','status') NOT NULL DEFAULT 'message',
  `body`             VARCHAR(1000)   NOT NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_tenant_request_message_public_id` (`public_id`),
  KEY `idx_tenant_request_message_request` (`request_id`, `id`),
  CONSTRAINT `fk_trm_owner`   FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_trm_request` FOREIGN KEY (`request_id`)       REFERENCES `tenant_request` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_trm_author`  FOREIGN KEY (`author_user_id`)   REFERENCES `user` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
