-- 0047: WhatsApp gateway. An account connects its own WhatsApp Business numbers, makes API keys and reads delivery reports.
--   whatsapp_connected_account  one row per connected phone number. The access token is AES-256-GCM encrypted (APP_ENCRYPTION_KEY) and cleared on disconnect.
--   whatsapp_api_key            only the SHA-256 of a key is stored; the key itself is shown once.
--   whatsapp_message_log        one row per message sent through the gateway; the Meta webhook moves its status forward.
CREATE TABLE IF NOT EXISTS `whatsapp_connected_account` (
  `id`                     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`              CHAR(36)        NOT NULL,
  `account_id`             BIGINT UNSIGNED NOT NULL,
  `business_name`          VARCHAR(120)    NOT NULL,
  `waba_id`                VARCHAR(32)     NOT NULL,
  `phone_number_id`        VARCHAR(32)     NOT NULL,
  `display_phone_number`   VARCHAR(32)     NULL,
  `access_token_encrypted` TEXT            NULL,
  `quality_rating`         VARCHAR(20)     NULL,
  `messaging_limit_tier`   VARCHAR(40)     NULL,
  `status`                 ENUM('connected','pending','disconnected') NOT NULL DEFAULT 'pending',
  `is_default`             TINYINT(1)      NOT NULL DEFAULT 0,
  `webhook_subscribed`     TINYINT(1)      NOT NULL DEFAULT 0,
  `connected_at`           DATETIME        NULL,
  `created_at`             DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wa_connected_public_id` (`public_id`),
  UNIQUE KEY `uq_wa_connected_phone` (`phone_number_id`),
  KEY `idx_wa_connected_account` (`account_id`, `id`),
  CONSTRAINT `fk_wa_connected_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `whatsapp_api_key` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`    CHAR(36)        NOT NULL,
  `account_id`   BIGINT UNSIGNED NOT NULL,
  `label`        VARCHAR(80)     NOT NULL,
  `key_prefix`   VARCHAR(20)     NOT NULL,
  `key_hash`     CHAR(64)        NOT NULL,
  `is_active`    TINYINT(1)      NOT NULL DEFAULT 1,
  `last_used_at` DATETIME        NULL,
  `created_at`   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wa_api_key_public_id` (`public_id`),
  UNIQUE KEY `uq_wa_api_key_hash` (`key_hash`),
  KEY `idx_wa_api_key_account` (`account_id`, `id`),
  CONSTRAINT `fk_wa_api_key_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `whatsapp_message_log` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `account_id`      BIGINT UNSIGNED NOT NULL,
  `source`          ENUM('api','app') NOT NULL DEFAULT 'api',
  `wamid`           VARCHAR(191)    NULL,
  `recipient_phone` VARCHAR(20)     NOT NULL,
  `message_type`    VARCHAR(12)     NOT NULL,
  `template_name`   VARCHAR(512)    NULL,
  `category`        VARCHAR(30)     NULL,
  `status`          ENUM('queued','sent','delivered','read','failed') NOT NULL DEFAULT 'queued',
  `error_code`      VARCHAR(20)     NULL,
  `error_reason`    VARCHAR(255)    NULL,
  `created_at`      DATETIME        NOT NULL,
  `sent_at`         DATETIME        NULL,
  `delivered_at`    DATETIME        NULL,
  `read_at`         DATETIME        NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wa_message_public_id` (`public_id`),
  UNIQUE KEY `uq_wa_message_wamid` (`wamid`),
  KEY `idx_wa_message_account` (`account_id`, `id`),
  KEY `idx_wa_message_account_created` (`account_id`, `created_at`),
  CONSTRAINT `fk_wa_message_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
