-- Sprint 2: the host notification bell. One row per event the owner should notice (a payment to verify, a ticket or tenant reply, an SLA breach,
-- a vacate notice, a critical @room alert). is_read is a plain toggle (read and unread both work). Safe to run more than once. MySQL 8.4 and MariaDB 10.6 safe.
-- No phone number or message text is stored beyond a short title and body written for the owner.

CREATE TABLE IF NOT EXISTS `owner_notification` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `account_id`       BIGINT UNSIGNED NOT NULL,
  `category`         VARCHAR(24)     NOT NULL,
  `title`            VARCHAR(160)    NOT NULL,
  `body`             VARCHAR(400)    NULL,
  `target_url`       VARCHAR(200)    NULL,
  `is_read`          TINYINT(1)      NOT NULL DEFAULT 0,
  `read_at`          DATETIME        NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_owner_notification_public_id` (`public_id`),
  KEY `idx_owner_notification_account` (`account_id`, `is_read`, `id`),
  CONSTRAINT `fk_owner_notification_account` FOREIGN KEY (`account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
