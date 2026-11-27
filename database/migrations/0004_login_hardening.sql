-- Login hardening. Safe to run more than once.
-- 1. Login looks users up by phone first. The existing unique key starts with owner_account_id, so it cannot serve that lookup.
-- 2. Per phone password lockout state. All timestamps are UTC.

SET @idx_missing = (
  SELECT COUNT(*) = 0
    FROM information_schema.statistics
   WHERE table_schema = DATABASE()
     AND table_name = 'user'
     AND index_name = 'idx_user_phone'
);
SET @idx_sql = IF(@idx_missing, 'CREATE INDEX `idx_user_phone` ON `user` (`phone`)', 'SELECT 1');
PREPARE idx_stmt FROM @idx_sql;
EXECUTE idx_stmt;
DEALLOCATE PREPARE idx_stmt;

CREATE TABLE IF NOT EXISTS `login_throttle` (
  `phone`             VARCHAR(20)      NOT NULL,
  `failures`          INT UNSIGNED     NOT NULL DEFAULT 0,
  `window_started_at` DATETIME         NOT NULL,
  `locked_until`      DATETIME         NULL,
  `updated_at`        DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
