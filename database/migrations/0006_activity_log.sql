-- Permanent, owner visible record of important business actions. Append only: the application only ever inserts and reads.
-- Safe to run more than once. Timestamps are UTC. Money values inside `changes` stay in integer paise.
-- Deleting an owner account removes its log with it (CASCADE). Deleting a user keeps the rows and clears actor_user_id.

CREATE TABLE IF NOT EXISTS `activity_log` (
  `id`               BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)         NOT NULL,
  `owner_account_id` BIGINT UNSIGNED  NOT NULL,
  `actor_user_id`    BIGINT UNSIGNED  NULL,
  `actor_role`       VARCHAR(20)      NULL,
  `action`           VARCHAR(64)      NOT NULL,
  `entity_type`      VARCHAR(40)      NOT NULL,
  `entity_public_id` CHAR(36)         NULL,
  `summary`          VARCHAR(255)     NOT NULL,
  `changes`          JSON             NULL,
  `ip`               VARCHAR(45)      NULL,
  `user_agent`       VARCHAR(255)     NULL,
  `request_id`       CHAR(36)         NULL,
  `created_at`       DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_activity_log_public_id` (`public_id`),
  KEY `idx_activity_account_created` (`owner_account_id`, `created_at`),
  KEY `idx_activity_account_entity` (`owner_account_id`, `entity_type`, `entity_public_id`),
  KEY `idx_activity_account_action` (`owner_account_id`, `action`),
  CONSTRAINT `fk_activity_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_activity_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `user` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
