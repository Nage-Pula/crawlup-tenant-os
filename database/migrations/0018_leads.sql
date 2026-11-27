-- Brick L1: leads from the public company site (crawlup.in). Safe to run more than once.
-- A lead is a name, an email, an optional phone, a message and the service asked about. The IP address is not stored.
CREATE TABLE IF NOT EXISTS `lead` (
  `id`         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `public_id`  CHAR(36)        NOT NULL,
  `name`       VARCHAR(100)    NOT NULL,
  `email`      VARCHAR(190)    NOT NULL,
  `phone`      VARCHAR(20)     NULL,
  `message`    VARCHAR(2000)   NOT NULL,
  `service`    ENUM('rental_saas','custom','ecommerce','other') NOT NULL DEFAULT 'other',
  `source`     VARCHAR(40)     NOT NULL DEFAULT 'site',
  `consent`    TINYINT(1)      NOT NULL DEFAULT 0,
  `created_at` DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_lead_public_id` (`public_id`),
  KEY `idx_lead_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
