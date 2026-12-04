-- Phase 5: the Room Bus. Idempotent, MariaDB 10.6 and MySQL 8 safe (no ADD COLUMN IF NOT EXISTS).
-- Membership is never stored: a room's live members are the tenants with an ACTIVE tenancy in it (tenancy.status = 'active'), plus the owner.
-- Move in grants access at once, move out takes it away at once, and the old rent ledger of a tenant is untouched (it lives on the tenancy).
--   room_asset           shared things of a room (key, water can, gas / wifi): who holds it and a short note. Seeded lazily on first use, owner can rename.
--   room_asset_event     compact hand-off history, the app keeps the latest 15 per asset.
--   room_member_status   a roommate's own coarse status (at room, at office, sleeping, away). Opt in: no row means "not shared". No location, no GPS.
--   room_post            the room feed: messages, asset hand-offs, shared bill posts, announcements, building megaphone posts and critical pings.
--   room_post_seen       read receipts, only used for critical pings and announcements ("3 of 4 seen").
--   owner_account.room_bus_critical_to_owner   when 1, a critical ping also goes to the owner's WhatsApp.
-- No rent, UTR or personal payment data is stored here. The shared electricity scoreboard is computed live from utility charges.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'room_bus_critical_to_owner') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `room_bus_critical_to_owner` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `room_asset` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `room_id`          BIGINT UNSIGNED NOT NULL,
  `kind`             ENUM('key','water','gas','other') NOT NULL DEFAULT 'other',
  `label`            VARCHAR(40)     NOT NULL,
  `icon`             VARCHAR(8)      NOT NULL DEFAULT '📦',
  `holder_tenant_id` BIGINT UNSIGNED NULL,
  `status_note`      VARCHAR(80)     NULL,
  `active`           TINYINT(1)      NOT NULL DEFAULT 1,
  `sort_order`       INT             NOT NULL DEFAULT 0,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_room_asset_public_id` (`public_id`),
  KEY `idx_room_asset_room` (`room_id`, `active`, `sort_order`),
  CONSTRAINT `fk_room_asset_owner`  FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_asset_room`   FOREIGN KEY (`room_id`) REFERENCES `room` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_asset_holder` FOREIGN KEY (`holder_tenant_id`) REFERENCES `tenant` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `room_asset_event` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `room_id`          BIGINT UNSIGNED NOT NULL,
  `asset_id`         BIGINT UNSIGNED NOT NULL,
  `holder_name`      VARCHAR(80)     NULL,
  `status_note`      VARCHAR(80)     NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_room_asset_event_asset` (`asset_id`, `id`),
  CONSTRAINT `fk_room_asset_event_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_asset_event_asset` FOREIGN KEY (`asset_id`) REFERENCES `room_asset` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `room_member_status` (
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `room_id`          BIGINT UNSIGNED NOT NULL,
  `tenant_id`        BIGINT UNSIGNED NOT NULL,
  `status`           ENUM('at_room','at_office','sleeping','away') NOT NULL,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`room_id`, `tenant_id`),
  KEY `idx_room_member_status_tenant` (`tenant_id`),
  CONSTRAINT `fk_room_member_status_owner`  FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_member_status_room`   FOREIGN KEY (`room_id`) REFERENCES `room` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_member_status_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenant` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `room_post` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `room_id`          BIGINT UNSIGNED NOT NULL,
  `kind`             ENUM('message','asset','bill','ticket','announce','broadcast','critical') NOT NULL,
  `author_role`      ENUM('tenant','owner','system') NOT NULL,
  `author_tenant_id` BIGINT UNSIGNED NULL,
  `author_name`      VARCHAR(80)     NULL,
  `body`             VARCHAR(500)    NOT NULL,
  `pinned`           TINYINT(1)      NOT NULL DEFAULT 0,
  `batch_id`         CHAR(36)        NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_room_post_public_id` (`public_id`),
  KEY `idx_room_post_room` (`room_id`, `id`),
  KEY `idx_room_post_critical_day` (`room_id`, `kind`, `created_at`),
  KEY `idx_room_post_batch` (`batch_id`),
  CONSTRAINT `fk_room_post_owner`  FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_post_room`   FOREIGN KEY (`room_id`) REFERENCES `room` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_post_author` FOREIGN KEY (`author_tenant_id`) REFERENCES `tenant` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `room_post_seen` (
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `post_id`          BIGINT UNSIGNED NOT NULL,
  `tenant_id`        BIGINT UNSIGNED NOT NULL,
  `seen_at`          DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`post_id`, `tenant_id`),
  KEY `idx_room_post_seen_tenant` (`tenant_id`),
  CONSTRAINT `fk_room_post_seen_owner`  FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_post_seen_post`   FOREIGN KEY (`post_id`) REFERENCES `room_post` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_post_seen_tenant` FOREIGN KEY (`tenant_id`) REFERENCES `tenant` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
