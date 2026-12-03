-- Auth redesign: password first login, Google account, phone verification, forgot password, platform admin password + OTP, and subscription
-- scoped logs. Safe to run more than once. Timestamps are UTC. MySQL 8.4 and MariaDB 10.6 safe (no RANDOM_BYTES, ids are made by Node).
--
--   user.google_sub         the Google subject id (the "sub" of a verified Google ID token). Never the email: a Google email alone never grants access.
--   user.google_email       the email Google reported, shown in Integrations only.
--   user.phone_verified_at  when the phone was verified at sign up (WhatsApp code or authenticator). NULL for people an owner or admin added.
--   user.signup_pending     1 while a self sign up (or a renter invited to the app) has not finished phone verification, Google link and password.
--                           A pending person cannot sign in. Everybody who exists today is 0, so nobody is locked out.
--   user.whatsapp_status    unknown / ok (a code was delivered) / unavailable (Meta said the number is not on WhatsApp). Decides forgot password.
--   auth_otp_code.purpose   gains reset_password, second_factor and admin_login (the WhatsApp code of each flow stays separate).
--   platform_admin.phone    where the admin OTP is sent. totp_secret becomes optional: the platform admin no longer uses an authenticator app.
--   system_event_log        gains tenant_id, user_id and property_id so the platform can filter logs per subscription, tenant, host and property.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'google_sub') = 0,
  'ALTER TABLE `user` ADD COLUMN `google_sub` VARCHAR(64) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'google_email') = 0,
  'ALTER TABLE `user` ADD COLUMN `google_email` VARCHAR(190) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'google_linked_at') = 0,
  'ALTER TABLE `user` ADD COLUMN `google_linked_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'phone_verified_at') = 0,
  'ALTER TABLE `user` ADD COLUMN `phone_verified_at` DATETIME NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'whatsapp_status') = 0,
  "ALTER TABLE `user` ADD COLUMN `whatsapp_status` ENUM('unknown','ok','unavailable') NOT NULL DEFAULT 'unknown'", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'user' AND index_name = 'uq_user_account_google') = 0,
  'ALTER TABLE `user` ADD UNIQUE KEY `uq_user_account_google` (`owner_account_id`, `google_sub`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'user' AND index_name = 'idx_user_google_sub') = 0,
  'ALTER TABLE `user` ADD KEY `idx_user_google_sub` (`google_sub`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'user' AND column_name = 'signup_pending') = 0,
  'ALTER TABLE `user` ADD COLUMN `signup_pending` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- A second factor is now an opt in. A confirmed authenticator was already a second factor, so it stays one. A tenant signs in with a password only
-- (the tenant app switch used to set whatsapp_otp, which no longer means anything for a renter).
UPDATE `user` SET `two_factor_method` = 'totp' WHERE `role` <> 'tenant' AND `totp_confirmed_at` IS NOT NULL AND `two_factor_method` IS NULL;
UPDATE `user` SET `two_factor_method` = NULL WHERE `role` = 'tenant' AND `two_factor_method` IS NOT NULL;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'auth_otp_code' AND column_name = 'purpose' AND column_type LIKE '%admin_login%') = 0,
  "ALTER TABLE `auth_otp_code` MODIFY COLUMN `purpose` ENUM('login','register','verify_phone','reset_password','second_factor','admin_login') NOT NULL DEFAULT 'login'", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'platform_admin' AND column_name = 'phone') = 0,
  'ALTER TABLE `platform_admin` ADD COLUMN `phone` VARCHAR(20) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'platform_admin' AND column_name = 'totp_secret' AND is_nullable = 'NO') > 0,
  'ALTER TABLE `platform_admin` MODIFY COLUMN `totp_secret` VARCHAR(255) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND column_name = 'tenant_id') = 0,
  'ALTER TABLE `system_event_log` ADD COLUMN `tenant_id` BIGINT UNSIGNED NULL AFTER `owner_account_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND column_name = 'user_id') = 0,
  'ALTER TABLE `system_event_log` ADD COLUMN `user_id` BIGINT UNSIGNED NULL AFTER `tenant_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND column_name = 'property_id') = 0,
  'ALTER TABLE `system_event_log` ADD COLUMN `property_id` BIGINT UNSIGNED NULL AFTER `user_id`', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND index_name = 'idx_system_event_created') = 0,
  'ALTER TABLE `system_event_log` ADD KEY `idx_system_event_created` (`created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND index_name = 'idx_system_event_tenant') = 0,
  'ALTER TABLE `system_event_log` ADD KEY `idx_system_event_tenant` (`tenant_id`, `created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND index_name = 'idx_system_event_user') = 0,
  'ALTER TABLE `system_event_log` ADD KEY `idx_system_event_user` (`user_id`, `created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND index_name = 'idx_system_event_property') = 0,
  'ALTER TABLE `system_event_log` ADD KEY `idx_system_event_property` (`property_id`, `created_at`)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- The platform admin OTP flow also needs the source 'platform' for its own log lines.
SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'system_event_log' AND column_name = 'source' AND column_type LIKE '%platform%') = 0,
  "ALTER TABLE `system_event_log` MODIFY COLUMN `source` ENUM('api','auth','ocr','whatsapp','import','billing','system','platform') NOT NULL DEFAULT 'api'", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
