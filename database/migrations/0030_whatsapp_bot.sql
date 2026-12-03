-- Phase 1 WhatsApp "zero app" tenant bot. Safe to run more than once.
--   owner_account.whatsapp_bot_enabled  the owner's switch. Off by default: a tenant who writes to the number gets no bot reply until the owner turns it on.
--   whatsapp_bot_session                one row per tenant phone: where a multi step chat is (raise a complaint, give a move out date, give a UTR).
--                                       context_json holds only what the next step needs (tenancy, a screenshot key, an amount); never message text.
--   vacate_notice                       a move out date a tenant gave on WhatsApp. It changes nothing on the tenancy: the owner reads it and ends the tenancy.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'whatsapp_bot_enabled') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `whatsapp_bot_enabled` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `whatsapp_bot_session` (
  `phone`            VARCHAR(20)     NOT NULL,
  `tenant_id`        BIGINT UNSIGNED NOT NULL,
  `current_step`     VARCHAR(30)     NOT NULL,
  `context_json`     JSON            NULL,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`phone`),
  KEY `idx_wbs_tenant` (`tenant_id`),
  KEY `idx_wbs_updated` (`updated_at`),
  CONSTRAINT `fk_wbs_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenant` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `vacate_notice` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`      BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `tenant_id`        BIGINT UNSIGNED NOT NULL,
  `planned_date`     DATE            NOT NULL,
  `channel`          ENUM('whatsapp') NOT NULL DEFAULT 'whatsapp',
  `status`           ENUM('open','acknowledged','cancelled') NOT NULL DEFAULT 'open',
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_vacate_notice_public_id` (`public_id`),
  KEY `idx_vacate_owner_status` (`owner_account_id`, `status`, `planned_date`),
  KEY `idx_vacate_tenancy` (`tenancy_id`, `id`),
  CONSTRAINT `fk_vacate_owner`   FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_vacate_tenancy` FOREIGN KEY (`tenancy_id`) REFERENCES `tenancy` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
