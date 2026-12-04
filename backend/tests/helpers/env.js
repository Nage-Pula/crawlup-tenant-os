'use strict';

// Must be the first thing every test file loads. Points the app at the test database and
// refuses to continue unless that database name ends with _test.

const testDb = process.env.TEST_DB_NAME || 'rental_saas_test';

if (!/_test$/.test(testDb)) {
  throw new Error(`refusing to run tests: database name "${testDb}" must end with _test, so the development database can never be touched`);
}

process.env.DB_NAME = testDb;
process.env.NODE_ENV = 'development';
process.env.ALLOW_DEV_OTP = 'true';
process.env.ALLOW_DEV_SIGNUP = 'false';
// Never call Meta from tests, even when backend/.env holds the live WhatsApp token.
process.env.WHATSAPP_ACCESS_TOKEN = '';
process.env.WHATSAPP_PHONE_NUMBER_ID = '';
process.env.APP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.JWT_SECRET = 'test-only-secret-for-the-automated-tests-0123456789';
process.env.AUTH_CACHE_TTL_SECONDS = '1';
process.env.DISABLE_HTTP_LOG = 'true';
// Every response in the tests is checked for numeric or non UUID ids (see src/http/responseGuard.js).
process.env.RESPONSE_ID_GUARD = 'true';
// P1: screenshots go to a throw away folder, pay links point at a known origin, and the public limits are out of the way
// (tests/payment_submission.test.js tests the limiter itself on its own small app).
process.env.STORAGE_DIR = require('path').join(require('os').tmpdir(), 'rental-saas-test-storage');
process.env.APP_BASE_URL = 'https://app.test.example/owner';
process.env.RATE_LIMIT_PUBLIC_IP_MAX = '1000000';
process.env.RATE_LIMIT_PUBLIC_TOKEN_MAX = '1000000';
process.env.RATE_LIMIT_PUBLIC_SUBMIT_IP_MAX = '1000000';
process.env.RATE_LIMIT_PUBLIC_SUBMIT_TOKEN_MAX = '1000000';
process.env.RATE_LIMIT_LEAD_IP_MAX = '1000000';
process.env.RATE_LIMIT_AUTH_MAX = '1000000';
process.env.RATE_LIMIT_API_MAX = '1000000';
process.env.RATE_LIMIT_API_USER_MAX = '1000000';
process.env.RATE_LIMIT_AUTH_IP_MAX = '1000000';
delete process.env.ALLOW_INTERNATIONAL_PHONES;

module.exports = { testDb };
