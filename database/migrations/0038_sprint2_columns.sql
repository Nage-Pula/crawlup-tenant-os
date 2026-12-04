-- Sprint 2. Idempotent, MariaDB 10.6 and MySQL 8 safe (no ADD COLUMN IF NOT EXISTS).
--   tenancy.last_reminded_at   when the host last sent the WhatsApp rent reminder from the Rent screen (shown as "Last notified" and kept over a refresh).
--   tenant.login_link_sent_at  when the host last sent this tenant the app login link on WhatsApp.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'last_reminded_at') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `last_reminded_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'login_link_sent_at') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `login_link_sent_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
