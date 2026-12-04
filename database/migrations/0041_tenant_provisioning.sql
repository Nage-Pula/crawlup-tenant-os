-- 0041: tenant provisioning and the app address.
-- The runtime settings vault stores every value encrypted, so SQL cannot look inside a value to find the old marketing address (https://crawlup.in).
-- Both address settings are removed by key instead: the live .env now carries the right values (APP_BASE_URL=https://tenant.crawlup.in), and the app also
-- ignores any saved value that points at the marketing site (src/config/runtimeSettings.js), so a stale row can never override the real address again.
-- Re-enter them in Platform > Settings if you want them kept in the vault.
DELETE FROM `system_runtime_setting` WHERE `setting_key` IN ('APP_BASE_URL', 'TENANT_APP_URL');
