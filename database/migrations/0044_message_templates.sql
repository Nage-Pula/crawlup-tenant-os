-- Platform message templates (Platform > Message templates). Idempotent, MariaDB 10.6 and MySQL 8 safe.
--   message_template          one template of a hook (a place in the app that sends or shares WhatsApp content). Several can exist per hook,
--                             exactly one is_live. active_version_id is the version used when it is live.
--   message_template_version  one wording of it: body with {{chips}}, the chips in order of first use, the button label, the language and the
--                             Meta state (name, status, id, rejection reason). Editing an approved template makes a NEW version; Activate switches to it.
-- The hooks themselves (their variables, buttons, defaults) live in code: backend/src/modules/message_templates/hooks.js. No phone number or message sent
-- to a person is stored here, only the wording the platform admin wrote.

CREATE TABLE IF NOT EXISTS `message_template` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`         CHAR(36)        NOT NULL,
  `hook_key`          VARCHAR(40)     NOT NULL,
  `label`             VARCHAR(120)    NOT NULL,
  `is_live`           TINYINT(1)      NOT NULL DEFAULT 0,
  `active_version_id` BIGINT UNSIGNED NULL,
  `created_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_message_template_public_id` (`public_id`),
  KEY `idx_message_template_hook` (`hook_key`, `is_live`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `message_template_version` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `template_id`      BIGINT UNSIGNED NOT NULL,
  `version_no`       INT UNSIGNED    NOT NULL,
  `body`             VARCHAR(1100)   NOT NULL,
  `variables`        VARCHAR(400)    NOT NULL DEFAULT '',
  `button_text`      VARCHAR(40)     NULL,
  `language`         VARCHAR(10)     NOT NULL DEFAULT 'en',
  `meta_category`    VARCHAR(16)     NOT NULL DEFAULT 'UTILITY',
  `meta_name`        VARCHAR(512)    NULL,
  `meta_status`      VARCHAR(12)     NOT NULL DEFAULT 'NONE',
  `meta_template_id` VARCHAR(64)     NULL,
  `meta_reason`      VARCHAR(255)    NULL,
  `synced_at`        DATETIME        NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_message_template_version_public_id` (`public_id`),
  UNIQUE KEY `uq_message_template_version_no` (`template_id`, `version_no`),
  CONSTRAINT `fk_message_template_version_template` FOREIGN KEY (`template_id`) REFERENCES `message_template` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
