'use strict';

// WhatsApp OTP sign in: generation, verification, single use, 5 try lockout, rate limit, trusted device, method choice.
// No Meta token in the tests, so the sender does not call the network; the dev code comes back in the response (ALLOW_DEV_OTP).
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API } = require('./helpers/world');

const AUTH = `${API}/auth`;
const phones = [];
const post = (p, b, cookie) => { const r = f.http().post(`${AUTH}${p}`); if (cookie) r.set('Cookie', cookie); return r.send(b); };

after(async () => {
  for (const p of phones) await f.fx.query('DELETE FROM `auth_otp_code` WHERE `phone_e164` = ?', [`+91${p}`]);
  await f.closeAll();
});

async function owner(method = 'whatsapp_otp') {
  const phone = f.randomPhone(); phones.push(phone);
  const acct = await f.createAccount({ name: 'WA PG', phone });
  if (method) await f.fx.query('UPDATE `user` SET `two_factor_method` = ? WHERE `id` = ?', [method, acct.userId]);
  return { phone: `+91${phone}`, acct };
}
const wrongCode = (real) => (real === '123456' ? '654321' : '123456');
const rows = async (phone) => (await f.fx.query('SELECT * FROM `auth_otp_code` WHERE `phone_e164` = ? ORDER BY `id`', [phone]))[0];

