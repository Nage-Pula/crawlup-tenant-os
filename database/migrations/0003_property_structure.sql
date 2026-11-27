-- bed.status is set manually here. From Brick 3 onward the occupied and vacant states
-- are driven by tenancy assignment. amenities uses the JSON type (works on MySQL 5.7
-- and MariaDB 10.2 and later).

CREATE TABLE IF NOT EXISTS `property` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `name`            VARCHAR(191)    NOT NULL,
  `type`            ENUM('pg','residential','hostel') NOT NULL DEFAULT 'residential',
  `gender_policy`   ENUM('male','female','coliving','family','any') NOT NULL DEFAULT 'any',
  `address_line`    VARCHAR(255)    NULL,
  `area`            VARCHAR(191)    NULL,
  `city`            VARCHAR(191)    NULL,
  `state`           VARCHAR(191)    NULL,
  `pincode`         VARCHAR(12)     NULL,
  `latitude`        DECIMAL(10,7)   NULL,
  `longitude`       DECIMAL(10,7)   NULL,
  `description`     TEXT            NULL,
  `amenities`       JSON            NULL,
  `status`          ENUM('active','inactive') NOT NULL DEFAULT 'active',
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_property_public_id` (`public_id`),
  KEY `idx_property_owner` (`owner_account_id`),
  CONSTRAINT `fk_property_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `building` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`     BIGINT UNSIGNED NOT NULL,
  `name`            VARCHAR(191)    NOT NULL,
  `is_default`      TINYINT(1)      NOT NULL DEFAULT 0,
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_building_public_id` (`public_id`),
  UNIQUE KEY `uq_building_property_name` (`property_id`,`name`),
  KEY `idx_building_owner` (`owner_account_id`),
  KEY `idx_building_property` (`property_id`),
  CONSTRAINT `fk_building_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_building_property` FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `floor` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `building_id`     BIGINT UNSIGNED NOT NULL,
  `label`           VARCHAR(191)    NOT NULL,
  `sort_order`      INT             NOT NULL DEFAULT 0,
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_floor_public_id` (`public_id`),
  UNIQUE KEY `uq_floor_building_label` (`building_id`,`label`),
  KEY `idx_floor_owner` (`owner_account_id`),
  KEY `idx_floor_building` (`building_id`),
  CONSTRAINT `fk_floor_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_floor_building` FOREIGN KEY (`building_id`) REFERENCES `building`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `meter_group` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `property_id`     BIGINT UNSIGNED NOT NULL,
  `name`            VARCHAR(191)    NOT NULL,
  `meter_number`    VARCHAR(100)    NULL,
  `split_method`    ENUM('equal','occupancy_weighted','sub_meter') NOT NULL DEFAULT 'equal',
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_meter_group_public_id` (`public_id`),
  UNIQUE KEY `uq_meter_group_property_name` (`property_id`,`name`),
  KEY `idx_meter_group_owner` (`owner_account_id`),
  KEY `idx_meter_group_property` (`property_id`),
  CONSTRAINT `fk_meter_group_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_meter_group_property` FOREIGN KEY (`property_id`) REFERENCES `property`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `room` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `floor_id`        BIGINT UNSIGNED NOT NULL,
  `meter_group_id`  BIGINT UNSIGNED NULL,
  `name`            VARCHAR(191)    NOT NULL,
  `sharing_type`    ENUM('single','double','triple','four','custom') NOT NULL DEFAULT 'single',
  `capacity`        INT UNSIGNED    NOT NULL DEFAULT 1,
  `base_rent_paise` BIGINT UNSIGNED NOT NULL DEFAULT 0,
  `status`          ENUM('active','inactive') NOT NULL DEFAULT 'active',
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_room_public_id` (`public_id`),
  UNIQUE KEY `uq_room_floor_name` (`floor_id`,`name`),
  KEY `idx_room_owner` (`owner_account_id`),
  KEY `idx_room_floor` (`floor_id`),
  KEY `idx_room_meter_group` (`meter_group_id`),
  CONSTRAINT `fk_room_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_floor` FOREIGN KEY (`floor_id`) REFERENCES `floor`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_room_meter_group` FOREIGN KEY (`meter_group_id`) REFERENCES `meter_group`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `bed` (
  `id`              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`       CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `room_id`         BIGINT UNSIGNED NOT NULL,
  `label`           VARCHAR(50)     NOT NULL,
  `status`          ENUM('vacant','occupied','reserved') NOT NULL DEFAULT 'vacant',
  `created_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`      DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_bed_public_id` (`public_id`),
  UNIQUE KEY `uq_bed_room_label` (`room_id`,`label`),
  KEY `idx_bed_owner` (`owner_account_id`),
  KEY `idx_bed_room` (`room_id`),
  CONSTRAINT `fk_bed_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bed_room` FOREIGN KEY (`room_id`) REFERENCES `room`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
