SET @acc_id = (SELECT `id` FROM `owner_account`
               WHERE `public_id` = '00000000-0000-0000-0000-000000000001');

INSERT INTO `user` (`public_id`, `owner_account_id`, `role`, `name`, `phone`, `status`)
VALUES ('00000000-0000-0000-0000-0000000000a2', @acc_id, 'tenant', 'Demo Tenant', '+910000000002', 'active')
ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `updated_at` = CURRENT_TIMESTAMP;
