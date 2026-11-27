INSERT INTO `owner_account` (`public_id`, `name`, `plan`, `status`, `payee_name`)
VALUES ('00000000-0000-0000-0000-000000000001', 'Demo Residency', 'trial', 'active', 'Demo Owner')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `updated_at` = CURRENT_TIMESTAMP;

SET @acc_id = (SELECT `id` FROM `owner_account`
               WHERE `public_id` = '00000000-0000-0000-0000-000000000001');

INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`)
VALUES ('00000000-0000-0000-0000-0000000000a1', @acc_id, 'owner', 'Demo Owner', '+910000000001', 'active')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `updated_at` = CURRENT_TIMESTAMP;

INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`)
VALUES ('00000000-0000-0000-0000-0000000000a3', @acc_id, 'owner', 'Nage', '+918142803436', 'active')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `updated_at` = CURRENT_TIMESTAMP;
