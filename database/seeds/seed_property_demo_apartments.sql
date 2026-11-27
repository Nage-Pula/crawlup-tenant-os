-- Demo apartments: one residential property with a whole flat (rent for the whole flat, no beds).
-- Needs migration 0008 (unit_category, rent_basis per_flat, property_config). Safe to run again.
SET @acc_id = (SELECT `id` FROM `owner_account` WHERE `public_id`='00000000-0000-0000-0000-000000000001');

INSERT INTO `property` (`public_id`,`owner_account_id`,`name`,`type`,`gender_policy`,`area`,`city`,`state`)
VALUES ('00000000-0000-0000-0000-0000000000b2', @acc_id, 'Demo Apartments', 'residential', 'family', 'Kukatpally', 'Hyderabad', 'Telangana')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `type`=VALUES(`type`), `updated_at`=CURRENT_TIMESTAMP;
SET @prop_id = (SELECT `id` FROM `property` WHERE `public_id`='00000000-0000-0000-0000-0000000000b2');

INSERT INTO `building` (`public_id`,`owner_account_id`,`property_id`,`name`,`is_default`)
VALUES ('00000000-0000-0000-0000-0000000000c2', @acc_id, @prop_id, 'Main Building', 1)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `updated_at`=CURRENT_TIMESTAMP;
SET @bld_id = (SELECT `id` FROM `building` WHERE `public_id`='00000000-0000-0000-0000-0000000000c2');

INSERT INTO `floor` (`public_id`,`owner_account_id`,`building_id`,`label`,`sort_order`)
VALUES ('00000000-0000-0000-0000-0000000000d2', @acc_id, @bld_id, 'Floor 3', 3)
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
SET @flr_id = (SELECT `id` FROM `floor` WHERE `public_id`='00000000-0000-0000-0000-0000000000d2');

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`,`bhk`,`area_sqft`,`furnishing`)
VALUES ('00000000-0000-0000-0000-0000000000e2', @acc_id, @flr_id, '301', 'custom', 4, 1800000, 'flat', 'per_flat', '2BHK', 1050, 'semi_furnished')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`), `bhk`=VALUES(`bhk`), `area_sqft`=VALUES(`area_sqft`),
  `furnishing`=VALUES(`furnishing`), `base_rent_paise`=VALUES(`base_rent_paise`), `capacity`=VALUES(`capacity`), `updated_at`=CURRENT_TIMESTAMP;

-- One config row per property (GST off for apartments).
INSERT INTO `property_config` (`public_id`,`owner_account_id`,`property_id`)
VALUES ('00000000-0000-0000-0000-0000000001b2', @acc_id, @prop_id)
ON DUPLICATE KEY UPDATE `updated_at`=CURRENT_TIMESTAMP;
