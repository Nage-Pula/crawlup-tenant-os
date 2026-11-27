-- OTP codes are stored hashed, are short lived, and are keyed by phone. All timestamps are UTC.
CREATE TABLE IF NOT EXISTS `otp_code` (
  `id`          BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `phone`       VARCHAR(20)      NOT NULL,
  `code_hash`   VARCHAR(191)     NOT NULL,
  `purpose`     ENUM('login')    NOT NULL DEFAULT 'login',
  `expires_at`  DATETIME         NOT NULL,
  `consumed_at` DATETIME         NULL,
  `attempts`    TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `created_at`  DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_otp_phone` (`phone`),
  KEY `idx_otp_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
