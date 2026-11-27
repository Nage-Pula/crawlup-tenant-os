-- Demo commercial properties for the demo owner: a commercial complex, a small mixed use building and a coworking space.
-- Every row follows the property type rules (which unit kinds a type may hold). Needs migration 0008. Safe to run again.
SET @acc_id = (SELECT `id` FROM `owner_account` WHERE `public_id`='00000000-0000-0000-0000-000000000001');

-- 1. Demo Complex (commercial): property GST is OFF (nothing starts on by itself). Shop 1 has a unit override ON at 18 percent,
--    so the toggle logic is visible; Office 101 per sq ft inherits the property setting (off)
INSERT INTO `property` (`public_id`,`owner_account_id`,`name`,`type`,`gender_policy`,`area`,`city`,`state`)
VALUES ('00000000-0000-0000-0000-0000000000b3', @acc_id, 'Demo Complex', 'commercial', 'any', 'Kukatpally', 'Hyderabad', 'Telangana')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `type`=VALUES(`type`), `updated_at`=CURRENT_TIMESTAMP;
SET @prop_id = (SELECT `id` FROM `property` WHERE `public_id`='00000000-0000-0000-0000-0000000000b3');

INSERT INTO `property_config` (`public_id`,`owner_account_id`,`property_id`,`gst_enabled`,`gst_rate_bps`)
VALUES ('00000000-0000-0000-0000-0000000001b3', @acc_id, @prop_id, 0, 0)
ON DUPLICATE KEY UPDATE `gst_enabled`=VALUES(`gst_enabled`), `gst_rate_bps`=VALUES(`gst_rate_bps`), `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `building` (`public_id`,`owner_account_id`,`property_id`,`name`,`is_default`)
VALUES ('00000000-0000-0000-0000-0000000000c3', @acc_id, @prop_id, 'Main Building', 1)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `updated_at`=CURRENT_TIMESTAMP;
SET @bld_id = (SELECT `id` FROM `building` WHERE `public_id`='00000000-0000-0000-0000-0000000000c3');

INSERT INTO `floor` (`public_id`,`owner_account_id`,`building_id`,`label`,`sort_order`)
VALUES ('00000000-0000-0000-0000-0000000000d3', @acc_id, @bld_id, 'Ground floor', 0)
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
SET @flr_id = (SELECT `id` FROM `floor` WHERE `public_id`='00000000-0000-0000-0000-0000000000d3');

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`,`area_sqft`,`furnishing`,`gst_override`,`gst_rate_bps_override`)
VALUES ('00000000-0000-0000-0000-0000000000e3', @acc_id, @flr_id, 'Shop 1', 'custom', 1, 8500000, 'shop', 'per_shop', 320, 'bare_shell', 1, 1800)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`),
  `area_sqft`=VALUES(`area_sqft`), `furnishing`=VALUES(`furnishing`), `gst_override`=VALUES(`gst_override`), `gst_rate_bps_override`=VALUES(`gst_rate_bps_override`), `updated_at`=CURRENT_TIMESTAMP;

-- base_rent_paise is the rate per sq ft here: 9500 paise is Rs 95 per sq ft, 1200 sq ft is Rs 1,14,000 a month
INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`,`area_sqft`,`furnishing`,`gst_override`,`gst_rate_bps_override`)
VALUES ('00000000-0000-0000-0000-0000000000e4', @acc_id, @flr_id, 'Office 101', 'custom', 1, 9500, 'office', 'per_sqft', 1200, 'warm_shell', NULL, NULL)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`),
  `area_sqft`=VALUES(`area_sqft`), `furnishing`=VALUES(`furnishing`), `gst_override`=VALUES(`gst_override`), `gst_rate_bps_override`=VALUES(`gst_rate_bps_override`), `updated_at`=CURRENT_TIMESTAMP;

-- 2. Demo Mixed Building (mixed use): a shop, a flat and a PG room with beds. GST is off and nothing is overridden.
INSERT INTO `property` (`public_id`,`owner_account_id`,`name`,`type`,`gender_policy`,`area`,`city`,`state`)
VALUES ('00000000-0000-0000-0000-0000000000b4', @acc_id, 'Demo Mixed Building', 'mixed_use', 'any', 'Kukatpally', 'Hyderabad', 'Telangana')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `type`=VALUES(`type`), `updated_at`=CURRENT_TIMESTAMP;
SET @prop_id = (SELECT `id` FROM `property` WHERE `public_id`='00000000-0000-0000-0000-0000000000b4');

INSERT INTO `property_config` (`public_id`,`owner_account_id`,`property_id`)
VALUES ('00000000-0000-0000-0000-0000000001b4', @acc_id, @prop_id)
ON DUPLICATE KEY UPDATE `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `building` (`public_id`,`owner_account_id`,`property_id`,`name`,`is_default`)
VALUES ('00000000-0000-0000-0000-0000000000c4', @acc_id, @prop_id, 'Main Building', 1)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `updated_at`=CURRENT_TIMESTAMP;
SET @bld_id = (SELECT `id` FROM `building` WHERE `public_id`='00000000-0000-0000-0000-0000000000c4');

