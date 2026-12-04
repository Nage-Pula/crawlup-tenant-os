-- Phase 3 smart sub-meter: scan a meter photo, review the reading, bill the tenants of the room in one go. Safe to run more than once.
--   submeter_reading   one row per scan of a room's meter. It starts 'scanned' (photo kept, OCR reading and the previous reading filled in) and becomes
--                      'billed' once the owner posts the bill. A billed row points at the utility_bill the existing E1 machinery made (the charges
--                      on the tenants' ledgers are ordinary rent_charge rows of kind 'utility'), so reversing the bill there still works.
--                      Readings are whole units (kWh). Money is whole paise: rate_per_unit_paise and total_amount_paise.
--   Foreign keys: owner, property and room CASCADE (so deleting an account or a room leaves nothing behind); the bill is SET NULL so a bill can
--   be removed without this row blocking it.

CREATE TABLE IF NOT EXISTS `submeter_reading` (
  `id`                    BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`             CHAR(36)        NOT NULL,
  `owner_account_id`      BIGINT UNSIGNED NOT NULL,
  `property_id`           BIGINT UNSIGNED NOT NULL,
  `room_id`               BIGINT UNSIGNED NOT NULL,
  `period_ym`             CHAR(7)         NOT NULL,
  `status`                ENUM('scanned','billed') NOT NULL DEFAULT 'scanned',
  `ocr_reading`           INT UNSIGNED    NULL,
  `ocr_confidence`        DECIMAL(4,3)    NULL,
  `previous_reading`      INT UNSIGNED    NULL,
  `current_reading`       INT UNSIGNED    NULL,
  `units_consumed`        INT UNSIGNED    NULL,
  `rate_per_unit_paise`   BIGINT UNSIGNED NULL,
  `total_amount_paise`    BIGINT UNSIGNED NULL,
  `split_mode`            ENUM('equal','prorata') NULL,
  `photo_path`            VARCHAR(255)    NULL,
  `utility_bill_id`       BIGINT UNSIGNED NULL,
  `created_by_user_id`    BIGINT UNSIGNED NULL,
  `created_at`            DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `billed_at`             DATETIME        NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_submeter_reading_public_id` (`public_id`),
  KEY `idx_submeter_owner_room` (`owner_account_id`, `room_id`, `status`, `id`),
  KEY `idx_submeter_bill` (`utility_bill_id`),
  CONSTRAINT `fk_submeter_owner`    FOREIGN KEY (`owner_account_id`) REFERENCES `owner_account` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_submeter_property` FOREIGN KEY (`property_id`, `owner_account_id`) REFERENCES `property` (`id`, `owner_account_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_submeter_room`     FOREIGN KEY (`room_id`) REFERENCES `room` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_submeter_bill`     FOREIGN KEY (`utility_bill_id`) REFERENCES `utility_bill` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
