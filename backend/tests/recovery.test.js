'use strict';

// Brick R2: recovery codes and "trust this device for 30 days".
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API } = require('./helpers/world');
const totp = require('../src/modules/platform/totp');

const AUTH = `${API}/auth`;
const phones = [];
const PASSWORD = 'Correct-Horse-9';

after(async () => {
  for (const p of phones) {
    const e = `+91${p}`;
    const [[u]] = await f.fx.query('SELECT `owner_account_id` AS a FROM `user` WHERE `phone` = ? LIMIT 1', [e]).catch(() => [[null]]);
    if (u) await f.fx.query('DELETE FROM `owner_account` WHERE `id` = ?', [u.a]);
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%${e}`]);
  }
  await f.closeAll();
});

const post = (p, b, cookie) => { const r = f.http().post(`${AUTH}${p}`); if (cookie) r.set('Cookie', cookie); return r.send(b); };

let bump = 0;
function nextCode(secret) {
  bump += 1;
  const step = totp.stepNow() + bump;
  return { code: totp.codeAt(secret, step), now: step * 30 * 1000 + 1000 };
}
async function withClock(now, fn) {
  const real = Date.now; Date.now = () => now;
  try { return await fn(); } finally { Date.now = real; }
}
async function appLogin(phone, secret, extra = {}, cookie) {
  const { code, now } = nextCode(secret);
  return withClock(now, () => post('/verify-otp', { phone: `+91${phone}`, code, ...extra }, cookie));
}

// A registered owner with a confirmed app, and the 8 codes returned by the setup.
async function owner() {
  const phone = f.randomPhone(); phones.push(phone);
  const reg = await post('/register', { name: 'Ravi Kumar', business_name: 'Sri Sai PG', phone, email: 'r@example.com', city: 'Hyderabad', expected_properties: 2, accept_terms: true, password: PASSWORD });
  assert.equal(reg.status, 201);
  const { code, now } = nextCode(reg.body.secret);
  const done = await withClock(now, () => post('/register/confirm', { setup_token: reg.body.setup_token, code }));
  assert.equal(done.status, 200);
  return { phone, secret: reg.body.secret, token: done.body.token, codes: done.body.backup_codes };
}
const cookieOf = (res) => {
  const c = (res.headers['set-cookie'] || []).find(x => x.startsWith('crawlup_trusted_device='));
  return c || null;
};
const pair = (setCookie) => setCookie.split(';')[0];

describe('recovery codes', () => {
  it('setup returns 8 unique ABCD-EFGH codes once, stored only as hashes', async () => {
    const o = await owner();
    assert.equal(o.codes.length, 8);
    assert.equal(new Set(o.codes).size, 8);
    for (const c of o.codes) assert.match(c, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const [rows] = await f.fx.query('SELECT b.code_hash, b.used_at FROM `user_backup_code` b JOIN `user` u ON u.id = b.user_id WHERE u.phone = ?', [`+91${o.phone}`]);
    assert.equal(rows.length, 8);
    for (const r of rows) { assert.equal(r.used_at, null); assert.ok(!o.codes.some(c => r.code_hash.includes(c.replace('-', '')))); assert.match(r.code_hash, /^\$2[aby]\$/); }
  });

  it('a recovery code signs in once and never again, and is logged', async () => {
    const o = await owner();
    const first = await post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[0].toLowerCase().replace('-', ' ') });
    assert.equal(first.status, 200);
    assert.ok(first.body.token);
    const again = await post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[0] });
    assert.equal(again.status, 401);
    // The other codes still work, and the used one stays marked used.
    const other = await post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[1] });
    assert.equal(other.status, 200);
    const sec = await f.http().get(`${AUTH}/security`).set('Authorization', `Bearer ${other.body.token}`);
    assert.equal(sec.body.backup_codes_remaining, 6);
    const [log] = await f.fx.query("SELECT l.action FROM `activity_log` l JOIN `user` u ON u.owner_account_id = l.owner_account_id WHERE u.phone = ? AND l.action = 'auth.login_backup_code'", [`+91${o.phone}`]);
    assert.equal(log.length, 2);
  });

  it('a wrong recovery code is refused and counts toward the lockout', async () => {
    const o = await owner();
    for (let i = 0; i < 5; i += 1) assert.equal((await post('/verify-otp', { phone: `+91${o.phone}`, code: 'AAAA-BBBB' })).status, 401);
    // Locked: even a right code is refused now.
    assert.equal((await post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[0] })).status, 429);
  });

  it('two requests with the same code cannot both sign in', async () => {
    const o = await owner();
    const [a, b] = await Promise.all([
      post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[2] }),
      post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[2] }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 401]);
  });

  it('regenerating makes 8 new codes and kills the old ones', async () => {
    const o = await owner();
    const res = await f.http().post(`${AUTH}/backup-codes/regenerate`).set('Authorization', `Bearer ${o.token}`).send({});
    assert.equal(res.status, 201);
    assert.equal(res.body.backup_codes.length, 8);
    assert.equal((await post('/verify-otp', { phone: `+91${o.phone}`, code: o.codes[0] })).status, 401);
    assert.equal((await post('/verify-otp', { phone: `+91${o.phone}`, code: res.body.backup_codes[0] })).status, 200);
  });

  it('is refused without a login', async () => {
    assert.equal((await f.http().post(`${AUTH}/backup-codes/regenerate`).send({})).status, 401);
  });
});

describe('trust this device for 30 days', () => {
  it('sets an HttpOnly SameSite=Lax cookie only when asked, and stores only a hash', async () => {
    const o = await owner();
    const plain = await appLogin(o.phone, o.secret);
    assert.equal(plain.status, 200);
    assert.equal(cookieOf(plain), null);

    const res = await appLogin(o.phone, o.secret, { trust_device: true });
    assert.equal(res.status, 200);
    const c = cookieOf(res);
    assert.ok(c);
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/); assert.match(c, new RegExp(`Max-Age=${30 * 24 * 3600}`));
    assert.ok(!('_trust' in res.body));
    const token = pair(c).split('=')[1];
    const [rows] = await f.fx.query('SELECT t.device_token_hash, t.expires_at FROM `trusted_device` t JOIN `user` u ON u.id = t.user_id WHERE u.phone = ?', [`+91${o.phone}`]);
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].device_token_hash, token);
    assert.match(rows[0].device_token_hash, /^[0-9a-f]{64}$/);
  });

  it('with the cookie a repeat login skips the code; without it, or after it is revoked, the code is required', async () => {
    const o = await owner();
    const trusted = await appLogin(o.phone, o.secret, { trust_device: true });
    const cookie = pair(cookieOf(trusted));

    const ask = await post('/request-otp', { phone: `+91${o.phone}` }, cookie);
    assert.equal(ask.body.method, 'trusted');
    const skip = await post('/login-trusted', { phone: `+91${o.phone}` }, cookie);
    assert.equal(skip.status, 200);
    assert.ok(skip.body.token);

    // No cookie: the app code is asked for, and login-trusted refuses.
    assert.equal((await post('/request-otp', { phone: `+91${o.phone}` })).body.method, 'authenticator');
    assert.equal((await post('/login-trusted', { phone: `+91${o.phone}` })).status, 401);
    assert.equal((await post('/login-trusted', { phone: `+91${o.phone}` }, 'crawlup_trusted_device=' + 'a'.repeat(43))).status, 401);

    // Revoke all: the same cookie stops working.
    const rev = await f.http().post(`${AUTH}/revoke-devices`).set('Authorization', `Bearer ${o.token}`).send({});
    assert.equal(rev.status, 200); assert.equal(rev.body.revoked, 1);
    assert.equal((await post('/login-trusted', { phone: `+91${o.phone}` }, cookie)).status, 401);
    assert.equal((await post('/request-otp', { phone: `+91${o.phone}` }, cookie)).body.method, 'authenticator');
  });

  it('an expired trusted device needs the code again', async () => {
    const o = await owner();
    const cookie = pair(cookieOf(await appLogin(o.phone, o.secret, { trust_device: true })));
    assert.equal((await post('/login-trusted', { phone: `+91${o.phone}` }, cookie)).status, 200);
    await f.fx.query('UPDATE `trusted_device` t JOIN `user` u ON u.id = t.user_id SET t.expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE u.phone = ?', [`+91${o.phone}`]);
    assert.equal((await post('/login-trusted', { phone: `+91${o.phone}` }, cookie)).status, 401);
    assert.equal((await post('/request-otp', { phone: `+91${o.phone}` }, cookie)).body.method, 'authenticator');
  });

  it('expires 30 days after it was trusted', async () => {
    const o = await owner();
    await appLogin(o.phone, o.secret, { trust_device: true });
    const [[r]] = await f.fx.query('SELECT TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), t.expires_at) AS h FROM `trusted_device` t JOIN `user` u ON u.id = t.user_id WHERE u.phone = ?', [`+91${o.phone}`]);
    assert.ok(r.h >= 30 * 24 - 1 && r.h <= 30 * 24);
  });

  it("one person's cookie never works for another phone", async () => {
    const a = await owner(); const b = await owner();
    const cookie = pair(cookieOf(await appLogin(a.phone, a.secret, { trust_device: true })));
    assert.equal((await post('/login-trusted', { phone: `+91${b.phone}` }, cookie)).status, 401);
  });

  it('a new authenticator (admin reset or first setup) ends the trusted browsers and the old codes', async () => {
    const o = await owner();
    const cookie = pair(cookieOf(await appLogin(o.phone, o.secret, { trust_device: true })));
    const setup = require('../src/modules/auth/authenticator.service');
    const [[u]] = await f.fx.query('SELECT `id`, `public_id` FROM `user` WHERE `phone` = ?', [`+91${o.phone}`]);
    const pool = require('../src/db/pool');
    await setup.startSetup(pool, u.id, u.public_id, o.phone, 5);
    assert.equal((await post('/login-trusted', { phone: `+91${o.phone}` }, cookie)).status, 401);
    const [[n]] = await f.fx.query('SELECT COUNT(*) AS n FROM `user_backup_code` WHERE `user_id` = ?', [u.id]);
    assert.equal(Number(n.n), 0);
  });
});

describe('password at sign up, and password login with the app code', () => {
  const pw = (phone, extra = {}, cookie) => { const r = f.http().post(`${AUTH}/login-password`); if (cookie) r.set('Cookie', cookie); return r.send({ phone: `+91${phone}`, password: PASSWORD, ...extra }); };

  it('sign up needs a password of at least 8 characters and stores only its hash', async () => {
    const phone = f.randomPhone(); phones.push(phone);
    const base = { name: 'Ravi Kumar', business_name: 'Sri Sai PG', phone, email: 'r@example.com', city: 'Hyderabad', expected_properties: 2, accept_terms: true };
    assert.equal((await post('/register', base)).status, 400);
    assert.equal((await post('/register', { ...base, password: 'short' })).status, 400);
    assert.equal((await post('/register', { ...base, password: PASSWORD })).status, 201);
    const [[u]] = await f.fx.query('SELECT `password_hash`, `password_changed_at` FROM `user` WHERE `phone` = ?', [`+91${phone}`]);
    assert.match(u.password_hash, /^\$2[aby]\$/); assert.ok(u.password_changed_at);
  });

  it('a wrong password is refused before any code is asked for', async () => {
    const o = await owner();
    assert.equal((await pw(o.phone, { password: 'Wrong-Horse-9' })).status, 401);
  });

  it('password alone is not enough for someone with the app: the code is asked for, then signs in', async () => {
    const o = await owner();
    const first = await pw(o.phone);
    assert.equal(first.status, 200);
    assert.equal(first.body.totp_required, true);
    assert.equal(first.body.token, undefined);
    assert.equal((await pw(o.phone, { code: '000000' })).status, 401);
    const { code, now } = nextCode(o.secret);
    const ok = await withClock(now, () => pw(o.phone, { code }));
    assert.equal(ok.status, 200); assert.ok(ok.body.token);
  });

  it('a recovery code works as the second step, once', async () => {
    const o = await owner();
    assert.equal((await pw(o.phone, { code: o.codes[0] })).status, 200);
    assert.equal((await pw(o.phone, { code: o.codes[0] })).status, 401);
  });

  it('a trusted device skips the code on password login; without the cookie the code is needed', async () => {
    const o = await owner();
    const { code, now } = nextCode(o.secret);
    const first = await withClock(now, () => pw(o.phone, { code, trust_device: true }));
    assert.equal(first.status, 200);
    const cookie = pair(cookieOf(first));
    const skip = await pw(o.phone, {}, cookie);
    assert.equal(skip.status, 200); assert.ok(skip.body.token);
    assert.equal((await pw(o.phone)).body.totp_required, true);
    await f.fx.query('UPDATE `trusted_device` t JOIN `user` u ON u.id = t.user_id SET t.expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE u.phone = ?', [`+91${o.phone}`]);
    assert.equal((await pw(o.phone, {}, cookie)).body.totp_required, true);
  });
});
