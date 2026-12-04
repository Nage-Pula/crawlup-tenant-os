-- Sprint 1 (WhatsApp Pay Dues button): a payment link made by the WhatsApp bot must not replace the link the owner shared, and the other way round.
-- Safe to run more than once. MySQL 8.4 and MariaDB 10.6 safe.
--
--   pay_link.source   'owner' (made in the host app, the default) or 'bot' (made when a tenant asked for dues on WhatsApp).
--   pay_link.active_key  was the tenancy id while a link is not revoked, so one active link per tenancy. It now also holds the source, so each tenancy can
--                        have one active owner link and one active bot link: tenancy_id * 2 for owner, tenancy_id * 2 + 1 for bot.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pay_link' AND column_name = 'source') = 0,
  "ALTER TABLE `pay_link` ADD COLUMN `source` ENUM('owner','bot') NOT NULL DEFAULT 'owner'", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Rebuild the one-active key only when it still has the old definition (no "source" in its expression).
SET @old = (SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pay_link' AND column_name = 'active_key' AND generation_expression NOT LIKE '%source%');

SET @sql = IF(@old > 0 AND (SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'pay_link' AND index_name = 'uq_pay_link_one_active') > 0,
  'ALTER TABLE `pay_link` DROP INDEX `uq_pay_link_one_active`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(@old > 0, 'ALTER TABLE `pay_link` DROP COLUMN `active_key`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF(@old > 0,
  "ALTER TABLE `pay_link` ADD COLUMN `active_key` BIGINT UNSIGNED GENERATED ALWAYS AS (IF(`revoked_at` IS NULL, `tenancy_id` * 2 + IF(`source` = 'bot', 1, 0), NULL)) STORED, ADD UNIQUE KEY `uq_pay_link_one_active` (`active_key`)",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
