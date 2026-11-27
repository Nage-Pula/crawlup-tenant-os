'use strict';

const f = require('./helpers/fixtures');
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');

const API = '/api/v1/auth';

after(f.closeAll);

async function requestCode(phone) {
  const res = await f.http().post(`${API}/request-otp`).send({ phone });
  assert.equal(res.status, 200, 'request-otp should succeed');
  assert.match(res.body.devCode, /^\d{6}$/);
  return res.body.devCode;
}

const verify = (body) => f.http().post(`${API}/verify-otp`).send(body);
const loginPw = (body, headers = {}) => f.http().post(`${API}/login-password`).set(headers).send(body);

describe('OTP login', () => {
  after(f.cleanup);

  it('request then verify logs a single account owner in', async () => {
    const acct = await f.createAccount({ name: 'Single Co' });
    const code = await requestCode(acct.phone);
    const res = await verify({ phone: acct.phone, code });
    assert.equal(res.status, 200);
    assert.ok(res.body.token);
    assert.equal(res.body.account.name, 'Single Co');
    assert.equal(res.body.user.role, 'owner');

    const me = await f.http().get(`${API}/me`).set(f.auth(res.body.token));
    assert.equal(me.status, 200);
    assert.equal(me.body.user.phone, acct.e164);
  });

  it('a wrong code gives 401 and counts an attempt', async () => {
    const acct = await f.createAccount();
    const code = await requestCode(acct.phone);
    const wrong = code === '000000' ? '111111' : '000000';
    const res = await verify({ phone: acct.phone, code: wrong });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'invalid or expired code');
    const row = await f.otpRow(acct.e164);
    assert.equal(row.attempts, 1);
    assert.equal(row.consumed_at, null);
  });

  it('the code locks after too many tries, even when the right code comes next', async () => {
    const acct = await f.createAccount();
    const code = await requestCode(acct.phone);
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 6; i += 1) {
      const res = await verify({ phone: acct.phone, code: wrong });
      assert.equal(res.status, 401);
    }
    const right = await verify({ phone: acct.phone, code });
    assert.equal(right.status, 401, 'a locked code must not work');
    const row = await f.otpRow(acct.e164);
    assert.ok(row.consumed_at, 'the code is consumed once locked');
  });

  it('a second OTP request inside a minute is throttled', async () => {
    const acct = await f.createAccount();
    await requestCode(acct.phone);
    const again = await f.http().post(`${API}/request-otp`).send({ phone: acct.phone });
    assert.equal(again.status, 429);
  });

  it('a used code cannot be used again', async () => {
    const acct = await f.createAccount();
    const code = await requestCode(acct.phone);
    assert.equal((await verify({ phone: acct.phone, code })).status, 200);
    assert.equal((await verify({ phone: acct.phone, code })).status, 401);
  });

  it('a correct code for a phone with no account is rejected and consumed', async () => {
    const phone = f.randomPhone();
    const code = await requestCode(phone);
    const first = await verify({ phone, code });
    assert.equal(first.status, 401);
    assert.equal(first.body.error, 'no account for this phone');
    const second = await verify({ phone, code });
    assert.equal(second.status, 401);
    assert.equal(second.body.error, 'invalid or expired code', 'the code was consumed to stop probing');
    await f.fx.query('DELETE FROM `otp_code` WHERE `phone` = ?', [`+91${phone}`]);
  });

  it('bad input types give a clean 4xx, never a 500', async () => {
    const acct = await f.createAccount();
    await requestCode(acct.phone);
    for (const code of [undefined, null, 123456, ['123456'], { a: 1 }, '12345', 'abcdef']) {
      const res = await verify({ phone: acct.phone, code });
      assert.equal(res.status, 401, JSON.stringify(code));
    }
    const badPhone = await verify({ phone: { a: 1 }, code: '123456' });
    assert.equal(badPhone.status, 400);
    const badId = await verify({ phone: acct.phone, code: '123456', ownerAccountPublicId: { a: 1 } });
    assert.equal(badId.status, 400);
    const row = await f.otpRow(acct.e164);
    assert.equal(row.attempts, 0, 'malformed requests do not burn attempts');
  });
});

describe('OTP login with several accounts on one phone', () => {
  after(f.cleanup);

  async function twoAccounts() {
    const first = await f.createAccount({ name: 'First PG', role: 'owner' });
    const second = await f.createAccountWithPhone(first.phone, { name: 'Second PG', role: 'staff' });
    return { first, second };
  }

  it('409 lists the accounts without consuming the code, then the same code logs in with an account id', async () => {
    const { first, second } = await twoAccounts();
    const code = await requestCode(first.phone);

    const pick = await verify({ phone: first.phone, code });
    assert.equal(pick.status, 409);
    const names = pick.body.accounts.map((a) => a.name).sort();
    assert.deepEqual(names, ['First PG', 'Second PG']);
    for (const a of pick.body.accounts) assert.deepEqual(Object.keys(a).sort(), ['name', 'public_id', 'role']);

    const row = await f.otpRow(first.e164);
    assert.equal(row.attempts, 0, 'the 409 does not count an attempt');
    assert.equal(row.consumed_at, null, 'the 409 does not consume the code');

    const again = await verify({ phone: first.phone, code });
    assert.equal(again.status, 409, 'it can be asked again with the same code');

    const login = await verify({ phone: first.phone, code, ownerAccountPublicId: second.accountPublicId });
    assert.equal(login.status, 200);
    assert.equal(login.body.account.name, 'Second PG');
    assert.equal(login.body.user.role, 'staff');

    const reuse = await verify({ phone: first.phone, code, ownerAccountPublicId: second.accountPublicId });
    assert.equal(reuse.status, 401, 'now the code is consumed');
  });

  it('the 409 is only reachable with a correct code', async () => {
    const { first } = await twoAccounts();
    const code = await requestCode(first.phone);
    const wrong = code === '000000' ? '111111' : '000000';
    const res = await verify({ phone: first.phone, code: wrong });
    assert.equal(res.status, 401);
    assert.equal(res.body.accounts, undefined);
  });

  it('an account id that is not one of the phone accounts gives a generic 401, counts an attempt and keeps the code', async () => {
    const { first, second } = await twoAccounts();
    const stranger = await f.createAccount({ name: 'Stranger Co' });
    const code = await requestCode(first.phone);

    const res = await verify({ phone: first.phone, code, ownerAccountPublicId: stranger.accountPublicId });
    assert.equal(res.status, 401);
    assert.equal(res.body.error, 'invalid or expired code');
    assert.equal(res.body.accounts, undefined);
    const row = await f.otpRow(first.e164);
    assert.equal(row.attempts, 1);
    assert.equal(row.consumed_at, null);

    const ok = await verify({ phone: first.phone, code, ownerAccountPublicId: second.accountPublicId });
    assert.equal(ok.status, 200);
  });
});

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
