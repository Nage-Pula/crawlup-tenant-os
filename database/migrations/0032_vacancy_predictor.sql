-- Phase 2 vacancy and notice period predictor. Safe to run more than once.
--   vacate_notice.status   gains 'confirmed' (the owner agreed the date) and 'relisted' (the bed is being advertised again). 'acknowledged' stays.
--   vacate_notice.channel  gains 'manual' (the owner entered the notice, as opposed to the tenant sending it on WhatsApp).
--   vacate_notice.updated_at  when the owner last changed it.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'vacate_notice' AND column_name = 'status' AND column_type LIKE '%relisted%') = 0,
  'ALTER TABLE `vacate_notice` MODIFY `status` ENUM(''open'',''acknowledged'',''cancelled'',''confirmed'',''relisted'') NOT NULL DEFAULT ''open''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'vacate_notice' AND column_name = 'channel' AND column_type LIKE '%manual%') = 0,
  'ALTER TABLE `vacate_notice` MODIFY `channel` ENUM(''whatsapp'',''manual'') NOT NULL DEFAULT ''whatsapp''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'vacate_notice' AND column_name = 'updated_at') = 0,
  'ALTER TABLE `vacate_notice` ADD COLUMN `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
