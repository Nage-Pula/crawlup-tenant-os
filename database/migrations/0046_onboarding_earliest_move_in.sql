-- 0046: the host picks how far back a move in date may go on the onboarding form (existing tenants fill it too).
--   onboarding_form.earliest_move_in   DATE NULL. NULL means any past date (from 2000).
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'onboarding_form' AND column_name = 'earliest_move_in') = 0,
  'ALTER TABLE `onboarding_form` ADD COLUMN `earliest_move_in` DATE NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
