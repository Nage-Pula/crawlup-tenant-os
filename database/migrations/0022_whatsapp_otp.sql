-- WhatsApp OTP as a second way to sign in, next to the authenticator app. Safe to run more than once. Timestamps are UTC.
--
--   auth_otp_code        one row per code sent. Only an HMAC-SHA256 (with a server pepper) of the code is stored. used_at is set when the
--                        code is spent or locked out (5 wrong tries). user_id is NULL when the phone had no single eligible account,
--                        so an unknown phone behaves like a known one (same answer, same rate limit).
--   user.two_factor_method  NULL = not chosen (the authenticator app if set up, else the old behaviour). 'whatsapp_otp', 'totp' or 'both'.

CREATE TABLE IF NOT EXISTS `auth_otp_code` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`    BIGINT UNSIGNED NULL,
  `phone_e164` VARCHAR(20)     NOT NULL,
  `purpose`    ENUM('login','register','verify_phone') NOT NULL DEFAULT 'login',
  `code_hash`  VARCHAR(128)    NOT NULL,
  `attempts`   TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `expires_at` DATETIME        NOT NULL,
  `used_at`    DATETIME        NULL,
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_auth_otp_phone_purpose_created` (`phone_e164`, `purpose`, `created_at`),
  CONSTRAINT `fk_auth_otp_user` FOREIGN KEY (`user_id`) REFERENCES `user` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'two_factor_method') = 0,
  "ALTER TABLE `user` ADD COLUMN `two_factor_method` ENUM('whatsapp_otp','totp','both') NULL", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
