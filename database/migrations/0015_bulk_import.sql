-- Brick IM1: bulk import. Safe to run more than once: every step checks information_schema first.
--
--   import_batch   one upload for one property. status draft, committing, committed, reversed or failed. No file is kept: the upload is
--                  parsed in memory and only its rows are stored (file_key stays NULL, it exists for a future storage backed upload).
--   import_row     one input row: raw and mapped values (never a full ID number), its status, messages and the public ids it created or matched.
--   tenant.external_ref   the owner's own reference for a tenant, unique per account when set, also a match key of the import.
--   rent_charge.kind      gets 'opening': money owed from before the app, dated the start date, shows in dues, never a receipt.
--   opening_entry  a deposit already held from before the app. depositState adds it, it is never a payment: no receipt number,
--                  never counted as collected.

CREATE TABLE IF NOT EXISTS `import_batch` (
  `id`                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`         CHAR(36)        NOT NULL,
  `owner_account_id`  BIGINT UNSIGNED NOT NULL,
  `property_id`       BIGINT UNSIGNED NOT NULL,
  `mode`              ENUM('contacts','full') NOT NULL,
  `original_filename` VARCHAR(255)    NOT NULL,
  `file_key`          VARCHAR(255)    NULL,
  `file_sha256`       CHAR(64)        NULL,
  `status`            ENUM('draft','committing','committed','reversed','failed') NOT NULL DEFAULT 'draft',
  `on_existing`       ENUM('skip','update_names') NOT NULL DEFAULT 'skip',
  `headers_json`      JSON            NULL,
  `mapping_json`      JSON            NULL,
  `total_rows`        INT UNSIGNED    NOT NULL DEFAULT 0,
  `valid_rows`        INT UNSIGNED    NOT NULL DEFAULT 0,
  `created_counts`    JSON            NULL,
  `created_by_user_id` BIGINT UNSIGNED NULL,
  `created_at`        DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `committed_at`      DATETIME        NULL,
  `reversed_at`       DATETIME        NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_import_batch_public_id` (`public_id`),
  UNIQUE KEY `uq_import_batch_id_owner` (`id`, `owner_account_id`),
  KEY `idx_import_batch_owner` (`owner_account_id`, `created_at`),
  KEY `idx_import_batch_dedupe` (`owner_account_id`, `property_id`, `file_sha256`, `status`),
  CONSTRAINT `fk_import_batch_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_import_batch_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `import_row` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `batch_id`      BIGINT UNSIGNED NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `row_number`    INT UNSIGNED    NOT NULL,
  `raw_json`      JSON            NOT NULL,
  `mapped_json`   JSON            NULL,
  `status`        ENUM('ok','warning','error','skipped','created') NOT NULL DEFAULT 'ok',
  `messages_json` JSON            NULL,
  `result_json`   JSON            NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_import_row_number` (`batch_id`, `row_number`),
  KEY `idx_import_row_status` (`batch_id`, `status`),
  CONSTRAINT `fk_import_row_batch` FOREIGN KEY (`batch_id`) REFERENCES `import_batch` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'external_ref') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `external_ref` VARCHAR(80) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'tenant' AND index_name = 'uq_tenant_account_external_ref') = 0,
  'ALTER TABLE `tenant` ADD UNIQUE KEY `uq_tenant_account_external_ref` (`owner_account_id`, `external_ref`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'rent_charge' AND column_name = 'kind' AND column_type LIKE '%opening%') = 0,
  'ALTER TABLE `rent_charge` MODIFY `kind` ENUM(''rent'',''extra'',''utility'',''opening'') NOT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `opening_entry` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`        CHAR(36)        NOT NULL,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `tenancy_id`       BIGINT UNSIGNED NOT NULL,
  `kind`             ENUM('deposit_held') NOT NULL,
  `amount_paise`     BIGINT UNSIGNED NOT NULL,
  `label`            VARCHAR(80)     NOT NULL DEFAULT 'Opening balance, before CrawlUP',
  `import_batch_id`  BIGINT UNSIGNED NULL,
  `created_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_opening_entry_public_id` (`public_id`),
  UNIQUE KEY `uq_opening_entry_tenancy_kind` (`tenancy_id`, `kind`),
  KEY `idx_opening_entry_owner` (`owner_account_id`),
  CONSTRAINT `fk_opening_entry_tenancy` FOREIGN KEY (`tenancy_id`, `owner_account_id`) REFERENCES `tenancy` (`id`, `owner_account_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The column mapping an owner chose, remembered per header row (a hash of the normalised headers), so the next file of the same shape maps itself.
CREATE TABLE IF NOT EXISTS `import_mapping_pref` (
  `id`               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `owner_account_id` BIGINT UNSIGNED NOT NULL,
  `header_key`       CHAR(64)        NOT NULL,
  `mapping_json`     JSON            NOT NULL,
  `updated_at`       DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_import_mapping_pref` (`owner_account_id`, `header_key`),
  CONSTRAINT `fk_import_mapping_pref_owner` FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
