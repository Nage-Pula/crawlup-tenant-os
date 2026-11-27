'use strict';

// Production configuration checks and database TLS options. Pure functions plus real boot attempts in a child process
// (in an empty folder, so no .env file can fill anything in).

require('./helpers/env');
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { checkProductionEnv, formatProblems } = require('../src/config/envCheck');
const { sslOptions, withSsl } = require('../src/db/ssl');

const GOOD = {
  NODE_ENV: 'production',
  DB_HOST: 'rentos-staging.abc123.ap-south-1.rds.amazonaws.com',
  DB_USER: 'rentos_app',
  DB_PASSWORD: 'db-pass-value-1',
  DB_NAME: 'rental_saas',
  DB_SSL: 'true',
  DB_SSL_CA: '/etc/rentos/rds-global-bundle.pem',
  JWT_SECRET: 'a'.repeat(48),
  APP_ENCRYPTION_KEY: 'b'.repeat(64),
  CORS_ORIGINS: 'https://tenant.crawlup.in',
  APP_BASE_URL: 'https://tenant.crawlup.in',
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'crawlup-staging-screenshots',
  AWS_REGION: 'ap-south-1',
};
const exists = () => true;
const problems = (over, opts) => checkProductionEnv({ ...GOOD, ...over }, { fileExists: exists, ...opts });
const names = (list) => list.map((p) => p.split(':')[0]);

