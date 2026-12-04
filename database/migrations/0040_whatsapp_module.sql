-- Sprint 3, part 2: the WhatsApp hub (/whatsapp). Idempotent, MariaDB 10.6 and MySQL 8 safe. Every table has a public_id and is keyed by account_id;
-- all three are removed when the account is deleted from the platform (accountPurge.service.js).
--   whatsapp_custom_template   a host's reusable message with {{variable}} chips. mode free_form works inside the 24 hour window; mode meta is also
--                              submitted to Meta (meta_status PENDING, APPROVED, REJECTED) so it can reach tenants outside the window.
--   whatsapp_broadcast_log     one row per send: who it was aimed at, the counts, the estimated cost and a masked per recipient result list.
--   whatsapp_bot_custom_item   a host's own info row for the tenant bot (WiFi, food timings, house rules...), for the whole account, one property or one room.

CREATE TABLE IF NOT EXISTS `whatsapp_custom_template` (
  `id`                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`            CHAR(36)        NOT NULL,
  `account_id`           BIGINT UNSIGNED NOT NULL,
  `name`                 VARCHAR(80)     NOT NULL,
  `mode`                 ENUM('free_form','meta') NOT NULL DEFAULT 'free_form',
  `category`             ENUM('UTILITY','MARKETING') NOT NULL DEFAULT 'UTILITY',
  `language`             VARCHAR(10)     NOT NULL DEFAULT 'en',
  `body`                 VARCHAR(1024)   NOT NULL,
  `meta_template_name`   VARCHAR(512)    NULL,
  `meta_variables`       VARCHAR(255)    NULL,
  `meta_status`          ENUM('NONE','PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'NONE',
  `meta_template_id`     VARCHAR(64)     NULL,
  `meta_reason`          VARCHAR(255)    NULL,
  `meta_synced_at`       DATETIME        NULL,
  `created_at`           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`           DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wa_custom_template_public_id` (`public_id`),
  KEY `idx_wa_custom_template_account` (`account_id`, `id`),
  CONSTRAINT `fk_wa_custom_template_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `whatsapp_broadcast_log` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `account_id`       BIGINT UNSIGNED NOT NULL,
  `template_id`      BIGINT UNSIGNED NULL,
  `label`            VARCHAR(120)    NOT NULL,
  `body_preview`     VARCHAR(400)    NOT NULL,
  `audience_json`    JSON            NULL,
  `recipients_total` INT UNSIGNED     NOT NULL DEFAULT 0,
  `sent_free`        INT UNSIGNED     NOT NULL DEFAULT 0,
  `sent_template`    INT UNSIGNED     NOT NULL DEFAULT 0,
  `not_reached`      INT UNSIGNED     NOT NULL DEFAULT 0,
  `est_cost_paise`   INT UNSIGNED     NOT NULL DEFAULT 0,
  `results_json`     JSON            NULL,
  `created_by`       CHAR(36)        NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wa_broadcast_log_public_id` (`public_id`),
  KEY `idx_wa_broadcast_log_account` (`account_id`, `id`),
  CONSTRAINT `fk_wa_broadcast_log_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wa_broadcast_log_template` FOREIGN KEY (`template_id`) REFERENCES `whatsapp_custom_template` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `whatsapp_bot_custom_item` (
  `id`          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`   CHAR(36)        NOT NULL,
  `account_id`  BIGINT UNSIGNED NOT NULL,
  `property_id` BIGINT UNSIGNED NULL,
  `room_id`     BIGINT UNSIGNED NULL,
  `kind`        VARCHAR(16)     NOT NULL DEFAULT 'custom',
  `title`       VARCHAR(24)     NOT NULL,
  `body`        VARCHAR(1000)   NOT NULL,
  `placement`   ENUM('more','main') NOT NULL DEFAULT 'more',
  `sort_order`  INT             NOT NULL DEFAULT 0,
  `is_active`   TINYINT(1)      NOT NULL DEFAULT 1,
  `created_at`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wa_bot_item_public_id` (`public_id`),
  KEY `idx_wa_bot_item_account` (`account_id`, `is_active`, `sort_order`),
  CONSTRAINT `fk_wa_bot_item_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wa_bot_item_property` FOREIGN KEY (`property_id`) REFERENCES `property` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wa_bot_item_room` FOREIGN KEY (`room_id`) REFERENCES `room` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
