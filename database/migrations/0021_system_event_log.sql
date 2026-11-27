-- In app system and error log (Settings, System Logs). Written by logSystemEvent(), never blocks a request.
-- owner_account_id is NULL for events that belong to nobody yet (a failed sign in). Those rows are never shown to an owner.
-- Safe to run more than once. Timestamps are UTC.

CREATE TABLE IF NOT EXISTS `system_event_log` (
  `id`               BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)         NOT NULL,
  `owner_account_id` BIGINT UNSIGNED  NULL,
  `level`            ENUM('info','warn','error','critical') NOT NULL DEFAULT 'info',
  `source`           ENUM('api','auth','ocr','whatsapp','import','billing','system') NOT NULL DEFAULT 'api',
  `event_code`       VARCHAR(64)      NOT NULL,
  `message`          VARCHAR(500)     NOT NULL,
  `http_method`      VARCHAR(10)      NULL,
  `route_path`       VARCHAR(255)     NULL,
  `status_code`      SMALLINT UNSIGNED NULL,
  `duration_ms`      INT UNSIGNED     NULL,
  `metadata_json`    JSON             NULL,
  `request_id`       CHAR(36)         NULL,
  `created_at`       DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_system_event_public_id` (`public_id`),
  KEY `idx_system_event_owner_created` (`owner_account_id`, `created_at`),
  KEY `idx_system_event_level_created` (`level`, `created_at`),
  CONSTRAINT `fk_system_event_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