INSERT INTO `floor` (`public_id`,`owner_account_id`,`building_id`,`label`,`sort_order`)
VALUES ('00000000-0000-0000-0000-0000000000d4', @acc_id, @bld_id, 'Ground floor', 0)
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
SET @flr_id = (SELECT `id` FROM `floor` WHERE `public_id`='00000000-0000-0000-0000-0000000000d4');

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`,`area_sqft`,`gst_override`,`gst_rate_bps_override`)
VALUES ('00000000-0000-0000-0000-0000000000e5', @acc_id, @flr_id, 'Shop G1', 'custom', 1, 6000000, 'shop', 'per_shop', 250, NULL, NULL)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`),
  `area_sqft`=VALUES(`area_sqft`), `gst_override`=VALUES(`gst_override`), `gst_rate_bps_override`=VALUES(`gst_rate_bps_override`), `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`,`bhk`,`area_sqft`,`furnishing`)
VALUES ('00000000-0000-0000-0000-0000000000e6', @acc_id, @flr_id, 'Flat 101', 'custom', 3, 1500000, 'flat', 'per_flat', '2BHK', 950, 'semi_furnished')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`),
  `bhk`=VALUES(`bhk`), `area_sqft`=VALUES(`area_sqft`), `furnishing`=VALUES(`furnishing`), `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`)
VALUES ('00000000-0000-0000-0000-0000000000e7', @acc_id, @flr_id, 'PG Room 1', 'double', 2, 800000, 'room', 'per_bed')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`), `updated_at`=CURRENT_TIMESTAMP;
SET @room_id = (SELECT `id` FROM `room` WHERE `public_id`='00000000-0000-0000-0000-0000000000e7');

INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f3', @acc_id, @room_id, 'A', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f4', @acc_id, @room_id, 'B', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;

-- 3. Demo Coworking: a desk hall rented per desk and a private cabin
INSERT INTO `property` (`public_id`,`owner_account_id`,`name`,`type`,`gender_policy`,`area`,`city`,`state`)
VALUES ('00000000-0000-0000-0000-0000000000b5', @acc_id, 'Demo Coworking', 'coworking', 'any', 'Kukatpally', 'Hyderabad', 'Telangana')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `type`=VALUES(`type`), `updated_at`=CURRENT_TIMESTAMP;
SET @prop_id = (SELECT `id` FROM `property` WHERE `public_id`='00000000-0000-0000-0000-0000000000b5');

INSERT INTO `property_config` (`public_id`,`owner_account_id`,`property_id`,`unit_label`,`unit_label_plural`)
VALUES ('00000000-0000-0000-0000-0000000001b5', @acc_id, @prop_id, 'Desk', 'Desks')
ON DUPLICATE KEY UPDATE `unit_label`=VALUES(`unit_label`), `unit_label_plural`=VALUES(`unit_label_plural`), `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `building` (`public_id`,`owner_account_id`,`property_id`,`name`,`is_default`)
VALUES ('00000000-0000-0000-0000-0000000000c5', @acc_id, @prop_id, 'Main Building', 1)
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `updated_at`=CURRENT_TIMESTAMP;
SET @bld_id = (SELECT `id` FROM `building` WHERE `public_id`='00000000-0000-0000-0000-0000000000c5');

INSERT INTO `floor` (`public_id`,`owner_account_id`,`building_id`,`label`,`sort_order`)
VALUES ('00000000-0000-0000-0000-0000000000d5', @acc_id, @bld_id, 'Floor 1', 1)
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
SET @flr_id = (SELECT `id` FROM `floor` WHERE `public_id`='00000000-0000-0000-0000-0000000000d5');

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`)
VALUES ('00000000-0000-0000-0000-0000000000e8', @acc_id, @flr_id, 'Open Desk Hall', 'custom', 3, 650000, 'room', 'per_desk')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`), `updated_at`=CURRENT_TIMESTAMP;
SET @room_id = (SELECT `id` FROM `room` WHERE `public_id`='00000000-0000-0000-0000-0000000000e8');

INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f5', @acc_id, @room_id, '1', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f6', @acc_id, @room_id, '2', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;
INSERT INTO `bed` (`public_id`,`owner_account_id`,`room_id`,`label`,`status`)
VALUES ('00000000-0000-0000-0000-0000000000f7', @acc_id, @room_id, '3', 'vacant')
ON DUPLICATE KEY UPDATE `label`=VALUES(`label`), `updated_at`=CURRENT_TIMESTAMP;

INSERT INTO `room` (`public_id`,`owner_account_id`,`floor_id`,`name`,`sharing_type`,`capacity`,`base_rent_paise`,`unit_category`,`rent_basis`)
VALUES ('00000000-0000-0000-0000-0000000000e9', @acc_id, @flr_id, 'Cabin 1', 'custom', 4, 2500000, 'cabin', 'per_office')
ON DUPLICATE KEY UPDATE `name`=VALUES(`name`), `base_rent_paise`=VALUES(`base_rent_paise`), `unit_category`=VALUES(`unit_category`), `rent_basis`=VALUES(`rent_basis`), `updated_at`=CURRENT_TIMESTAMP;
