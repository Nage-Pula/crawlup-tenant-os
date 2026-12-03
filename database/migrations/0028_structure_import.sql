-- Part 3: separate bulk imports for properties and for rooms. Safe to run more than once.
--
--   structure_import   one upload that creates properties (kind properties, property_id NULL) or the floors, rooms and beds of one property
--                      (kind rooms, property_id set). The parsed rows, the mapping and the per row outcome are kept as JSON (2000 rows at most).
--                      No file is stored. The tenant import (import_batch) is a separate flow and is not touched.

CREATE TABLE IF NOT EXISTS `structure_import` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`         CHAR(36)        NOT NULL,
  `owner_account_id`  BIGINT UNSIGNED NOT NULL,
  `kind`              ENUM('properties','rooms') NOT NULL,
  `property_id`       BIGINT UNSIGNED NULL,
  `original_filename` VARCHAR(255)    NOT NULL,
  `file_sha256`       CHAR(64)        NULL,
  `status`            ENUM('draft','committing','committed','failed') NOT NULL DEFAULT 'draft',
  `headers_json`      JSON            NOT NULL,
  `mapping_json`      JSON            NOT NULL,
  `rows_json`         LONGTEXT        NOT NULL,
  `results_json`      LONGTEXT        NULL,
  `counts_json`       JSON            NULL,
  `total_rows`        INT UNSIGNED    NOT NULL DEFAULT 0,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `committed_at`      DATETIME        NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_structure_import_public_id` (`public_id`),
  KEY `idx_structure_import_owner` (`owner_account_id`, `kind`, `id`),
  KEY `idx_structure_import_dedupe` (`owner_account_id`, `kind`, `property_id`, `file_sha256`, `status`),
  CONSTRAINT `fk_structure_import_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_structure_import_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