describe('WhatsApp OTP', () => {
  it('sends a 6 digit code, stores only an HMAC hash, and one right code signs in once', async () => {
    const o = await owner();
    const sent = await post('/send-whatsapp-otp', { phone: o.phone });
    assert.equal(sent.status, 200);
    assert.match(sent.body.devCode, /^\d{6}$/);
    assert.equal(sent.body.resendAfterSeconds, 45);
    const [row] = await rows(o.phone);
    assert.match(row.code_hash, /^[0-9a-f]{64}$/);
    assert.ok(!row.code_hash.includes(sent.body.devCode));
    assert.equal(row.purpose, 'login');
    assert.equal(row.user_id, o.acct.userId);

    const ok = await post('/verify-whatsapp-otp', { phone: o.phone, code: sent.body.devCode });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
    assert.equal((await rows(o.phone))[0].used_at !== null, true);
    // Single use.
    assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: sent.body.devCode })).status, 401);
    const [log] = await f.fx.query("SELECT 1 FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'auth.login_whatsapp_otp'", [o.acct.accountId]);
    assert.equal(log.length, 1);
  });

  it('a new code ends the older one, and an expired code is refused', async () => {
    const o = await owner();
    const first = await post('/send-whatsapp-otp', { phone: o.phone });
    const second = await post('/send-whatsapp-otp', { phone: o.phone });
    // (equal codes are possible but 1 in 900000; skip the check then)
    if (first.body.devCode !== second.body.devCode) assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: first.body.devCode })).status, 401);
    await f.fx.query('UPDATE `auth_otp_code` SET `expires_at` = UTC_TIMESTAMP() - INTERVAL 1 SECOND WHERE `phone_e164` = ?', [o.phone]);
    assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: second.body.devCode })).status, 401);
  });

  it('5 wrong tries lock the code: the right code is refused after that', async () => {
    const o = await owner();
    const { body } = await post('/send-whatsapp-otp', { phone: o.phone });
    for (let i = 0; i < 5; i += 1) assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: wrongCode(body.devCode) })).status, 401);
    assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: body.devCode })).status, 401);
    const [row] = await rows(o.phone);
    assert.equal(row.attempts, 5);
    assert.ok(row.used_at);
  });

  it('4 wrong tries then the right code still signs in', async () => {
    const o = await owner();
    const { body } = await post('/send-whatsapp-otp', { phone: o.phone });
    for (let i = 0; i < 4; i += 1) await post('/verify-whatsapp-otp', { phone: o.phone, code: wrongCode(body.devCode) });
    assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: body.devCode })).status, 200);
  });

  it('a code made for one phone does not work for another', async () => {
    const a = await owner(); const b = await owner();
    const { body } = await post('/send-whatsapp-otp', { phone: a.phone });
    await post('/send-whatsapp-otp', { phone: b.phone });
    assert.equal((await post('/verify-whatsapp-otp', { phone: b.phone, code: body.devCode })).status, 401);
  });

  it('rate limit: the 4th code for a phone in 15 minutes is a 429, and the limit holds for unknown phones too', async () => {
    const o = await owner();
    for (let i = 0; i < 3; i += 1) assert.equal((await post('/send-whatsapp-otp', { phone: o.phone })).status, 200);
    assert.equal((await post('/send-whatsapp-otp', { phone: o.phone })).status, 429);
    assert.equal((await rows(o.phone)).length, 3);
    // Older than 15 minutes no longer counts.
    await f.fx.query('UPDATE `auth_otp_code` SET `created_at` = UTC_TIMESTAMP() - INTERVAL 16 MINUTE WHERE `phone_e164` = ?', [o.phone]);
    assert.equal((await post('/send-whatsapp-otp', { phone: o.phone })).status, 200);

    const ghost = f.randomPhone(); phones.push(ghost);
    for (let i = 0; i < 3; i += 1) {
      const r = await post('/send-whatsapp-otp', { phone: `+91${ghost}` });
      assert.equal(r.status, 200);
      assert.equal(r.body.devCode, undefined, 'no code is revealed for a phone with no eligible account');
    }
    assert.equal((await post('/send-whatsapp-otp', { phone: `+91${ghost}` })).status, 429);
  });

  it('a phone that did not choose WhatsApp (or chose the app only) gets the same answer but cannot sign in', async () => {
    for (const method of [null, 'totp']) {
      const o = await owner(method);
      const sent = await post('/send-whatsapp-otp', { phone: o.phone });
      assert.equal(sent.status, 200);
      assert.equal(sent.body.devCode, undefined);
      const [row] = await rows(o.phone);
      assert.equal(row.user_id, null);
      assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: '123456' })).status, 401);
    }
  });

  it('trust_device sets the 30 day cookie, and login-trusted then works without a code', async () => {
    const o = await owner();
    const { body } = await post('/send-whatsapp-otp', { phone: o.phone });
    const ok = await post('/verify-whatsapp-otp', { phone: o.phone, code: body.devCode, trust_device: true });
    assert.equal(ok.status, 200);
    const cookie = (ok.headers['set-cookie'] || []).find(c => c.startsWith('crawlup_trusted_device='));
    assert.ok(cookie && /HttpOnly/.test(cookie) && /Max-Age=2592000/.test(cookie));
    const trusted = await post('/login-trusted', { phone: o.phone }, cookie.split(';')[0]);
    assert.equal(trusted.status, 200);
    assert.equal((await post('/request-otp', { phone: o.phone }, cookie.split(';')[0])).body.method, 'trusted');
    assert.equal((await post('/login-trusted', { phone: o.phone })).status, 401);
  });

  it('request-otp offers whatsapp_otp first; a bad body is a 400', async () => {
    const o = await owner('both');
    const r = await post('/request-otp', { phone: o.phone });
    assert.equal(r.body.method, 'whatsapp_otp');
    assert.deepEqual(r.body.methods, ['whatsapp_otp']);
    assert.equal((await post('/send-whatsapp-otp', { phone: 'abc' })).status, 400);
    assert.equal((await post('/verify-whatsapp-otp', { phone: o.phone, code: 'abcdef' })).status, 401);
  });

  it('an owner chooses the method; the app choices need the app set up', async () => {
    const o = await owner(null);
    const token = f.tokenFor(o.acct);
    const put = (method) => f.http().put(`${AUTH}/2fa-method`).set(f.auth(token)).send({ method });
    assert.equal((await put('nonsense')).status, 400);
    assert.equal((await put('totp')).status, 409);
    assert.equal((await put('both')).status, 409);
    const ok = await put('whatsapp_otp');
    assert.equal(ok.status, 200);
    const sec = await f.http().get(`${AUTH}/security`).set(f.auth(token));
    assert.equal(sec.body.two_factor_method, 'whatsapp_otp');
    assert.equal((await f.http().put(`${AUTH}/2fa-method`).send({ method: 'both' })).status, 401);
  });
});
