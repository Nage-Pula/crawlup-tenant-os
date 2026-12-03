'use strict';

// The platform admin views of registrations and people, opening an account for a host, and the audit trail of both.
// (Moved from registration.test.js when the signup became Google + phone proof; the signup itself is in auth_redesign.test.js.)
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API } = require('./helpers/world');
const kit = require('./helpers/authkit');
const totp = require('../src/modules/platform/totp');

const AUTH = `${API}/auth`;
const phones = [];

after(async () => {
  try {
    await kit.cleanAdmins();
    for (const p of phones) {
      const [u] = await f.fx.query("SELECT `owner_account_id` AS a FROM `user` WHERE `phone` = ? AND `role` = 'owner'", [`+91${p}`]);
      for (const row of u) await f.fx.query('DELETE FROM `owner_account` WHERE `id` = ?', [row.a]);
      await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%${p}`]);
    }
  } finally { await f.closeAll(); }
});

const get = (t, p) => f.http().get(`${API}/platform${p}`).set(f.auth(t));
const admin = async () => (await kit.adminToken('pp')).token;
let bump = 0;
const appCode = (secret) => { bump += 1; const step = totp.stepNow() + bump; return { code: totp.codeAt(secret, step), now: step * 30000 + 1000 }; };
async function withClock(now, fn) { const real = Date.now; Date.now = () => now; try { return await fn(); } finally { Date.now = real; } }

describe('platform admin sees registrations and manages people', () => {
  it('lists registrations with every detail, and filters pending', async () => {
    const t = await admin();
    const done = await kit.makeRegistration({ business: 'Zeta Hostel R1', app: true });
    await kit.makeRegistration({ business: 'Pending Hostel R1', pending: true });
    const all = await get(t, '/registrations?q=Hostel%20R1');
    assert.equal(all.status, 200);
    const mine = all.body.items.find((i) => i.business_name === 'Zeta Hostel R1');
    assert.equal(mine.email, 'ravi@example.com'); assert.equal(mine.city, 'Hyderabad'); assert.equal(mine.phone, done.e164);
    assert.equal(mine.authenticator_confirmed, true);
    assert.equal(mine.signup_pending, false); assert.equal(mine.phone_verified, true); assert.equal(mine.second_step, 'totp');
    const p = await get(t, '/registrations?status=pending&q=Hostel%20R1');
    assert.deepEqual(p.body.items.map((i) => i.business_name), ['Pending Hostel R1']);
    assert.equal(p.body.items[0].signup_pending, true);
  });

  it('refuses a non admin and an owner token', async () => {
    const done = await kit.makeRegistration();
    assert.equal((await f.http().get(`${API}/platform/registrations`)).status, 401);
    assert.equal((await get(f.tokenFor(done), '/registrations')).status, 403);
    assert.equal((await get(f.tokenFor(done), '/users')).status, 403);
    assert.equal((await get(f.tokenFor(done), '/logs')).status, 403);
  });

  it('account page carries the registration, stats count it', async () => {
    const t = await admin();
    await kit.makeRegistration({ business: 'Detail Hostel R1', app: true });
    const list = await get(t, '/registrations?q=Detail%20Hostel%20R1');
    const acc = await get(t, `/accounts/${list.body.items[0].account.public_id}`);
    assert.equal(acc.body.registration.business_name, 'Detail Hostel R1');
    assert.equal(acc.body.users[0].authenticator_confirmed, true);
    assert.equal(acc.body.users[0].google_linked, false);
    const st = await get(t, '/stats');
    assert.ok(st.body.registrations_total >= 1);
    assert.ok(st.body.users_with_authenticator >= 1);
  });

  it('lists users, switches one off, renames one, and a switched off person cannot sign in', async () => {
    const t = await admin();
    const done = await kit.makeRegistration({ name: 'Ravi Kumar' });
    const found = await get(t, `/users?q=${encodeURIComponent(done.phone.slice(-6))}`);
    const u = found.body.items.find((i) => i.name === 'Ravi Kumar');
    assert.ok(u); assert.match(u.phone_masked, /\*+\d{4}$/);
    const renamed = await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({ name: 'Ravi K Renamed' });
    assert.equal(renamed.status, 200);
    assert.equal((await f.fx.query('SELECT `name` FROM `user` WHERE `id` = ?', [done.userId]))[0][0].name, 'Ravi K Renamed');
    const off = await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({ status: 'inactive' });
    assert.equal(off.status, 200);
    assert.equal((await f.http().get(`${AUTH}/me`).set(f.auth(f.tokenFor(done)))).status, 401);
    assert.equal((await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({ status: 'x' })).status, 400);
    assert.equal((await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({})).status, 400);
    assert.equal((await f.http().patch(`${API}/platform/users/${u.public_id}`).set(f.auth(t)).send({ role: 'owner' })).status, 400);
  });

  it('resets an authenticator: the old app stops, the new QR confirms for the person, a reason is required', async () => {
    const t = await admin();
    const done = await kit.makeRegistration({ app: true });
    const found = await get(t, `/users?q=${encodeURIComponent(done.phone.slice(-6))}`);
    const u = found.body.items.find((i) => i.name === 'Ravi Kumar');
    assert.equal((await f.http().post(`${API}/platform/users/${u.public_id}/reset-authenticator`).set(f.auth(t)).send({})).status, 400);
    const r = await f.http().post(`${API}/platform/users/${u.public_id}/reset-authenticator`).set(f.auth(t)).send({ reason: 'Lost phone, ticket 1' });
    assert.equal(r.status, 201);
    assert.notEqual(r.body.secret, done.secret);
    assert.equal(r.body.issuer, 'CrawlUP');
    // the old app no longer works for the person's second step or forgot password
    await f.fx.query("UPDATE `user` SET `whatsapp_status` = 'unavailable' WHERE `id` = ?", [done.userId]);
    const old = appCode(done.secret);
    const oldTry = await withClock(old.now, () => f.http().post(`${AUTH}/forgot-password/reset`).send({ phone: done.e164, code: old.code, password: 'Another-Pass-11' }));
    assert.equal(oldTry.status, 401);
    // the new QR works (the first right code is also a way to set a password)
    const n = appCode(r.body.secret);
    const ok = await withClock(n.now, () => f.http().post(`${AUTH}/forgot-password/reset`).send({ phone: done.e164, code: n.code, password: 'Another-Pass-12' }));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const [rows] = await f.fx.query("SELECT `meta`, `reason` FROM `platform_audit` WHERE `action` = 'user.authenticator_reset' ORDER BY `id` DESC LIMIT 1");
    assert.equal(rows[0].reason, 'Lost phone, ticket 1');
    assert.ok(!JSON.stringify(rows[0].meta || '').includes(r.body.secret));
  });
});

describe('staff and platform additions', () => {
  it('a new staff member gets a QR; with it they set a first password and sign in', async () => {
    const owner = await f.createAccount();
    const phone = f.randomPhone();
    const add = await f.http().post(`${API}/staff`).set(f.auth(f.tokenFor(owner))).send({ name: 'Asha Staff', phone });
    assert.equal(add.status, 201);
    assert.ok(add.body.authenticator.otpauth_uri);
    assert.ok(add.body.authenticator.otpauth_uri.startsWith('otpauth://totp/CrawlUP:'), 'the app shows a product name');
    assert.ok(!/totp\/CrawlUP:%2B91\d{10}\?/.test(add.body.authenticator.otpauth_uri), 'never a lone raw number');
    assert.equal(add.body.staff.has_authenticator, true);
    const { code, now } = appCode(add.body.authenticator.secret);
    const reset = await withClock(now, () => f.http().post(`${AUTH}/forgot-password/reset`).send({ phone, code, password: 'Staff-First-Pass-1' }));
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    const login = await f.http().post(`${AUTH}/login-password`).send({ phone, password: 'Staff-First-Pass-1' });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.role, 'staff');
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%+91${phone}`]);
  });

  it('the owner can make a new QR for staff; staff and other accounts cannot, and the old QR stops', async () => {
    const owner = await f.createAccount();
    const other = await f.createAccount();
    const phone = f.randomPhone();
    const add = await f.http().post(`${API}/staff`).set(f.auth(f.tokenFor(owner))).send({ name: 'Asha Staff', phone });
    const id = add.body.staff.public_id;
    const again = await f.http().post(`${API}/staff/${id}/authenticator`).set(f.auth(f.tokenFor(owner))).send({});
    assert.equal(again.status, 201);
    assert.notEqual(again.body.authenticator.secret, add.body.authenticator.secret);
    const old = appCode(add.body.authenticator.secret);
    assert.equal((await withClock(old.now, () => f.http().post(`${AUTH}/forgot-password/reset`).send({ phone, code: old.code, password: 'Staff-First-Pass-2' }))).status, 401);
    assert.equal((await f.http().post(`${API}/staff/${id}/authenticator`).set(f.auth(f.tokenFor(other))).send({})).status, 404);
    await f.fx.query('DELETE FROM `login_throttle` WHERE `phone` LIKE ?', [`%+91${phone}`]);
  });

  it('the admin opens an account for a host, extends the trial, and the host sets a password with the QR', async () => {
    const t = await admin();
    const body = { business_name: 'Invited PG R1b', name: 'Meena', phone: f.randomPhone(), email: 'meena@example.com', city: 'Chennai', plan: 'pro' };
    phones.push(body.phone);
    const made = await f.http().post(`${API}/platform/accounts`).set(f.auth(t)).send(body);
    assert.equal(made.status, 201);
    assert.ok(made.body.otpauth_uri.includes('CrawlUP:meena%40example.com'), 'the email names the account in the app');
    assert.equal((await f.http().post(`${API}/platform/accounts`).set(f.auth(t)).send({ ...body, phone: f.randomPhone(), plan: 'gold' })).status, 400);
    const ext = await f.http().patch(`${API}/platform/accounts/${made.body.account_public_id}`).set(f.auth(t)).send({ trial_extend_days: 14 });
    assert.equal(ext.status, 200);
    const acc = await f.http().get(`${API}/platform/accounts/${made.body.account_public_id}`).set(f.auth(t));
    assert.equal(acc.body.account.plan, 'pro');
    assert.ok(acc.body.account.trial_ends_at);
    assert.equal(acc.body.registration.business_name, 'Invited PG R1b');
    assert.deepEqual(acc.body.properties, []);
    assert.equal(acc.body.users[0].signup_pending, false, 'an account the admin opened is ready to use');
    const { code, now } = appCode(made.body.secret);
    const reset = await withClock(now, () => f.http().post(`${AUTH}/forgot-password/reset`).send({ phone: body.phone, code, password: 'Host-First-Pass-1' }));
    assert.equal(reset.status, 200, JSON.stringify(reset.body));
    assert.equal((await f.http().post(`${AUTH}/login-password`).send({ phone: body.phone, password: 'Host-First-Pass-1' })).status, 200);
    assert.equal((await f.http().post(`${API}/platform/accounts`).set(f.auth(t)).send(body)).status, 409);
    assert.equal((await f.http().patch(`${API}/platform/accounts/${made.body.account_public_id}`).set(f.auth(t)).send({ trial_extend_days: 0 })).status, 400);
  });
});