describe('production env check', () => {
  test('the staging settings pass', () => {
    assert.deepEqual(problems({}), []);
  });

  test('the local storage driver passes with an absolute STORAGE_DIR', () => {
    assert.deepEqual(problems({ STORAGE_DRIVER: 'local', STORAGE_DIR: '/var/lib/rentos/files', S3_BUCKET: '', AWS_REGION: '' }), []);
    assert.deepEqual(problems({ STORAGE_DRIVER: undefined, STORAGE_DIR: '/var/lib/rentos/files' }), [], 'local is the default');
  });

  test('everything missing is listed at once, by name', () => {
    const list = checkProductionEnv({ NODE_ENV: 'production' }, { fileExists: exists });
    for (const n of ['DB_HOST', 'DB_USER', 'DB_NAME', 'DB_PASSWORD', 'JWT_SECRET', 'APP_ENCRYPTION_KEY', 'CORS_ORIGINS', 'STORAGE_DIR']) assert.ok(names(list).includes(n), `${n} listed`);
  });

  test('JWT_SECRET: short and placeholder values are refused', () => {
    assert.deepEqual(names(problems({ JWT_SECRET: 'short' })), ['JWT_SECRET']);
    assert.deepEqual(names(problems({ JWT_SECRET: 'change_me_to_a_long_random_string' })), ['JWT_SECRET']);
    assert.deepEqual(names(problems({ JWT_SECRET: 'change_me_' + 'x'.repeat(40) })), ['JWT_SECRET']);
  });

  test('CORS_ORIGINS must be https origins and include the app origin', () => {
    assert.deepEqual(names(problems({ CORS_ORIGINS: '' })), ['CORS_ORIGINS']);
    assert.deepEqual(names(problems({ CORS_ORIGINS: '*' })), ['CORS_ORIGINS']);
    assert.deepEqual(problems({ CORS_ORIGINS: 'https://tenant.crawlup.in,https://crawlup.in' }), [], 'the company site origin may be added');
    assert.deepEqual(names(problems({ CORS_ORIGINS: 'https://tenant.crawlup.in,*' })), ['CORS_ORIGINS']);
    assert.deepEqual(names(problems({ CORS_ORIGINS: 'https://tenant.crawlup.in,http://crawlup.in' })), ['CORS_ORIGINS']);
    assert.deepEqual(names(problems({ CORS_ORIGINS: 'https://crawlup.in,https://other.example' })), ['CORS_ORIGINS'], 'the app origin must be listed');
    assert.deepEqual(names(problems({ CORS_ORIGINS: 'https://evil.example' })), ['CORS_ORIGINS']);
    assert.deepEqual(names(problems({ CORS_ORIGINS: 'http://tenant.crawlup.in' })), ['CORS_ORIGINS']);
    assert.deepEqual(problems({ CORS_ORIGINS: 'https://tenant.crawlup.in/' }), [], 'a trailing slash is normalised away');
  });

  test('APP_BASE_URL may carry a base path, and the CORS origin is then only its origin', () => {
    assert.deepEqual(problems({ APP_BASE_URL: 'https://tenant.crawlup.in/owner' }), []);
    assert.deepEqual(names(problems({ APP_BASE_URL: 'http://tenant.crawlup.in' })), ['APP_BASE_URL', 'CORS_ORIGINS'].filter((n) => n === 'APP_BASE_URL'));
    assert.deepEqual(names(problems({ APP_BASE_URL: 'not a url' })), ['APP_BASE_URL']);
    assert.deepEqual(names(problems({ APP_BASE_URL: 'https://tenant.crawlup.in/?a=1' })), ['APP_BASE_URL']);
  });

  test('a database on another machine needs TLS and the CA bundle; this machine does not', () => {
    assert.deepEqual(names(problems({ DB_SSL: 'false' })), ['DB_SSL']);
    assert.deepEqual(names(problems({ DB_SSL: undefined })), ['DB_SSL']);
    assert.deepEqual(names(problems({ DB_SSL_CA: '' })), ['DB_SSL_CA']);
    // The documented quick start (encrypted, not verified) needs no CA file.
    assert.deepEqual(problems({ DB_SSL_CA: undefined, DB_SSL_REJECT_UNAUTHORIZED: 'false' }), []);
    assert.deepEqual(names(problems({}, { fileExists: () => false })), ['DB_SSL_CA']);
    assert.deepEqual(names(problems({ DB_HOST: '10.0.1.25' })), ['DB_HOST'], 'an IP address cannot be checked against the certificate name');
    assert.deepEqual(problems({ DB_HOST: '127.0.0.1', DB_SSL: undefined, DB_SSL_CA: undefined }), []);
    assert.deepEqual(problems({ DB_HOST: 'localhost', DB_SSL: undefined, DB_SSL_CA: undefined }), []);
  });

  test('the database needs a password in production', () => {
    assert.deepEqual(names(problems({ DB_PASSWORD: '' })), ['DB_PASSWORD']);
  });

  test('storage: s3 needs a valid bucket and region, local needs an absolute folder, anything else is refused', () => {
    assert.deepEqual(names(problems({ S3_BUCKET: '' })), ['S3_BUCKET']);
    assert.deepEqual(names(problems({ S3_BUCKET: 'Bad_Bucket' })), ['S3_BUCKET']);
    assert.deepEqual(names(problems({ AWS_REGION: '' })), ['AWS_REGION']);
    assert.deepEqual(names(problems({ AWS_REGION: 'mumbai' })), ['AWS_REGION']);
    assert.deepEqual(names(problems({ STORAGE_DRIVER: 'local', STORAGE_DIR: '' })), ['STORAGE_DIR']);
    assert.deepEqual(names(problems({ STORAGE_DRIVER: 'local', STORAGE_DIR: 'files' })), ['STORAGE_DIR']);
    assert.deepEqual(names(problems({ STORAGE_DRIVER: 'ftp' })), ['STORAGE_DRIVER']);
  });

  test('ALLOW_DEV_OTP=true is refused in production', () => {
    assert.deepEqual(names(problems({ ALLOW_DEV_OTP: 'true' })), ['ALLOW_DEV_OTP']);
    assert.deepEqual(problems({ ALLOW_DEV_OTP: 'false' }), []);
  });

  test('APP_ENCRYPTION_KEY is required and must be 32 bytes; APP_BASE_URL is optional here (it lives in the vault)', () => {
    assert.deepEqual(names(problems({ APP_ENCRYPTION_KEY: '' })), ['APP_ENCRYPTION_KEY']);
    assert.deepEqual(names(problems({ APP_ENCRYPTION_KEY: 'too-short' })), ['APP_ENCRYPTION_KEY']);
    assert.deepEqual(problems({ APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }), []);
    assert.deepEqual(problems({ APP_BASE_URL: '' }), []);
  });

  test('TRUST_PROXY_HOPS must be a whole number when set', () => {
    assert.deepEqual(problems({ TRUST_PROXY_HOPS: '1' }), []);
    assert.deepEqual(names(problems({ TRUST_PROXY_HOPS: 'one' })), ['TRUST_PROXY_HOPS']);
  });

  test('no problem line ever contains a value', () => {
    const secrets = { DB_PASSWORD: 'PW-SECRET-VALUE-777', JWT_SECRET: 'JWT-SECRET-VALUE-short', DB_SSL: 'false', S3_BUCKET: 'BAD_BUCKET_VALUE', CORS_ORIGINS: 'https://leak.example', APP_BASE_URL: 'http://leak2.example' };
    const text = formatProblems(problems(secrets));
    for (const v of ['PW-SECRET-VALUE-777', 'JWT-SECRET-VALUE-short', 'BAD_BUCKET_VALUE', 'leak.example', 'leak2.example']) assert.ok(!text.includes(v), `${v} must not be printed`);
  });
});

