-- Records when a user's password last changed (UTC). Tokens issued before this moment are refused.
-- NULL means the password never changed since this column was added, so existing tokens stay valid. Safe to run more than once.

SET @col_missing = (
  SELECT COUNT(*) = 0
    FROM information_schema.columns
   WHERE table_schema = DATABASE()
     AND table_name = 'user'
     AND column_name = 'password_changed_at'
);
SET @col_sql = IF(@col_missing, 'ALTER TABLE `user` ADD COLUMN `password_changed_at` DATETIME NULL AFTER `password_hash`', 'SELECT 1');
PREPARE col_stmt FROM @col_sql;
EXECUTE col_stmt;
DEALLOCATE PREPARE col_stmt;
