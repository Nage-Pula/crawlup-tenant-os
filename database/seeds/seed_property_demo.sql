SET @acc_id = (SELECT `id` FROM `owner_account` WHERE `public_id`='00000000-0000-0000-0000-000000000001');

INSERT INTO `property` (`public_id`,`owner_account_id`,`name`,`type`,`gender_policy`,`area`,`city`,`state`)
VALUES ('00000000-0000-0000-0000-0000000000b1', @acc_id, 'Demo Residency PG', 'pg', 'any', 'Kukatpally', 'Hyderabad', 'Telangana')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `type`=VALUES(`type`), `updated_at`=CURRENT_TIMESTAMP;
SET @prop_id = (SELECT `id` FROM `property` WHERE `public_id`='00000000-0000-0000-0000-0000000000b1');

INSERT INTO `building` (`public_id`,`owner_account_id`,`property_id`,`name`,`is_default`)
VALUES ('00000000-0000-0000-0000-0000000000c1', @acc_id, @prop_id, 'Main Building', 1)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `updated_at`=CURRENT_TIMESTAMP;
SET @bld_id = (SELECT `id` FROM `building` WHERE `public_id`='00000000-0000-0000-0000-0000000000c1');

INSERT INTO `floor` (`public_id`,`owner_account_id`,`building_id`,`label`,`sort_order`)
VALUES ('00000000-0000-0000-0000-0000000000d1', @acc_id, @bld_id, 'Floor I', 1)
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
SET @flr_id = (SELECT `id` FROM `floor` WHERE `public_id`='00000000-0000-0000-0000-0000000000d1');

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`)
VALUES ('00000000-0000-0000-0000-0000000000e1', @acc_id, @flr_id, '101', 'double', 2, 900000)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `updated_at`=CURRENT_TIMESTAMP;
SET @room_id = (SELECT `id` FROM `room` WHERE `public_id`='00000000-0000-0000-0000-0000000000e1');

INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f1', @acc_id, @room_id, 'A', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f2', @acc_id, @room_id, 'B', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;

-- One config row per property (GST off for a PG).
INSERT INTO `property_config` (`public_id`,`owner_account_id`,`property_id`)
VALUES ('00000000-0000-0000-0000-0000000001b1', @acc_id, @prop_id)
ON DUPLICATE KEY UPDATE `updated_at`=CURRENT_TIMESTAMP;
