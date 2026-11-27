-- Brick OCR1: self hosted OCR. Safe to run more than once: every step checks information_schema first.
--
--   tenancy.agreement_text     the text read from an uploaded agreement or notice, with Aadhaar, PAN and licence numbers masked to the last 4
--                              BEFORE it is saved. agreement_text_at is when it was saved.
--   tenant.id_doc_key          a storage key for an ID picture, only when the owner chooses to keep one (nothing writes it in this brick: a scan
--                              of an ID stores nothing by itself). id_doc_kept_at is when it was kept, so it can be purged. ocr_used says the
--                              fields were prefilled by a scan (the owner still confirmed them).

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'agreement_text') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `agreement_text` MEDIUMTEXT NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenancy' AND column_name = 'agreement_text_at') = 0,
  'ALTER TABLE `tenancy` ADD COLUMN `agreement_text_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'id_doc_key') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `id_doc_key` VARCHAR(255) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'id_doc_kept_at') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `id_doc_kept_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'ocr_used') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `ocr_used` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
