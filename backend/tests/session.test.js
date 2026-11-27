'use strict';

// Brick R1c: a sign in lasts at least an hour after the last activity, and a person who keeps using the app is handed a fresh token.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const f = require('./helpers/fixtures');

after(f.closeAll);
const me = (token) => f.http().get('/api/v1/auth/me').set(f.auth(token));
const sign = (acct, claims) => jwt.sign({ sub: acct.userPublicId, apub: acct.accountPublicId, role: acct.role, ...claims }, process.env.JWT_SECRET, { expiresIn: '60m', noTimestamp: true });

describe('session length', () => {
  it('a new sign in token lasts at least 60 minutes and records the sign in start', async () => {
    const acct = await f.createAccount();
    const decoded = jwt.decode(f.tokenFor(acct));
    assert.ok(decoded.exp - decoded.iat >= 3600);
    assert.ok(Number.isInteger(decoded.ls));
  });

  it('a fresh token is not refreshed yet', async () => {
    const acct = await f.createAccount();
    const res = await me(f.tokenFor(acct));
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-refreshed-token'], undefined);
  });

  it('a token older than a sixth of the idle time is refreshed, keeps the sign in start, and the new one works', async () => {
    const acct = await f.createAccount();
    const now = Math.floor(Date.now() / 1000);
    const old = sign(acct, { iat: now - 15 * 60, ls: now - 3 * 3600 });
    const res = await me(old);
    assert.equal(res.status, 200);
    const fresh = res.headers['x-refreshed-token'];
    assert.ok(fresh);
    const d = jwt.decode(fresh);
    assert.equal(d.ls, now - 3 * 3600);
    assert.ok(d.exp - d.iat >= 3600);
    assert.equal((await me(fresh)).status, 200);
  });

  it('past the hard limit the token is no longer refreshed', async () => {
    const acct = await f.createAccount();
    const now = Math.floor(Date.now() / 1000);
    const res = await me(sign(acct, { iat: now - 15 * 60, ls: now - 169 * 3600 }));
    assert.equal(res.status, 200);
    assert.equal(res.headers['x-refreshed-token'], undefined);
  });

  it('an expired token is refused', async () => {
    const acct = await f.createAccount();
    const now = Math.floor(Date.now() / 1000);
    assert.equal((await me(sign(acct, { iat: now - 61 * 60, ls: now - 61 * 60 }))).status, 401);
  });

  it('a token from before a password change is not refreshed into a new one', async () => {
    const acct = await f.createAccount({ password: 'Some-Pass-123' });
    await f.fx.query('UPDATE `user` SET `password_changed_at` = UTC_TIMESTAMP() WHERE `id` = ?', [acct.userId]);
    const now = Math.floor(Date.now() / 1000);
    const res = await me(sign(acct, { iat: now - 20 * 60, ls: now - 20 * 60 }));
    assert.equal(res.status, 401);
    assert.equal(res.headers['x-refreshed-token'], undefined);
  });
});
