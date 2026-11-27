-- Brick P1: zero gateway UPI payments. A tenant opens a pay link (no login), pays with any UPI app, then tells the owner the 12 digit
-- UTR (and optionally a screenshot). The owner or staff checks the money in the bank or UPI app and approves or rejects.
-- Nothing here moves money: an approval makes a normal T1 payment (method upi, reference = UTR). Safe to run more than once.
--
--   pay_link             a revocable link per tenancy. Only the SHA-256 of the 32 byte random token is stored (the raw token is shown once).
--                        active_key is the tenancy while the link is not revoked, so the database itself allows ONE active link per tenancy.
--   payment_submission   what the tenant claims. amount_paise is untrusted. screenshot_key is a storage key, never a URL.
--                        utr_live is 1 while the submission is pending or verified and NULL once rejected, so the UNIQUE key blocks
--                        a reused UTR inside one account and frees a rejected UTR for a correct retry.
--   webhook_event        WhatsApp delivers at least once (brick P2). One row per delivered event id makes the handlers idempotent.
-- Like the other money tables, the keys from these tables to tenancy, property and payment are RESTRICT: history is never cascaded away.

CREATE TABLE IF NOT EXISTS `pay_link` (
  `id`                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`          CHAR(36)        NOT NULL,
  `owner_account_id`   BIGINT UNSIGNED NOT NULL,
  `tenancy_id`         BIGINT UNSIGNED NOT NULL,
  `token_hash`         CHAR(64)        NOT NULL,
  `expires_at`         DATETIME        NOT NULL,
  `revoked_at`         DATETIME        NULL,
  `last_used_at`       DATETIME        NULL,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`         DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `active_key`         BIGINT UNSIGNED GENERATED ALWAYS AS (IF(`revoked_at` IS NULL, `tenancy_id`, NULL)) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pay_link_public_id` (`public_id`),
  UNIQUE KEY `uq_pay_link_id_owner` (`id`, `owner_account_id`),
  UNIQUE KEY `uq_pay_link_token_hash` (`token_hash`),
  UNIQUE KEY `uq_pay_link_one_active` (`active_key`),
  KEY `idx_pay_link_tenancy` (`tenancy_id`),
  CONSTRAINT `fk_pay_link_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pay_link_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`),
  CONSTRAINT `fk_pay_link_user` FOREIGN KEY (`created_by_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `payment_submission` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`           CHAR(36)        NOT NULL,
  `owner_account_id`    BIGINT UNSIGNED NOT NULL,
  `property_id`         BIGINT UNSIGNED NOT NULL,
  `tenancy_id`          BIGINT UNSIGNED NOT NULL,
  `pay_link_id`         BIGINT UNSIGNED NULL,
  `channel`             ENUM('web_link','whatsapp') NOT NULL,
  `utr_number`          CHAR(12)        NOT NULL,
  `amount_paise`        BIGINT UNSIGNED NOT NULL,
  `screenshot_key`      VARCHAR(255)    NULL,
  `status`              ENUM('pending_verification','verified','rejected') NOT NULL DEFAULT 'pending_verification',
  `submitted_at`        DATETIME        NOT NULL,
  `decided_at`          DATETIME        NULL,
  `decided_by_user_id`  BIGINT UNSIGNED NULL,
  `decided_via`         ENUM('web','whatsapp') NULL,
  `reject_reason`       VARCHAR(200)    NULL,
  `payment_id`          BIGINT UNSIGNED NULL,
  `utr_live`            TINYINT GENERATED ALWAYS AS (IF(`status` <> 'rejected', 1, NULL)) STORED,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_payment_submission_public_id` (`public_id`),
  UNIQUE KEY `uq_payment_submission_utr` (`owner_account_id`, `utr_number`, `utr_live`),
  KEY `idx_ps_queue` (`owner_account_id`, `status`, `submitted_at`),
  KEY `idx_ps_property` (`owner_account_id`, `property_id`, `status`),
  KEY `idx_ps_tenancy` (`tenancy_id`, `status`),
  CONSTRAINT `fk_ps_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ps_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`),
  CONSTRAINT `fk_ps_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`),
  CONSTRAINT `fk_ps_pay_link` FOREIGN KEY (`pay_link_id`, `owner_account_id`) REFERENCES `pay_link` (`id`, `owner_account_id`),
  CONSTRAINT `fk_ps_payment` FOREIGN KEY (`payment_id`, `owner_account_id`) REFERENCES `payment` (`id`, `owner_account_id`),
  CONSTRAINT `fk_ps_user` FOREIGN KEY (`decided_by_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL,
  CONSTRAINT `ck_ps_amount` CHECK (`amount_paise` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `webhook_event` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `provider`    VARCHAR(20)     NOT NULL,
  `external_id` VARCHAR(100)    NOT NULL,
  `received_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_webhook_event` (`provider`, `external_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Guarded index for the cleanup job (decided submissions that still hold a screenshot).
SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'payment_submission' AND index_name = 'idx_ps_cleanup') = 0,
  'ALTER TABLE `payment_submission` ADD KEY `idx_ps_cleanup` (`status`, `decided_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
