'use strict';

// The regression gate for the post login 401 loop. It replays the production sequence exactly:
//   POST /login-password  ->  POST /second-factor/verify  ->  at once, in parallel: GET /dashboard, /properties, /activity
// with the token that verify returned. Every call must be 200. It also pins the rules the browser relies on: a challenge is never a
// session, every owner route sits behind the same requireAuth, /auth/refresh answers a fresh token, and CORS exposes the refresh header.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API } = require('./helpers/world');
const totp = require('../src/modules/platform/totp');

const AUTH = `${API}/auth`;
const PW = 'Correct-Horse-9';
const phones = [];
const post = (p, b) => f.http().post(`${AUTH}${p}`).send(b);

after(async () => {
  try {
    for (const p of phones) {
      await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%${p}`]);
      await f.fx.query('DELETE FROM `auth_otp_code` WHERE `phone_e164` = ?', [p]);
    }
  } finally { await f.closeAll(); }
});

async function ownerWithAuthenticator() {
  const secret = totp.newSecret();
  const acct = await f.createAccount({ name: 'Auth Flow Co', password: PW });
  phones.push(acct.e164);
  await f.fx.query('UPDATE `user` SET `totp_secret` = ?, `totp_confirmed_at` = UTC_TIMESTAMP(), `two_factor_method` = ? WHERE `id` = ?', [totp.seal(secret), 'totp', acct.userId]);
  return { acct, secret };
}

async function signInWithSecondFactor() {
  const { acct, secret } = await ownerWithAuthenticator();
  const first = await post('/login-password', { phone: acct.e164, password: PW });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.ok(first.body.challenge, 'a second step is asked for');
  assert.equal(first.body.token, undefined, 'no session before the second step');
  const step = totp.stepNow() + 1;
  const real = Date.now;
  Date.now = () => step * 30 * 1000 + 1000;
  let verified;
  try { verified = await post('/second-factor/verify', { challenge: first.body.challenge, method: 'totp', code: totp.codeAt(secret, step) }); } finally { Date.now = real; }
  assert.equal(verified.status, 200, JSON.stringify(verified.body));
  assert.ok(verified.body.token);
  return { acct, token: verified.body.token, challenge: first.body.challenge };
}

describe('post login auth flow (the 401 loop gate)', () => {
  it('password, second step, then dashboard + properties + activity in parallel are all 200', async () => {
    const { token } = await signInWithSecondFactor();
    const calls = ['/dashboard', '/properties', '/activity'].map((p) => f.http().get(`${API}${p}`).set(f.auth(token)));
    const results = await Promise.all(calls);
    results.forEach((r, i) => assert.equal(r.status, 200, `${['/dashboard', '/properties', '/activity'][i]} -> ${r.status} ${JSON.stringify(r.body)}`));
  });

  it('the token works again straight away and keeps working (no first-use-only token)', async () => {
    const { token } = await signInWithSecondFactor();
    for (let i = 0; i < 3; i += 1) {
      const rs = await Promise.all(['/dashboard', '/properties', '/activity'].map((p) => f.http().get(`${API}${p}`).set(f.auth(token))));
      rs.forEach((r) => assert.equal(r.status, 200));
    }
  });

  it('a second step challenge is never a session on any owner route', async () => {
    const { challenge } = await signInWithSecondFactor();
    for (const p of ['/dashboard', '/properties', '/activity', '/auth/me']) {
      assert.equal((await f.http().get(`${API}${p}`).set(f.auth(challenge))).status, 401, p);
    }
  });

  it('owner routes without a token, or with a bad one, are 401 (the same chain everywhere)', async () => {
    for (const p of ['/dashboard', '/properties', '/activity']) {
      assert.equal((await f.http().get(`${API}${p}`)).status, 401, p);
      assert.equal((await f.http().get(`${API}${p}`).set(f.auth('not.a.token'))).status, 401, p);
    }
  });

  it('POST /auth/refresh answers a fresh working token for a valid session, and 401 without one', async () => {
    const { token } = await signInWithSecondFactor();
    const r = await f.http().post(`${AUTH}/refresh`).set(f.auth(token));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.token);
    assert.equal((await f.http().get(`${API}/dashboard`).set(f.auth(r.body.token))).status, 200);
    assert.equal((await f.http().post(`${AUTH}/refresh`)).status, 401);
    assert.equal((await f.http().post(`${AUTH}/refresh`).set(f.auth('junk'))).status, 401);
  });

  it('CORS allows Authorization and exposes X-Refreshed-Token', async () => {
    const pre = await f.http().options(`${API}/dashboard`).set('Origin', 'http://localhost:5173').set('Access-Control-Request-Method', 'GET').set('Access-Control-Request-Headers', 'authorization');
    assert.ok(/authorization/i.test(pre.headers['access-control-allow-headers'] || ''), JSON.stringify(pre.headers));
    const { token } = await signInWithSecondFactor();
    const r = await f.http().get(`${API}/dashboard`).set('Origin', 'http://localhost:5173').set(f.auth(token));
    assert.ok(/x-refreshed-token/i.test(r.headers['access-control-expose-headers'] || ''), JSON.stringify(r.headers));
  });
});
