-- Brick POL1. Safe to run more than once.
--   owner_account.plan   gets 'enterprise' (no unit limit unless limits_json sets one).
--   tenancy              remembers the opening balance it was created with (opening_deposit_paise, opening_due_paise) and when it was applied
--                        to the ledger (opening_applied_at). A tenancy with an amount and no applied time is "opening pending": the owner can
--                        retry it, and applying it again never makes a second entry.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'plan' AND column_type LIKE '%enterprise%') = 0,
  'ALTER TABLE `owner_account` MODIFY `plan` ENUM(''free'',''trial'',''pro'',''enterprise'') NOT NULL DEFAULT ''trial''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'opening_deposit_paise') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `opening_deposit_paise` BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'opening_due_paise') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `opening_due_paise` BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'opening_applied_at') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `opening_applied_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
