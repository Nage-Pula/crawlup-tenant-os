-- Brick TB: tenant password login, tenant self edit, and an amount on the pay link. Safe to run more than once. MySQL 8.4 and MariaDB 10.6 safe.
--
--   tenant.app_password_shared   1 while the tenant still signs in with the password the owner shared (the hash itself lives in user.password_hash,
--                                the plain password is never stored). 0 once the tenant chose their own, or when no password was made.
--   tenant.self_edit_allowed     the owner's per tenant choice: may this tenant edit their own details (only counts while the account switch is on).
--   owner_account.allow_tenant_edit   the account level switch, owner only, default off.
--   pay_link.amount_paise        the amount the owner asked for when making the link (integer paise). NULL means: show the current due.

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'app_password_shared') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `app_password_shared` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'tenant' AND column_name = 'self_edit_allowed') = 0,
  'ALTER TABLE `tenant` ADD COLUMN `self_edit_allowed` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'owner_account' AND column_name = 'allow_tenant_edit') = 0,
  'ALTER TABLE `owner_account` ADD COLUMN `allow_tenant_edit` TINYINT(1) NOT NULL DEFAULT 0', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'pay_link' AND column_name = 'amount_paise') = 0,
  'ALTER TABLE `pay_link` ADD COLUMN `amount_paise` BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
