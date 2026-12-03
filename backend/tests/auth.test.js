'use strict';

const f = require('./helpers/fixtures');
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');

const API = '/api/v1/auth';

after(f.closeAll);

const loginPw = (body, headers = {}) => f.http().post(`${API}/login-password`).set(headers).send(body);

// The passwordless OTP login, the SMS code and the WhatsApp code login were removed (auth redesign): see auth_redesign.test.js.

describe('password login and lockout', () => {
  after(f.cleanup);

  it('logs in with the right password and rejects a wrong one', async () => {
    const acct = await f.createAccount({ password: 'correct horse 1' });
    const ok = await loginPw({ phone: acct.phone, password: 'correct horse 1' });
    assert.equal(ok.status, 200);
    assert.ok(ok.body.token);
    const bad = await loginPw({ phone: acct.phone, password: 'wrong password 1' });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error, 'invalid credentials');
  });

  it('a password login ends authenticated: the token works on /auth/me and /dashboard, and no cookie is needed', async () => {
    const acct = await f.createAccount({ password: 'correct horse 0' });
    const ok = await loginPw({ phone: acct.phone, password: 'correct horse 0' });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['set-cookie'], undefined, 'the session is a Bearer token in the body, not a cookie');
    const me = await f.http().get(`${API}/me`).set(f.auth(ok.body.token));
    assert.equal(me.status, 200);
    assert.equal(me.body.user.role, 'owner');
    const dash = await f.http().get('/api/v1/dashboard').set(f.auth(ok.body.token));
    assert.equal(dash.status, 200);
    const bare = await f.http().get('/api/v1/dashboard');
    assert.equal(bare.status, 401, 'without the token the call is refused');
  });

  it('a password changed in the same second as the login still lets the new token in', async () => {
    const acct = await f.createAccount({ password: 'correct horse 0b' });
    await f.fx.query('UPDATE `user` SET `password_changed_at` = UTC_TIMESTAMP() WHERE `phone` = ?', [acct.e164]);
    const ok = await loginPw({ phone: acct.phone, password: 'correct horse 0b' });
    assert.equal(ok.status, 200);
    const me = await f.http().get(`${API}/me`).set(f.auth(ok.body.token));
    assert.equal(me.status, 200);
  });

  it('locks the phone after 5 failures, even from another IP and with the right password', async () => {
    const acct = await f.createAccount({ password: 'correct horse 2' });
    for (let i = 0; i < 5; i += 1) {
      const res = await loginPw({ phone: acct.phone, password: 'wrong password 2' }, { 'X-Forwarded-For': `203.0.113.${i + 1}` });
      assert.equal(res.status, 401, `failure ${i + 1}`);
    }
    const locked = await loginPw({ phone: acct.phone, password: 'wrong password 2' }, { 'X-Forwarded-For': '198.51.100.77' });
    assert.equal(locked.status, 429);
    const rightButLocked = await loginPw({ phone: acct.phone, password: 'correct horse 2' }, { 'X-Forwarded-For': '198.51.100.78' });
    assert.equal(rightButLocked.status, 429);
  });

  it('the lockout answer does not reveal whether the phone exists', async () => {
    const real = await f.createAccount({ password: 'correct horse 3' });
    const ghost = f.randomPhone();
    for (let i = 0; i < 5; i += 1) {
      await loginPw({ phone: real.phone, password: 'nope nope nope' });
      await loginPw({ phone: ghost, password: 'nope nope nope' });
    }
    const a = await loginPw({ phone: real.phone, password: 'nope nope nope' });
    const b = await loginPw({ phone: ghost, password: 'nope nope nope' });
    assert.equal(a.status, 429);
    assert.equal(b.status, 429);
    assert.deepEqual(a.body, b.body);
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` = ?', [`+91${ghost}`]);
  });

  it('a successful login resets the failure counter', async () => {
    const acct = await f.createAccount({ password: 'correct horse 4' });
    for (let i = 0; i < 4; i += 1) await loginPw({ phone: acct.phone, password: 'wrong password 4' });
    assert.equal((await loginPw({ phone: acct.phone, password: 'correct horse 4' })).status, 200);
    for (let i = 0; i < 4; i += 1) {
      assert.equal((await loginPw({ phone: acct.phone, password: 'wrong password 4' })).status, 401);
    }
    assert.equal((await loginPw({ phone: acct.phone, password: 'correct horse 4' })).status, 200, 'still not locked');
  });

  it('the lock ends after its time', async () => {
    const acct = await f.createAccount({ password: 'correct horse 5' });
    for (let i = 0; i < 5; i += 1) await loginPw({ phone: acct.phone, password: 'wrong password 5' });
    assert.equal((await loginPw({ phone: acct.phone, password: 'correct horse 5' })).status, 429);
    await f.fx.query(
      'UPDATE `login_throttle` SET `locked_until` = UTC_TIMESTAMP() - INTERVAL 1 MINUTE, `window_started_at` = UTC_TIMESTAMP() - INTERVAL 20 MINUTE WHERE `phone` = ?',
      [acct.e164]
    );
    assert.equal((await loginPw({ phone: acct.phone, password: 'correct horse 5' })).status, 200);
  });

  it('several accounts: 409 only with a correct password, never for a wrong one', async () => {
    const first = await f.createAccount({ name: 'Pw One', password: 'shared password 6' });
    const second = await f.createAccountWithPhone(first.phone, { name: 'Pw Two', password: 'shared password 6' });

    const wrong = await loginPw({ phone: first.phone, password: 'not the password 6' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.accounts, undefined, 'no account list without a correct password');

    const pick = await loginPw({ phone: first.phone, password: 'shared password 6' });
    assert.equal(pick.status, 409);
    assert.deepEqual(pick.body.accounts.map((a) => a.name).sort(), ['Pw One', 'Pw Two']);

    const ok = await loginPw({ phone: first.phone, password: 'shared password 6', ownerAccountPublicId: second.accountPublicId });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.account.name, 'Pw Two');
  });

  it('several accounts with different passwords: the matching one logs in directly', async () => {
    const first = await f.createAccount({ name: 'Diff One', password: 'password for one 7' });
    await f.createAccountWithPhone(first.phone, { name: 'Diff Two', password: 'password for two 7' });
    const res = await loginPw({ phone: first.phone, password: 'password for two 7' });
    assert.equal(res.status, 200);
    assert.equal(res.body.account.name, 'Diff Two');
  });
});
