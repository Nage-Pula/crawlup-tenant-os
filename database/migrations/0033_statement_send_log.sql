-- Phase 4 monthly statement. Safe to run more than once.
--   statement_send_log  one row per owner account, statement month and trigger. The 1st of the month job writes trigger_kind 'monthly_job'; the unique
--                       key makes a second run (or a restart) never send the same month twice. A manual "Send on WhatsApp" writes 'manual' and is not
--                       limited by the key's month alone (the row is updated in place).
--   owner CASCADE: deleting an account removes its rows.

CREATE TABLE IF NOT EXISTS `statement_send_log` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `statement_ym`     CHAR(7)         NOT NULL,
  `trigger_kind`     ENUM('monthly_job','manual') NOT NULL,
  `channel`          ENUM('whatsapp') NOT NULL DEFAULT 'whatsapp',
  `status`           ENUM('sent','failed') NOT NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_statement_send` (`owner_account_id`, `statement_ym`, `trigger_kind`),
  CONSTRAINT `fk_statement_send_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
