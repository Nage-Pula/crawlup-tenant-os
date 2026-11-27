'use strict';

// Brick R1: self registration, authenticator app sign in, and the platform admin views of them.
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { f, API, buildWorld } = require('./helpers/world');
const totp = require('../src/modules/platform/totp');
void buildWorld;

const AUTH = `${API}/auth`;
const phones = [];
const adminIds = [];
const PASSWORD = 'Correct-Horse-9';

after(async () => {
  if (adminIds.length) {
    await f.fx.query('DELETE FROM `platform_audit` WHERE `admin_id` IN (?)', [adminIds]);
    await f.fx.query('DELETE FROM `platform_admin` WHERE `id` IN (?)', [adminIds]);
  }
  for (const p of phones) {
    const e = `+91${p}`;
    const [[u]] = await f.fx.query('SELECT `owner_account_id` AS a FROM `user` WHERE `phone` = ? LIMIT 1', [e]).catch(() => [[null]]);
    if (u) await f.fx.query('DELETE FROM `owner_account` WHERE `id` = ?', [u.a]);
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%${e}`]);
  }
  await f.closeAll();
});

const form = (over = {}) => {
  const phone = f.randomPhone();
  phones.push(phone);
  return { name: 'Ravi Kumar', business_name: 'Sri Sai PG', phone, email: 'Ravi@Example.com', city: 'Hyderabad', expected_properties: 3, accept_terms: true, password: PASSWORD, ...over };
};
const post = (p, b) => f.http().post(`${AUTH}${p}`).send(b);
const secretOf = (reg) => reg.body.secret;

// Codes are made at a moved clock so a second sign in uses a newer step than the first.
let bump = 0;
function codeFor(secret) {
  bump += 1;
  const step = totp.stepNow() + bump;
  return { code: totp.codeAt(secret, step), now: step * 30 * 1000 + 1000 };
}
async function withClock(now, fn) {
  const real = Date.now; Date.now = () => now;
  try { return await fn(); } finally { Date.now = real; }
}
async function confirmed(over) {
  const body = form(over);
  const reg = await post('/register', body);
  assert.equal(reg.status, 201);
  const { code, now } = codeFor(secretOf(reg));
  const done = await withClock(now, () => post('/register/confirm', { setup_token: reg.body.setup_token, code }));
  assert.equal(done.status, 200);
  return { body, secret: secretOf(reg), token: done.body.token, reg };
}

describe('register', () => {
  it('creates a trial owner account and returns the authenticator setup', async () => {
    const body = form();
    const res = await post('/register', body);
    assert.equal(res.status, 201);
    assert.match(res.body.secret, /^[A-Z2-7]{32}$/);
    assert.match(res.body.otpauth_uri, /^otpauth:\/\/totp\/CrawlUP:/);
    assert.ok(res.body.setup_token);
    const [[u]] = await f.fx.query("SELECT u.role, u.totp_confirmed_at, a.plan, a.status, a.name FROM `user` u JOIN `owner_account` a ON a.id = u.owner_account_id WHERE u.phone = ?", [`+91${body.phone}`]);
    assert.equal(u.role, 'owner'); assert.equal(u.plan, 'trial'); assert.equal(u.name, 'Sri Sai PG'); assert.equal(u.totp_confirmed_at, null);
    const [[r]] = await f.fx.query('SELECT r.email, r.city, r.expected_properties FROM `owner_registration` r JOIN `user` u ON u.id = r.user_id WHERE u.phone = ?', [`+91${body.phone}`]);
    assert.equal(r.email, 'ravi@example.com'); assert.equal(r.city, 'Hyderabad'); assert.equal(r.expected_properties, 3);
  });

  it('the secret is stored sealed, never in the clear', async () => {
    const body = form();
    const res = await post('/register', body);
    const [[u]] = await f.fx.query('SELECT `totp_secret` FROM `user` WHERE `phone` = ?', [`+91${body.phone}`]);
    assert.ok(!u.totp_secret.includes(res.body.secret));
    assert.equal(totp.open(u.totp_secret), res.body.secret);
  });

  it('rejects bad input', async () => {
    for (const over of [{ phone: '123' }, { email: 'nope' }, { name: 'R' }, { city: '' }, { expected_properties: 0 }, { expected_properties: 'x' }, { accept_terms: false }, { accept_terms: undefined }, { extra: 1 }]) {
      const res = await post('/register', form(over));
      assert.equal(res.status, 400, JSON.stringify(over));
    }
  });

  it('refuses a phone that already has an owner account', async () => {
    const done = await confirmed();
    const again = await post('/register', { ...done.body });
    assert.equal(again.status, 409);
  });

  it('lets a person who never confirmed start again, with a new secret', async () => {
    const body = form();
    const a = await post('/register', body);
    const b = await post('/register', { ...body, city: 'Pune' });
    assert.equal(b.status, 201);
    assert.notEqual(a.body.secret, b.body.secret);
    const [[c]] = await f.fx.query('SELECT COUNT(*) AS c FROM `user` WHERE `phone` = ?', [`+91${body.phone}`]);
    assert.equal(Number(c.c), 1);
  });
});

describe('confirm and authenticator sign in', () => {
  it('a right first code activates the app and signs in', async () => {
    const done = await confirmed();
    const me = await f.http().get(`${AUTH}/me`).set(f.auth(done.token));
    assert.equal(me.status, 200);
    assert.equal(me.body.user.has_authenticator, true);
    assert.equal(me.body.user.role, 'owner');
  });

  it('a wrong code is refused and the setup token is not a sign in token', async () => {
    const reg = await post('/register', form());
    const bad = await post('/register/confirm', { setup_token: reg.body.setup_token, code: '000000' });
    assert.equal(bad.status, 401);
    const me = await f.http().get(`${AUTH}/me`).set(f.auth(reg.body.setup_token));
    assert.equal(me.status, 401);
    const junk = await post('/register/confirm', { setup_token: 'abc', code: '123456' });
    assert.equal(junk.status, 401);
  });

  it('request-otp says authenticator and sends no text code; the app code signs in', async () => {
    const done = await confirmed();
    const req = await post('/request-otp', { phone: done.body.phone });
    assert.equal(req.status, 200);
    assert.equal(req.body.method, 'authenticator');
    assert.equal(req.body.devCode, undefined);
    const rows = await f.count('SELECT COUNT(*) AS c FROM `otp_code` WHERE `phone` = ?', [`+91${done.body.phone}`]);
    assert.equal(rows, 0);
    const { code, now } = codeFor(done.secret);
    const res = await withClock(now, () => post('/verify-otp', { phone: done.body.phone, code }));
    assert.equal(res.status, 200);
    assert.ok(res.body.token);
  });

  it('a code cannot be used twice', async () => {
    const done = await confirmed();
    const { code, now } = codeFor(done.secret);
    const first = await withClock(now, () => post('/verify-otp', { phone: done.body.phone, code }));
    assert.equal(first.status, 200);
    const second = await withClock(now, () => post('/verify-otp', { phone: done.body.phone, code }));
    assert.equal(second.status, 401);
  });

  it('wrong codes lock the phone after five tries', async () => {
    const done = await confirmed();
    for (let i = 0; i < 5; i += 1) assert.equal((await post('/verify-otp', { phone: done.body.phone, code: '000000' })).status, 401);
    const { code, now } = codeFor(done.secret);
    const locked = await withClock(now, () => post('/verify-otp', { phone: done.body.phone, code }));
    assert.equal(locked.status, 429);
  });

  it('a signed in owner without the app can set it up, and cannot do it twice', async () => {
    const acct = await f.createAccount();
    const token = f.tokenFor(acct);
    const setup = await f.http().post(`${AUTH}/authenticator/setup`).set(f.auth(token)).send({});
    assert.equal(setup.status, 201);
    assert.ok(setup.body.otpauth_uri);
    const { code, now } = codeFor(setup.body.secret);
    const done = await withClock(now, () => post('/register/confirm', { setup_token: setup.body.setup_token, code }));
    assert.equal(done.status, 200);
    const again = await f.http().post(`${AUTH}/authenticator/setup`).set(f.auth(token)).send({});
    assert.equal(again.status, 409);
    const req = await post('/request-otp', { phone: acct.phone });
    assert.equal(req.body.method, 'authenticator');
  });

  it('a phone without the app still gets the texted code', async () => {
    const acct = await f.createAccount();
    const req = await post('/request-otp', { phone: acct.phone });
    assert.equal(req.body.method, 'sms');
    assert.match(req.body.devCode, /^\d{6}$/);
  });
});

describe('platform admin sees registrations and manages people', () => {
  async function admin() {
    const secret = totp.newSecret();
    const email = `r1-admin-${Date.now()}-${Math.floor(Math.random() * 1e6)}@crawlup.test`;
    const [res] = await f.fx.query('INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`) VALUES (UUID(), ?, ?, ?, ?)', [email, 'Ops', bcrypt.hashSync(PASSWORD, 4), totp.seal(secret)]);
    adminIds.push(res.insertId);
    const step = totp.stepNow() + 1000 + adminIds.length;
    const login = await withClock(step * 30000 + 1000, () => f.http().post(`${API}/platform/auth/login`).send({ email, password: PASSWORD, totp: totp.codeAt(secret, step) }));
    assert.equal(login.status, 200);
    return login.body.token;
  }
  const get = (t, p) => f.http().get(`${API}/platform${p}`).set(f.auth(t));

  it('lists registrations with every detail, and filters pending', async () => {
    const t = await admin();
    const done = await confirmed({ business_name: 'Zeta Hostel R1' });
    const pending = form({ business_name: 'Pending Hostel R1' });
    await post('/register', pending);
    const all = await get(t, '/registrations?q=Hostel%20R1');
    assert.equal(all.status, 200);
    const mine = all.body.items.find((i) => i.business_name === 'Zeta Hostel R1');
    assert.equal(mine.email, 'ravi@example.com'); assert.equal(mine.city, 'Hyderabad'); assert.equal(mine.phone, `+91${done.body.phone}`);
    assert.equal(mine.authenticator_confirmed, true);
    const p = await get(t, '/registrations?status=pending&q=Hostel%20R1');
    assert.deepEqual(p.body.items.map((i) => i.business_name), ['Pending Hostel R1']);
  });

  it('refuses a non admin and an owner token', async () => {
    const done = await confirmed();
    assert.equal((await f.http().get(`${API}/platform/registrations`)).status, 401);
    assert.equal((await get(done.token, '/registrations')).status, 403);
    assert.equal((await get(done.token, '/users')).status, 403);
  });

  it('account page carries the registration, stats count it', async () => {
    const t = await admin();
    await confirmed({ business_name: 'Detail Hostel R1' });
    const list = await get(t, '/registrations?q=Detail%20Hostel%20R1');
    const acc = await get(t, `/accounts/${list.body.items[0].account.public_id}`);
    assert.equal(acc.body.registration.business_name, 'Detail Hostel R1');
    assert.equal(acc.body.users[0].authenticator_confirmed, true);
    const st = await get(t, '/stats');
    assert.ok(st.body.registrations_7d >= 1);
    assert.ok(st.body.users_with_authenticator >= 1);
  });

  it('lists users, switches one off, and a switched off person cannot sign in', async () => {
    const t = await admin();
    const done = await confirmed();
    const found = await get(t, `/users?q=${encodeURIComponent(done.body.phone.slice(-6))}`);
    const u = found.body.items.find((i) => i.name === 'Ravi Kumar');
    assert.ok(u); assert.match(u.phone_masked, /\*+\d{4}$/);
    const off = await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({ status: 'inactive' });
    assert.equal(off.status, 200);
    const me = await f.http().get(`${AUTH}/me`).set(f.auth(done.token));
    assert.equal(me.status, 401);
    const bad = await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({ status: 'x' });
    assert.equal(bad.status, 400);
  });

  it('resets an authenticator: old code stops, the new QR works, a reason is required', async () => {
    const t = await admin();
    const done = await confirmed();
    const found = await get(t, `/users?q=${encodeURIComponent(done.body.phone.slice(-6))}`);
    const u = found.body.items.find((i) => i.name === 'Ravi Kumar');
    const noReason = await f.http().post(`${API}/platform/users/${u.public_id}/reset-authenticator`).set(f.auth(t)).send({});
    assert.equal(noReason.status, 400);
    const r = await f.http().post(`${API}/platform/users/${u.public_id}/reset-authenticator`).set(f.auth(t)).send({ reason: 'Lost phone, ticket 1' });
    assert.equal(r.status, 201);
    assert.notEqual(r.body.secret, done.secret);
    const old = codeFor(done.secret);
    const oldTry = await withClock(old.now, () => post('/verify-otp', { phone: done.body.phone, code: old.code }));
    assert.equal(oldTry.status, 401);
    const n = codeFor(r.body.secret);
    const ok = await withClock(n.now, () => post('/register/confirm', { setup_token: r.body.setup_token, code: n.code }));
    assert.equal(ok.status, 200);
    const [rows] = await f.fx.query("SELECT `meta`, `reason` FROM `platform_audit` WHERE `action` = 'user.authenticator_reset' ORDER BY `id` DESC LIMIT 1");
    assert.equal(rows[0].reason, 'Lost phone, ticket 1');
    assert.ok(!JSON.stringify(rows[0].meta || '').includes(r.body.secret));
  });
});

