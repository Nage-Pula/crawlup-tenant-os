-- Runtime settings vault (Super Admin, Platform > Settings). One row per setting that used to live in .env.
-- value_encrypted is AES-256-GCM ("v1:iv:tag:ciphertext", base64) for EVERY row; is_secret only decides whether the UI masks it.
-- A row that does not exist means: fall back to the .env value (if any), then to the built in default. Safe to run more than once.

CREATE TABLE IF NOT EXISTS `system_runtime_setting` (
  `id`                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `setting_key`         VARCHAR(64)     NOT NULL,
  `category`            VARCHAR(32)     NOT NULL,
  `is_secret`           TINYINT(1)      NOT NULL DEFAULT 0,
  `value_encrypted`     TEXT            NOT NULL,
  `description`         VARCHAR(255)    NULL,
  `updated_by_admin_id` BIGINT UNSIGNED NULL,
  `updated_at`          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_runtime_setting_key` (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