describe('production boot (child process)', () => {
  const ENV_JS = path.join(__dirname, '..', 'src', 'config', 'env.js');
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rentos-envcheck-'));
  const boot = (env) => spawnSync(process.execPath, ['-e', `require(${JSON.stringify(ENV_JS)}); console.log('BOOT_OK')`], {
    cwd: emptyDir,
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });

  test('a bad production environment exits non zero, lists names, prints no value', () => {
    const r = boot({ NODE_ENV: 'production', DB_HOST: 'db.example.internal', DB_USER: 'u', DB_NAME: 'n', DB_PASSWORD: 'VERY-SECRET-PW-123', JWT_SECRET: 'tooshort', ALLOW_DEV_OTP: 'true' });
    assert.notEqual(r.status, 0);
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /Refusing to start in production/);
    for (const n of ['JWT_SECRET', 'DB_SSL', 'APP_ENCRYPTION_KEY', 'CORS_ORIGINS', 'STORAGE_DIR', 'ALLOW_DEV_OTP']) assert.ok(out.includes(n), `${n} named`);
    assert.ok(!out.includes('VERY-SECRET-PW-123') && !out.includes('tooshort'), 'no value printed');
    assert.ok(!out.includes('BOOT_OK'));
  });

  test('NODE_ENV unset counts as production', () => {
    const r = boot({ DB_HOST: 'db.example.internal', DB_USER: 'u', DB_NAME: 'n', JWT_SECRET: 'x'.repeat(40) });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stdout}${r.stderr}`, /Refusing to start in production/);
  });

  test('the staging settings boot (a local CA file and the local storage driver)', () => {
    const ca = path.join(emptyDir, 'ca.pem');
    fs.writeFileSync(ca, '-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----\n');
    const r = boot({ ...GOOD, DB_SSL_CA: ca, STORAGE_DRIVER: 'local', STORAGE_DIR: path.join(emptyDir, 'files') });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /BOOT_OK/);
  });

  test('an unknown STORAGE_DRIVER is refused in development too', () => {
    const r = boot({ NODE_ENV: 'development', DB_HOST: 'localhost', DB_USER: 'u', DB_NAME: 'n', JWT_SECRET: 'x', STORAGE_DRIVER: 'ftp' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /STORAGE_DRIVER must be local or s3/);
  });
});

describe('database TLS options', () => {
  test('off unless DB_SSL=true: the options object is returned untouched', () => {
    assert.equal(sslOptions({}), undefined);
    assert.equal(sslOptions({ DB_SSL: 'false' }), undefined);
    const base = { host: 'h' };
    assert.equal(withSsl(base, {}), base);
  });

  test('DB_SSL=true verifies the server certificate and needs TLS 1.2 or newer', () => {
    const o = sslOptions({ DB_SSL: 'true' });
    assert.equal(o.rejectUnauthorized, true);
    assert.equal(o.verifyIdentity, true, 'the certificate name is compared with DB_HOST');
    assert.equal(o.minVersion, 'TLSv1.2');
    assert.equal(o.ca, undefined);
  });

  test('DB_SSL_CA is read from the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rentos-ssl-'));
    const file = path.join(dir, 'bundle.pem');
    fs.writeFileSync(file, 'PEM-BYTES');
    try {
      const o = sslOptions({ DB_SSL: 'TRUE', DB_SSL_CA: file });
      assert.equal(o.ca.toString(), 'PEM-BYTES');
      assert.deepEqual(withSsl({ host: 'h' }, { DB_SSL: 'true', DB_SSL_CA: file }).host, 'h');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an unreadable CA path fails with a short message that does not repeat the path', () => {
    assert.throws(() => sslOptions({ DB_SSL: 'true', DB_SSL_CA: '/nonexistent/secret-path.pem' }), (err) => /DB_SSL_CA cannot be read/.test(err.message) && !err.message.includes('secret-path'));
  });
});