describe('staff and platform additions (R1b)', () => {
  const adminToken = async () => {
    const secret = totp.newSecret();
    const email = `r1b-admin-${Date.now()}-${Math.floor(Math.random() * 1e6)}@crawlup.test`;
    const [res] = await f.fx.query('INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`) VALUES (UUID(), ?, ?, ?, ?)', [email, 'Ops', bcrypt.hashSync(PASSWORD, 4), totp.seal(secret)]);
    adminIds.push(res.insertId);
    const step = totp.stepNow() + 3000 + adminIds.length;
    const login = await withClock(step * 30000 + 1000, () => f.http().post(`${API}/platform/auth/login`).send({ email, password: PASSWORD, totp: totp.codeAt(secret, step) }));
    return login.body.token;
  };

  it('a new staff member gets a QR, and their first app code signs them in with no text', async () => {
    const owner = await f.createAccount();
    const phone = f.randomPhone();
    const add = await f.http().post(`${API}/staff`).set(f.auth(f.tokenFor(owner))).send({ name: 'Asha Staff', phone });
    assert.equal(add.status, 201);
    assert.ok(add.body.authenticator.otpauth_uri);
    assert.equal(add.body.staff.has_authenticator, true);
    assert.equal(add.body.authenticator.setup_token, undefined);
    const req = await post('/request-otp', { phone });
    assert.equal(req.body.method, 'authenticator');
    const { code, now } = codeFor(add.body.authenticator.secret);
    const res = await withClock(now, () => post('/verify-otp', { phone, code }));
    assert.equal(res.status, 200);
    assert.equal(res.body.user.role, 'staff');
    const [[u]] = await f.fx.query('SELECT `totp_confirmed_at` FROM `user` WHERE `phone` = ?', [`+91${phone}`]);
    assert.ok(u.totp_confirmed_at);
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%+91${phone}`]);
  });

  it('the owner can make a new QR for staff, staff and other accounts cannot', async () => {
    const owner = await f.createAccount();
    const other = await f.createAccount();
    const phone = f.randomPhone();
    const add = await f.http().post(`${API}/staff`).set(f.auth(f.tokenFor(owner))).send({ name: 'Asha Staff', phone });
    const id = add.body.staff.public_id;
    const again = await f.http().post(`${API}/staff/${id}/authenticator`).set(f.auth(f.tokenFor(owner))).send({});
    assert.equal(again.status, 201);
    assert.notEqual(again.body.authenticator.secret, add.body.authenticator.secret);
    const old = codeFor(add.body.authenticator.secret);
    assert.equal((await withClock(old.now, () => post('/verify-otp', { phone, code: old.code }))).status, 401);
    assert.equal((await f.http().post(`${API}/staff/${id}/authenticator`).set(f.auth(f.tokenFor(other))).send({})).status, 404);
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%+91${phone}`]);
  });

  it('the admin opens an account for a host, extends the trial, and sees properties', async () => {
    const t = await adminToken();
    const body = { business_name: 'Invited PG R1b', name: 'Meena', phone: f.randomPhone(), email: 'meena@example.com', city: 'Chennai', plan: 'pro' };
    phones.push(body.phone);
    const made = await f.http().post(`${API}/platform/accounts`).set(f.auth(t)).send(body);
    assert.equal(made.status, 201);
    assert.ok(made.body.otpauth_uri);
    const bad = await f.http().post(`${API}/platform/accounts`).set(f.auth(t)).send({ ...body, phone: f.randomPhone(), plan: 'gold' });
    assert.equal(bad.status, 400);
    const ext = await f.http().patch(`${API}/platform/accounts/${made.body.account_public_id}`).set(f.auth(t)).send({ trial_extend_days: 14 });
    assert.equal(ext.status, 200);
    const acc = await f.http().get(`${API}/platform/accounts/${made.body.account_public_id}`).set(f.auth(t));
    assert.equal(acc.body.account.plan, 'pro');
    assert.ok(acc.body.account.trial_ends_at);
    assert.equal(acc.body.registration.business_name, 'Invited PG R1b');
    assert.deepEqual(acc.body.properties, []);
    const { code, now } = codeFor(made.body.secret);
    const login = await withClock(now, () => post('/verify-otp', { phone: body.phone, code }));
    assert.equal(login.status, 200);
    const dup = await f.http().post(`${API}/platform/accounts`).set(f.auth(t)).send(body);
    assert.equal(dup.status, 409);
    assert.equal((await f.http().patch(`${API}/platform/accounts/${made.body.account_public_id}`).set(f.auth(t)).send({ trial_extend_days: 0 })).status, 400);
  });
});
