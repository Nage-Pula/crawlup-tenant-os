'use strict';

// Runtime settings vault: AES-256-GCM at rest, hot reload on save, public config, maintenance mode, platform only.
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { f, API, clock } = require('./helpers/world');
const totp = require('../src/modules/platform/totp');
const rt = require('../src/config/runtimeSettings');
const config = require('../src/config/env');

const adminIds = [];
const MARK = 'zz-test-';

async function cleanRows() {
  await f.fx.query('DELETE FROM `system_runtime_setting`');
  rt.resetForTests();
}
after(async () => {
  clock(null);
  await cleanRows();
  if (adminIds.length) {
    await f.fx.query('DELETE FROM `platform_audit` WHERE `admin_id` IN (?)', [adminIds]);
    await f.fx.query('DELETE FROM `platform_admin` WHERE `id` IN (?)', [adminIds]);
  }
  await f.closeAll();
});
afterEach(cleanRows);

let seq = 0; let loginCount = 0;
async function adminToken() {
  seq += 1;
  const secret = totp.newSecret();
  const email = `rs-admin-${Date.now()}-${seq}@crawlup.test`;
  const [res] = await f.fx.query('INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`) VALUES (UUID(), ?, ?, ?, ?)', [email, 'Settings Admin', bcrypt.hashSync('Correct-Horse-9', 4), totp.seal(secret)]);
  adminIds.push(res.insertId);
  loginCount += 1;
  const step = totp.stepNow() + 1000 + loginCount;
  const realNow = Date.now;
  Date.now = () => step * 30 * 1000 + 1000;
  try {
    const r = await f.http().post(`${API}/platform/auth/login`).send({ email, password: 'Correct-Horse-9', totp: totp.codeAt(secret, step) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.token;
  } finally { Date.now = realNow; }
}
const as = (t) => ({
  get: (p) => f.http().get(`${API}${p}`).set(f.auth(t)),
  put: (p, b) => f.http().put(`${API}${p}`).set(f.auth(t)).send(b),
  post: (p, b) => f.http().post(`${API}${p}`).set(f.auth(t)).send(b),
});

describe('runtime settings vault', () => {
  it('encrypts every value at rest and the stored text never contains the plaintext', async () => {
    const t = await adminToken();
    const r = await as(t).put('/platform/runtime-settings', { settings: { WHATSAPP_ACCESS_TOKEN: `${MARK}token-1234`, WHATSAPP_WABA_ID: '99887766' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [rows] = await f.fx.query('SELECT `setting_key`, `value_encrypted`, `is_secret` FROM `system_runtime_setting`');
    assert.equal(rows.length, 2);
    for (const row of rows) { assert.match(row.value_encrypted, /^v1:/); assert.ok(!row.value_encrypted.includes('token-1234') && !row.value_encrypted.includes('99887766')); }
    assert.equal(rows.find((x) => x.setting_key === 'WHATSAPP_ACCESS_TOKEN').is_secret, 1);
    assert.equal(rt.decrypt(rows[0].value_encrypted, rows[0].setting_key).length > 0, true);
    // A ciphertext moved to another key does not decrypt (the key name is bound in).
    assert.throws(() => rt.decrypt(rows[0].value_encrypted, 'SOMETHING_ELSE'));
  });

  it('hot reloads: a save is visible to the app at once, with no restart', async () => {
    const t = await adminToken();
    assert.equal(config.OTP_EXP_MINUTES, 5);
    await as(t).put('/platform/runtime-settings', { settings: { OTP_EXPIRY_MINUTES: '9', WHATSAPP_PHONE_NUMBER_ID: '12345', APP_BASE_URL: 'https://x.example.com/owner/' } });
    assert.equal(config.OTP_EXP_MINUTES, 9);
    assert.equal(config.WHATSAPP.phoneNumberId, '12345');
    assert.equal(config.APP_BASE_URL, 'https://x.example.com/owner');
    // Clearing a value falls back to the default.
    await as(t).put('/platform/runtime-settings', { settings: { OTP_EXPIRY_MINUTES: null } });
    assert.equal(config.OTP_EXP_MINUTES, 5);
  });

  it('never returns a secret in the list, only a mask; reveal returns it and is audited without the value', async () => {
    const t = await adminToken();
    await as(t).put('/platform/runtime-settings', { settings: { SMTP_PASS: `${MARK}smtp-pass-ABCD` } });
    const list = await as(t).get('/platform/runtime-settings');
    assert.equal(list.status, 200);
    assert.ok(!JSON.stringify(list.body).includes('smtp-pass-ABCD'));
    const s = list.body.categories.find((c) => c.key === 'email').settings.find((x) => x.key === 'SMTP_PASS');
    assert.equal(s.has_value, true); assert.match(s.masked, /ABCD$/); assert.equal(s.value, undefined);
    assert.deepEqual(list.body.categories.map((c) => c.key), ['whatsapp', 'observability', 'email', 'platform']);
    const rev = await as(t).get('/platform/runtime-settings/SMTP_PASS/reveal');
    assert.equal(rev.body.value, `${MARK}smtp-pass-ABCD`);
    const [audit] = await f.fx.query("SELECT `meta` FROM `platform_audit` WHERE `action` IN ('settings.revealed','settings.updated') AND `admin_id` IN (?)", [adminIds]);
    assert.ok(audit.length >= 2); assert.ok(!JSON.stringify(audit).includes('smtp-pass-ABCD'));
    assert.equal((await as(t).get('/platform/runtime-settings/NOPE/reveal')).status, 404);
  });

  it('validates: one bad value saves nothing, unknown keys and bad shapes are 400', async () => {
    const t = await adminToken();
    for (const settings of [
      { OTP_EXPIRY_MINUTES: '0' }, { OTP_EXPIRY_MINUTES: 'abc' }, { MAINTENANCE_MODE: 'yes' }, { SLACK_WEBHOOK_URL: 'https://evil.example/services/x' },
      { SENTRY_DSN: 'not a dsn' }, { SMTP_PORT: '70000' }, { APP_BASE_URL: 'ftp://x' }, { NOT_A_KEY: 'x' }, { WHATSAPP_WABA_ID: 'a b' }, { SMTP_USER: 'a\nb' },
    ]) {
      const r = await as(t).put('/platform/runtime-settings', { settings: { TRUSTED_DEVICE_DAYS: '14', ...settings } });
      assert.equal(r.status, 400, JSON.stringify(settings));
    }
    assert.equal((await as(t).put('/platform/runtime-settings', { settings: {} })).status, 400);
    assert.equal((await as(t).put('/platform/runtime-settings', {})).status, 400);
    const [rows] = await f.fx.query('SELECT COUNT(*) AS n FROM `system_runtime_setting`');
    assert.equal(rows[0].n, 0, 'nothing was saved');
    assert.equal(config.TRUSTED_DEVICE_DAYS, 30);
  });

  it('public runtime-config returns only the public keys, never a secret', async () => {
    const t = await adminToken();
    await as(t).put('/platform/runtime-settings', { settings: { VITE_SENTRY_DSN: 'https://abc@o1.ingest.sentry.io/42', SENTRY_DSN: 'https://secretkey@o1.ingest.sentry.io/43', WHATSAPP_ACCESS_TOKEN: `${MARK}tok`, SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/X' } });
    const r = await f.http().get(`${API}/public/runtime-config`);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.body).sort(), ['MAINTENANCE_MODE', 'VITE_SENTRY_DSN']);
    assert.equal(r.body.VITE_SENTRY_DSN, 'https://abc@o1.ingest.sentry.io/42');
    assert.equal(r.body.MAINTENANCE_MODE, false);
    assert.ok(!JSON.stringify(r.body).includes('secretkey') && !JSON.stringify(r.body).includes(MARK));
  });

  it('maintenance mode answers 503 for the app API, but not for platform, public runtime-config or health', async () => {
    const t = await adminToken();
    await as(t).put('/platform/runtime-settings', { settings: { MAINTENANCE_MODE: 'true' } });
    const blocked = await f.http().post(`${API}/auth/request-otp`).send({ phone: '9876500001' });
    assert.equal(blocked.status, 503); assert.equal(blocked.body.maintenance, true);
    assert.equal((await f.http().get(`${API}/public/runtime-config`)).body.MAINTENANCE_MODE, true);
    assert.equal((await f.http().get('/health')).status, 200);
    const off = await as(t).put('/platform/runtime-settings', { settings: { MAINTENANCE_MODE: 'false' } });
    assert.equal(off.status, 200, 'staff can switch it off while it is on');
    assert.notEqual((await f.http().post(`${API}/auth/request-otp`).send({ phone: '9876500001' })).status, 503);
  });

  it('is platform admin only (no token 401) and test connection rejects an unknown target', async () => {
    assert.equal((await f.http().get(`${API}/platform/runtime-settings`)).status, 401);
    assert.equal((await f.http().put(`${API}/platform/runtime-settings`).send({ settings: { TRUSTED_DEVICE_DAYS: '10' } })).status, 401);
    const t = await adminToken();
    assert.equal((await as(t).post('/platform/runtime-settings/test', { target: 'ftp' })).status, 400);
    const r = await as(t).post('/platform/runtime-settings/test', { target: 'slack' });
    assert.equal(r.status, 200); assert.equal(r.body.ok, false); assert.match(r.body.message, /Set the Slack webhook/);
    const w = await as(t).post('/platform/runtime-settings/test', { target: 'whatsapp' });
    assert.equal(w.body.ok, false);
  });
});
