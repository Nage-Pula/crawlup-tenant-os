-- Ticket SLA engine on the tenant request inbox. Idempotent, MariaDB 10.6 and MySQL 8 safe (no ADD COLUMN IF NOT EXISTS).
--   tenant_request gets a human ticket code (TKT-1001), a summary (heading) and description (body below), a priority with its SLA clock,
--   and the notification bookkeeping (last_notified_at / notify_count for the SLA worker, two WhatsApp cooldown stamps).
--   The back and forth chat already lives in tenant_request_message (0026), so it is reused: in app messages cost nothing.
--   whatsapp_last_inbound keeps when each phone last wrote to the business number, which is the only thing that opens WhatsApp's free 24 hour window.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant_request' AND column_name = 'ticket_code') = 0,
  'ALTER TABLE `tenant_request` ADD COLUMN `ticket_code` VARCHAR(16) NULL AFTER `public_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant_request' AND column_name = 'summary') = 0,
  'ALTER TABLE `tenant_request` ADD COLUMN `summary` VARCHAR(120) NULL AFTER `type`, ADD COLUMN `description` VARCHAR(1000) NULL AFTER `summary`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant_request' AND column_name = 'priority') = 0,
  "ALTER TABLE `tenant_request` ADD COLUMN `priority` ENUM('P1','P2','P3') NOT NULL DEFAULT 'P2' AFTER `status`, ADD COLUMN `sla_due_at` DATETIME NULL AFTER `priority`, ADD COLUMN `sla_breached_at` DATETIME NULL AFTER `sla_due_at`, ADD COLUMN `last_notified_at` DATETIME NULL AFTER `sla_breached_at`, ADD COLUMN `notify_count` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `last_notified_at`, ADD COLUMN `last_tenant_wa_notified_at` DATETIME NULL AFTER `notify_count`, ADD COLUMN `last_host_wa_notified_at` DATETIME NULL AFTER `last_tenant_wa_notified_at`",
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- Existing rows: code from the id, summary from the first words of the body. Open ones get a fresh P2 clock and count as just notified,
-- so deploying this never fires a burst of "SLA breached" messages for old requests.
UPDATE `tenant_request` SET `ticket_code` = CONCAT('TKT-', 1000 + `id`) WHERE `ticket_code` IS NULL;
UPDATE `tenant_request` SET `summary` = LEFT(`body`, 120) WHERE `summary` IS NULL;
UPDATE `tenant_request` SET `sla_due_at` = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 6 HOUR), `last_notified_at` = UTC_TIMESTAMP()
 WHERE `sla_due_at` IS NULL AND `status` IN ('open','in_progress');

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'tenant_request' AND index_name = 'uq_tenant_request_ticket_code') = 0,
  'ALTER TABLE `tenant_request` ADD UNIQUE KEY `uq_tenant_request_ticket_code` (`ticket_code`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'tenant_request' AND index_name = 'idx_tenant_request_sla') = 0,
  'ALTER TABLE `tenant_request` ADD KEY `idx_tenant_request_sla` (`status`, `last_notified_at`, `id`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `whatsapp_last_inbound` (
  `phone`           VARCHAR(20) NOT NULL,
  `last_inbound_at` DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`phone`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
