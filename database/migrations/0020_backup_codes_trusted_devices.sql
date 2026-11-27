-- Brick R2: authenticator recovery codes and "trust this device for 30 days". Safe to run more than once.
--
--   user_backup_code   8 single use recovery codes per user. Only a bcrypt hash is stored, never the code. used_at is set when one is spent.
--   trusted_device     a browser that finished the authenticator step and was marked trusted. Only the SHA-256 of the cookie token is
--                      stored. A row stops working at expires_at (UTC) and is deleted by "Log out of all trusted devices".

CREATE TABLE IF NOT EXISTS `user_backup_code` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NOT NULL,
  `code_hash`  VARCHAR(100)    NOT NULL,
  `used_at`    DATETIME        NULL,
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_user_backup_code_user` (`user_id`, `used_at`),
  CONSTRAINT `fk_user_backup_code_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `trusted_device` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`           BIGINT UNSIGNED NOT NULL,
  `device_token_hash` CHAR(64)        NOT NULL,
  `user_agent`        VARCHAR(255)    NULL,
  `ip_address`        VARCHAR(45)     NULL,
  `expires_at`        DATETIME        NOT NULL,
  `created_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_trusted_device_user_token` (`user_id`, `device_token_hash`),
  KEY `idx_trusted_device_hash` (`device_token_hash`),
  KEY `idx_trusted_device_expires` (`expires_at`),
  CONSTRAINT `fk_trusted_device_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
