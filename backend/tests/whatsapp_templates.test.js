'use strict';

// Template payloads: 3 senders, ordered body variables, and Meta failures are swallowed for the utility templates.
require('./helpers/env');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildPayload, bodyTemplate, sendRentDueReminder, sendPaymentReceiptConfirmation } = require('../src/modules/auth/whatsapp.sender');

describe('WhatsApp templates', () => {
  it('OTP has body and copy code button params', () => {
    const p = buildPayload('+919876543210', '123456');
    assert.equal(p.to, '919876543210');
    assert.equal(p.template.name, 'crawlup_login_otp');
    assert.equal(p.template.components[1].sub_type, 'url');
  });
  it('body variables keep their order and blanks become a dash', () => {
    const p = bodyTemplate('+919876543210', 'rent_reminder_upi', ['A', 'Rs 1.00', '', null, 'x\ny', 'u@upi']);
    assert.deepEqual(p.template.components[0].parameters.map((x) => x.text), ['A', 'Rs 1.00', '-', '-', 'x y', 'u@upi']);
  });
  it('utility senders do not throw and do not call Meta when not configured', async () => {
    assert.deepEqual(await sendRentDueReminder('+919876543210', {}), { sent: false, skipped: 'not_configured' });
    assert.deepEqual(await sendPaymentReceiptConfirmation('+919876543210', {}), { sent: false, skipped: 'not_configured' });
  });

  it('reminder and receipt send the configured WHATSAPP_TEMPLATE_LANG (default en)', async () => {
    const saved = { fetch: global.fetch, tok: process.env.WHATSAPP_ACCESS_TOKEN, id: process.env.WHATSAPP_PHONE_NUMBER_ID, lang: process.env.WHATSAPP_TEMPLATE_LANG };
    const seen = [];
    global.fetch = async (_url, init) => { seen.push(JSON.parse(init.body).template.language.code); return { ok: true, status: 200 }; };
    process.env.WHATSAPP_ACCESS_TOKEN = 'test-token';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '12345';
    try {
      delete process.env.WHATSAPP_TEMPLATE_LANG;
      assert.equal((await sendRentDueReminder('+919876543210', {})).sent, true);
      assert.equal((await sendPaymentReceiptConfirmation('+919876543210', {})).sent, true);
      process.env.WHATSAPP_TEMPLATE_LANG = 'en_US';
      await sendRentDueReminder('+919876543210', {});
      await sendPaymentReceiptConfirmation('+919876543210', {});
      assert.deepEqual(seen, ['en', 'en', 'en_US', 'en_US']);
    } finally {
      global.fetch = saved.fetch;
      for (const [k, v] of [['WHATSAPP_ACCESS_TOKEN', saved.tok], ['WHATSAPP_PHONE_NUMBER_ID', saved.id], ['WHATSAPP_TEMPLATE_LANG', saved.lang]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });
});
