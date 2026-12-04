'use strict';

// Sprint 1: the OTP message lifetime (and the fallback when Meta refuses it), the 24 hour purge of OTP log lines, and renaming a property.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, must, buildWorld } = require('./helpers/world');
const sender = require('../src/modules/auth/whatsapp.sender');
const otpCleanup = require('../src/jobs/otp_cleanup');
const { newPublicId } = require('../src/utils/ids');

const PHONE = '+919876543210';

describe('WhatsApp OTP message lifetime', () => {
  const saved = {};
  before(() => {
    saved.fetch = global.fetch;
    saved.tok = process.env.WHATSAPP_ACCESS_TOKEN;
    saved.id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  });
  after(() => {
    global.fetch = saved.fetch;
    process.env.WHATSAPP_ACCESS_TOKEN = saved.tok;
    process.env.WHATSAPP_PHONE_NUMBER_ID = saved.id;
  });

  it('the payload carries message_validity_period 600, and can be built without it', () => {
    assert.equal(sender.buildPayload(PHONE, '123456').message_validity_period, 600);
    assert.equal('message_validity_period' in sender.buildPayload(PHONE, '123456', { withValidity: false }), false);
  });

  it('sends with the validity period first and retries without it when Meta answers 400', async () => {
    const bodies = [];
    process.env.WHATSAPP_ACCESS_TOKEN = 'x';
    process.env.WHATSAPP_PHONE_NUMBER_ID = '1';
    // the config object reads the environment at call time through getters; fall back to the sender's own check if it caches
    global.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.message_validity_period) return { ok: false, status: 400, json: async () => ({ error: { code: 100, message: 'invalid parameter' } }) };
      return { ok: true, status: 200 };
    };
    const r = await sender.sendWhatsAppOtp(PHONE, '123456');
    assert.equal(r.sent, true, 'the sender reads the token at call time');
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].message_validity_period, 600);
    assert.equal(bodies[1].message_validity_period, undefined);
  });

  it('does not retry when the number cannot receive the message', async () => {
    let calls = 0;
    global.fetch = async () => { calls += 1; return { ok: false, status: 400, json: async () => ({ error: { code: 131026, message: 'undeliverable' } }) }; };
    await assert.rejects(() => sender.sendWhatsAppOtp(PHONE, '123456'));
    assert.ok(calls <= 1);
  });
});

describe('otp_cleanup log purge', () => {
  let w;
  const ctx = { batchSize: 100, maxRows: 10000, deadline: Date.now() + 30000 };
  const ago = (hours) => `UTC_TIMESTAMP() - INTERVAL ${hours} HOUR`;
  async function log(owner, source, code, message, hours) {
    await f.fx.query(`INSERT INTO \`system_event_log\` (\`public_id\`, \`owner_account_id\`, \`level\`, \`source\`, \`event_code\`, \`message\`, \`created_at\`) VALUES (?, ?, 'info', ?, ?, ?, ${ago(hours)})`, [newPublicId(), owner, source, code, message]);
  }
  before(async () => { w = await buildWorld('S1'); });

  it('deletes OTP log lines and scrubs six digit runs from auth and WhatsApp lines older than 24 hours, and leaves newer lines alone', async () => {
    const o = w.owner.accountId;
    await log(o, 'auth', 'auth.otp_sent', 'code 123456 sent', 30);
    await log(o, 'auth', 'auth.login_failed', 'bad code 654321 entered', 30);
    await log(o, 'whatsapp', 'whatsapp.otp_send_failed', 'failed for 111222', 30);
    await log(o, 'auth', 'auth.login_failed', 'recent code 999888', 2);
    await otpCleanup.run({ ...ctx, deadline: Date.now() + 30000 });
    const [rows] = await f.fx.query('SELECT `event_code`, `message` FROM `system_event_log` WHERE `owner_account_id` = ? ORDER BY `id`', [o]);
    const byCode = Object.fromEntries(rows.map((r) => [`${r.event_code}|${r.message.includes('recent') ? 'new' : 'old'}`, r.message]));
    assert.equal(rows.some((r) => /otp/.test(r.event_code)), false, 'OTP lines are gone');
    assert.equal(byCode['auth.login_failed|old'], 'bad code ****** entered');
    assert.equal(byCode['auth.login_failed|new'], 'recent code 999888');
    const second = await otpCleanup.run({ ...ctx, deadline: Date.now() + 30000 });
    assert.equal(second.rows >= 0, true);
  });
});

describe('renaming a property', () => {
  let w;
  before(async () => { w = await buildWorld('S1r'); });

  it('the owner and staff can rename, the new name is read back, and bad names are refused', async () => {
    const id = w.pg.propertyId;
    const res = must(await w.o.patch(`/properties/${id}`, { name: '  Sunrise Residency  ' }), 200);
    assert.equal(res.body.property ? res.body.property.name : res.body.name, 'Sunrise Residency');
    const list = must(await w.o.get('/properties'), 200);
    assert.ok((list.body.properties || list.body.items || []).some((p) => p.name === 'Sunrise Residency'));
    must(await w.s.patch(`/properties/${id}`, { name: 'Sunrise Residency 2' }), 200);
    assert.equal((await w.o.patch(`/properties/${id}`, { name: '   ' })).status, 400, 'blank');
    assert.equal((await w.o.patch(`/properties/${id}`, { name: 'x'.repeat(192) })).status, 400);
  });
});

after(async () => { await f.closeAll(); });
