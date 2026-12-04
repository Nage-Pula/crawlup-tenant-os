-- Automatic rent reminders, configured by the host. Idempotent, MariaDB 10.6 and MySQL 8 safe (no ADD COLUMN IF NOT EXISTS).
--   owner_account.reminder_enabled      1 = the hourly reminder job sends reminders for this account
--   owner_account.reminder_pre_days     days before the due date for the 1st, 2nd and 3rd reminder, comma separated, largest first ("3,1"); empty = none
--   owner_account.reminder_due_count    how many messages go out in the 72 hours that start on the due date (0 to 6)
--   owner_account.reminder_after_daily  1 = after those 72 hours, one reminder a day until it is paid
--   rent_reminder_slot                  one row per tenancy, due date and slot (the idempotency record of the schedule), and when the tenant wrote back.
--                                       No phone number, name or message text is stored.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'reminder_enabled') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `reminder_enabled` TINYINT(1) NOT NULL DEFAULT 1', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'reminder_pre_days') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `reminder_pre_days` VARCHAR(20) NOT NULL DEFAULT ''3,1''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'reminder_due_count') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `reminder_due_count` TINYINT UNSIGNED NOT NULL DEFAULT 4', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'reminder_after_daily') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `reminder_after_daily` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `rent_reminder_slot` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `due_date`         DATE            NOT NULL,
  `slot_key`         VARCHAR(24)     NOT NULL,
  `status`           VARCHAR(12)     NOT NULL,
  `mode`             VARCHAR(12)     NULL,
  `sent_at`          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `replied_at`       DATETIME        NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rent_reminder_slot` (`tenancy_id`, `due_date`, `slot_key`),
  KEY `idx_rent_reminder_slot_recent` (`tenancy_id`, `sent_at`),
  KEY `idx_rent_reminder_slot_owner` (`owner_account_id`),
  CONSTRAINT `fk_rent_reminder_slot_owner`   FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rent_reminder_slot_tenancy` FOREIGN KEY (`tenancy_id`)       REFERENCES `tenancy` (`id`)       ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
