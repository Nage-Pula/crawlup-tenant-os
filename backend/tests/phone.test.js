'use strict';

const f = require('./helpers/fixtures');
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone } = require('../src/utils/phone');

const prod = { allowDemo: false, allowInternational: false };
const dev = { allowDemo: true, allowInternational: false };
const intl = { allowDemo: false, allowInternational: true };

describe('phone rules', () => {
  after(f.closeAll);

  it('accepts Indian mobile numbers in common forms and stores +91XXXXXXXXXX', () => {
    for (const raw of ['9876543210', '+919876543210', '919876543210', '+91 98765-43210', ' 98765 43210 ']) {
      assert.equal(normalizePhone(raw, prod), '+919876543210', raw);
    }
  });

  it('rejects numbers that do not start with 6, 7, 8 or 9', () => {
    for (const raw of ['5876543210', '1234567890', '0987654321']) assert.equal(normalizePhone(raw, prod), null, raw);
  });

  it('rejects non Indian numbers by default', () => {
    for (const raw of ['+14155552671', '+447911123456', '+8613800138000']) assert.equal(normalizePhone(raw, prod), null, raw);
  });

  it('rejects malformed input', () => {
    for (const raw of ['', '   ', '12345', '98765x3210', '98765432101', '+91 98765', null, undefined, 9876543210, {}, []]) {
      assert.equal(normalizePhone(raw, prod), null, String(raw));
    }
  });

  it('accepts the demo phones only outside production', () => {
    assert.equal(normalizePhone('0000000001', dev), '+910000000001');
    assert.equal(normalizePhone('+910000000002', dev), '+910000000002');
    assert.equal(normalizePhone('0000000003', dev), null);
    assert.equal(normalizePhone('0000000001', prod), null);
    assert.equal(normalizePhone('+910000000002', prod), null);
  });

  it('ALLOW_INTERNATIONAL_PHONES restores E.164 numbers and keeps Indian ones working', () => {
    assert.equal(normalizePhone('+14155552671', intl), '+14155552671');
    assert.equal(normalizePhone('9876543210', intl), '+919876543210');
    assert.equal(normalizePhone('12345', intl), null);
  });

  it('the API rejects a non Indian number by default and accepts an Indian one', async () => {
    // Forgot password is the one phone entry that answers with the phone's own validity (login says only "invalid credentials").
    const bad = await f.http().post('/api/v1/auth/forgot-password/start').send({ phone: '+14155552671' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'invalid phone');

    const phone = f.randomPhone();
    const good = await f.http().post('/api/v1/auth/forgot-password/start').send({ phone });
    assert.equal(good.status, 200);
    assert.equal(good.body.requested, true);
    await f.fx.query('DELETE FROM `auth_otp_code` WHERE `phone_e164` = ?', [`+91${phone}`]);
  });
});
