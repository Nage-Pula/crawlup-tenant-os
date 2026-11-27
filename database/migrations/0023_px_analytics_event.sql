-- In house product analytics (PX): one row per tracked event. Raw rows are pruned after 180 days by the px_cleanup job.
-- meta_json holds sanitized, non personal metadata only. Safe to run more than once. Timestamps are UTC.

CREATE TABLE IF NOT EXISTS `px_analytics_event` (
  `id`               BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED  NOT NULL,
  `user_id`          BIGINT UNSIGNED  NULL,
  `session_id`       VARCHAR(64)      NOT NULL,
  `event_type`       ENUM('page_view','feature_used','onboarding_step','cta_click') NOT NULL,
  `feature_key`      VARCHAR(80)      NOT NULL,
  `page_path`        VARCHAR(255)     NULL,
  `duration_sec`     INT UNSIGNED     NOT NULL DEFAULT 0,
  `meta_json`        JSON             NULL,
  `created_at`       DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_px_event_owner_created` (`owner_account_id`, `created_at`),
  KEY `idx_px_event_feature_created` (`feature_key`, `created_at`),
  CONSTRAINT `fk_px_event_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
