-- Rent reminder log (Brick B1). One row per tenancy per IST day: the daily job and the manual "Remind" button both write it, so the same
-- tenancy is not reminded twice on the same day by the job. reminded_on is the IST calendar day. status: sent | failed.
-- No phone number, name or message text is stored. MySQL 8.4 and MariaDB safe. Safe to run more than once.

CREATE TABLE IF NOT EXISTS `rent_reminder_log` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `reminded_on`      DATE            NOT NULL,
  `channel`          VARCHAR(16)     NOT NULL DEFAULT 'whatsapp',
  `status`           VARCHAR(16)     NOT NULL,
  `trigger_kind`     VARCHAR(16)     NOT NULL DEFAULT 'daily_job',
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_rent_reminder_tenancy_day` (`tenancy_id`, `reminded_on`),
  KEY `idx_rent_reminder_owner_day` (`owner_account_id`, `reminded_on`),
  CONSTRAINT `fk_rent_reminder_owner`   FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rent_reminder_tenancy` FOREIGN KEY (`tenancy_id`)       REFERENCES `tenancy` (`id`)       ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
