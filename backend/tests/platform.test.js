'use strict';

// Brick PA1: platform super admin and read only support sessions.
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { f, API, call, must, buildWorld, clock } = require('./helpers/world');
const totp = require('../src/modules/platform/totp');
const kit = require('./helpers/authkit');

const adminIds = [];
const accountIdsTouched = new Set();

after(async () => {
  clock(null);
  if (adminIds.length) {
    await f.fx.query('DELETE FROM `platform_audit` WHERE `admin_id` IN (?)', [adminIds]);
    await f.fx.query('DELETE FROM `platform_impersonation` WHERE `admin_id` IN (?)', [adminIds]);
    await f.fx.query('DELETE FROM `platform_admin` WHERE `id` IN (?)', [adminIds]);
  }
  if (accountIdsTouched.size) await f.fx.query('DELETE FROM `platform_audit` WHERE `target_account_id` IN (?)', [[...accountIdsTouched]]);
  await f.closeAll();
});

const PASSWORD = 'Correct-Horse-9';
let seq = 0;
// An admin has an email, a password and an authenticator secret. There is no phone: nothing is ever sent to a platform admin.
async function makeAdmin(over = {}) {
  seq += 1;
  const email = `pa1-admin-${Date.now()}-${seq}@crawlup.test`;
  const secret = totp.newSecret();
  const sealed = over.noAuthenticator ? null : totp.seal(secret);
  const [res] = await f.fx.query('INSERT INTO `platform_admin` (`public_id`, `email`, `name`, `password_hash`, `totp_secret`, `totp_confirmed_at`) VALUES (UUID(), ?, ?, ?, ?, ?)', [email, 'Support Person', bcrypt.hashSync(PASSWORD, 4), sealed, sealed ? new Date() : null]);
  adminIds.push(res.insertId);
  return { email, id: res.insertId, secret, lastStep: null };
}

// The next valid authenticator code. A code is spent once, so each call uses a newer time step (three fit in one 30 second window).
function nextCode(admin) {
  admin.lastStep = admin.lastStep === null ? totp.stepNow() - 1 : admin.lastStep + 1;
  return totp.codeAt(admin.secret, admin.lastStep);
}

const raw = (token) => ({
  get: (p) => f.http().get(`${API}${p}`).set(token ? f.auth(token) : {}),
  post: (p, b = {}) => f.http().post(`${API}${p}`).set(token ? f.auth(token) : {}).send(b),
  patch: (p, b = {}) => f.http().patch(`${API}${p}`).set(token ? f.auth(token) : {}).send(b),
  del: (p, b = {}) => f.http().delete(`${API}${p}`).set(token ? f.auth(token) : {}).send(b),
});

// Email, password and the authenticator code, in one call.
async function login(admin, over = {}) {
  return f.http().post(`${API}/platform/auth/login`).send({ email: over.email === undefined ? admin.email : over.email, password: over.password === undefined ? PASSWORD : over.password, code: over.code === undefined ? nextCode(admin) : over.code });
}

describe('platform login', () => {
  let admin; let wa;
  before(async () => { admin = await makeAdmin(); wa = kit.stubWhatsApp('ok'); });
  after(() => wa.restore());

  it('is off (404) unless PLATFORM_ADMIN_ENABLED is true, and an allowlist hides it from other addresses', async () => {
    process.env.PLATFORM_ADMIN_ENABLED = 'false';
    assert.equal((await f.http().post(`${API}/platform/auth/login`).send({})).status, 404);
    assert.equal((await f.http().get(`${API}/platform/accounts`)).status, 404);
    process.env.PLATFORM_ADMIN_ENABLED = 'true';
    process.env.PLATFORM_ADMIN_IP_ALLOWLIST = '203.0.113.9';
    assert.equal((await f.http().get(`${API}/platform/stats`)).status, 404);
    delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;
    assert.equal((await f.http().get(`${API}/platform/stats`)).status, 401);
  });

  it('password plus a valid authenticator code signs in; the token opens /auth/me', async () => {
    const ok = await login(admin);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(ok.body.token);
    assert.equal((await raw(ok.body.token).get('/platform/auth/me')).status, 200);
    const [[row]] = await f.fx.query('SELECT `last_login_at` FROM `platform_admin` WHERE `id` = ?', [admin.id]);
    assert.ok(row.last_login_at);
  });

  it('sign in needs no code: a wrong password and an unknown admin are the same 401, a stray code is ignored, an admin with no authenticator can sign in', async () => {
    const noApp = await makeAdmin({ noAuthenticator: true });
    const badPw = await login(admin, { password: 'wrong-password' });
    const noSuch = await login(admin, { email: 'nobody@crawlup.test' });
    for (const r of [badPw, noSuch]) { assert.equal(r.status, 401); assert.deepEqual(r.body, { error: 'invalid credentials' }); }
    const noCode = await f.http().post(`${API}/platform/auth/login`).send({ email: admin.email, password: PASSWORD });
    assert.equal(noCode.status, 200, 'no code is needed');
    assert.ok(noCode.body.token);
    assert.equal((await login(admin, { code: '000000' })).status, 200, 'a stray code is ignored');
    assert.equal((await f.http().post(`${API}/platform/auth/login`).send({ email: noApp.email, password: PASSWORD })).status, 200);
    assert.equal((await f.http().post(`${API}/platform/auth/login`).send({ email: admin.email })).status, 400, 'the password is required');
    assert.equal((await f.http().post(`${API}/platform/auth/login`).send({ email: admin.email, password: PASSWORD, owner_account_id: 1 })).status, 400, 'mass assignment guard');
    assert.equal((await f.http().post(`${API}/platform/auth/login`).send({ identifier: admin.email, password: PASSWORD })).status, 400, 'email only, no phone login');
  });

  it('the old two step routes are gone, and no WhatsApp message is attempted on any platform admin path', async () => {
    const [[otpBefore]] = await f.fx.query("SELECT COUNT(*) AS c FROM `auth_otp_code` WHERE `purpose` = 'admin_login'");
    assert.ok([401, 404].includes((await f.http().post(`${API}/platform/auth/verify-otp`).send({ challenge: 'x', code: '123456' })).status), 'no verify-otp step any more');
    const fresh = await makeAdmin();
    await login(fresh); await login(fresh, { code: '000000' }); await login(fresh, { password: 'nope' });
    await f.http().post(`${API}/platform/auth/forgot-password`).send({ email: fresh.email, code: nextCode(fresh), new_password: 'Another-Pass-77' });
    await f.http().post(`${API}/platform/auth/forgot-password`).send({ email: 'nobody@crawlup.test', code: '123456', new_password: 'Another-Pass-77' });
    assert.equal(wa.calls.length, 0, 'login and forgot password never send a WhatsApp message');
    const [[n]] = await f.fx.query("SELECT COUNT(*) AS c FROM `auth_otp_code` WHERE `purpose` = 'admin_login'");
    assert.equal(n.c, otpBefore.c, 'no admin login code is made (rows from older runs of the test database are ignored)');
  });

  it('locks after repeated failures, like the owner login', async () => {
    const victim = await makeAdmin();
    for (let i = 0; i < 5; i += 1) assert.equal((await login(victim, { password: 'wrong-password' })).status, 401);
    const locked = await login(victim);
    assert.equal(locked.status, 429, 'even the right login is refused while locked');
    await f.fx.query("DELETE FROM `login_throttle` WHERE `phone` LIKE 'adm:%'");
  });

  it('writes the logins to platform_audit and no email, password or code into it', async () => {
    const [rows] = await f.fx.query('SELECT * FROM `platform_audit` WHERE `admin_id` = ?', [admin.id]);
    assert.ok(rows.some((r) => r.action === 'admin.login'));
    assert.ok(rows.some((r) => r.action === 'admin.login_failed'));
    assert.ok(!JSON.stringify(rows).includes(admin.email));
  });
});

describe('platform forgot password', () => {
  let wa;
  before(() => { wa = kit.stubWhatsApp('ok'); });
  after(() => { wa.restore(); });
  const reset = (body) => f.http().post(`${API}/platform/auth/forgot-password`).send(body);

  it('a valid authenticator code sets the new password, the old one stops working, and platform_audit gets a row without secrets', async () => {
    const admin = await makeAdmin();
    const code = nextCode(admin);
    const r = await reset({ email: admin.email, code, new_password: 'Brand-New-Pass-1' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { reset: true });
    assert.equal((await login(admin)).status, 401, 'the old password no longer works');
    assert.equal((await login(admin, { password: 'Brand-New-Pass-1' })).status, 200, 'the new password works');
    const [rows] = await f.fx.query("SELECT * FROM `platform_audit` WHERE `admin_id` = ? AND `action` = 'admin.password_reset'", [admin.id]);
    assert.equal(rows.length, 1);
    const text = JSON.stringify(rows);
    for (const secret of [code, 'Brand-New-Pass-1', admin.email, admin.secret]) assert.ok(!text.includes(secret));
    assert.equal(wa.calls.length, 0);
  });

  it('an invalid code, a reused code, an unknown email and an admin with no authenticator all fail the same way and change nothing', async () => {
    const admin = await makeAdmin();
    const noApp = await makeAdmin({ noAuthenticator: true });
    const [[before]] = await f.fx.query('SELECT `password_hash` FROM `platform_admin` WHERE `id` = ?', [admin.id]);
    const tries = [
      await reset({ email: admin.email, code: '000000', new_password: 'Brand-New-Pass-2' }),
      await reset({ email: 'nobody@crawlup.test', code: '123456', new_password: 'Brand-New-Pass-2' }),
      await reset({ email: noApp.email, code: '123456', new_password: 'Brand-New-Pass-2' }),
    ];
    for (const t of tries) { assert.equal(t.status, 401); assert.deepEqual(t.body, { error: 'invalid or expired code' }); }
    const used = nextCode(admin);
    assert.equal((await reset({ email: admin.email, code: used, new_password: 'Brand-New-Pass-3' })).status, 200);
    assert.equal((await reset({ email: admin.email, code: used, new_password: 'Brand-New-Pass-4' })).status, 401, 'a code is spent once');
    const [[after]] = await f.fx.query('SELECT `password_hash` FROM `platform_admin` WHERE `id` = ?', [noApp.id]);
    assert.ok(after.password_hash);
    assert.notEqual(before.password_hash, (await f.fx.query('SELECT `password_hash` FROM `platform_admin` WHERE `id` = ?', [admin.id]))[0][0].password_hash);
    const [[fails]] = await f.fx.query("SELECT COUNT(*) AS c FROM `platform_audit` WHERE `action` = 'admin.password_reset_failed' AND `admin_id` = ?", [admin.id]);
    assert.ok(fails.c >= 2);
  });

  it('refuses a weak new password and unknown fields, and locks after repeated wrong codes', async () => {
    const admin = await makeAdmin();
    assert.equal((await reset({ email: admin.email, code: nextCode(admin), new_password: 'short' })).status, 400);
    assert.equal((await reset({ email: admin.email, code: '123456', new_password: 'Brand-New-Pass-5', role: 'x' })).status, 400);
    for (let i = 0; i < 5; i += 1) assert.equal((await reset({ email: admin.email, code: '000000', new_password: 'Brand-New-Pass-6' })).status, 401);
    assert.equal((await reset({ email: admin.email, code: nextCode(admin), new_password: 'Brand-New-Pass-6' })).status, 429);
    await f.fx.query("DELETE FROM `login_throttle` WHERE `phone` LIKE 'adm:%'");
  });
});

describe('separate principals', () => {
  let w; let admin; let adminToken;
  before(async () => {
    clock('2026-03-15'); w = await buildWorld('Pa'); admin = await makeAdmin();
    adminToken = (await login(admin)).body.token;
  });
  after(f.cleanup);

  it('a platform token is refused by the normal app, and owner, staff and no token are refused on every platform route', async () => {
    for (const p of ['/tenants', '/auth/me', '/properties', '/activity', '/imports']) assert.equal((await raw(adminToken).get(p)).status, 401, p);
    assert.equal((await raw(adminToken).post('/tenants', { name: 'x', phone: '9876500000' })).status, 401);
    const routes = require('./route_registry').filter((r) => r.roles.includes('platform_admin') && !r.path.endsWith('/auth/login') && !r.path.endsWith('/auth/forgot-password'));
    for (const r of routes) {
      const url = r.path.replace(API, '').replace(/:(\w+)/g, () => randomUUID());
      for (const [name, token, want] of [['none', null, 401], ['owner', w.ownerToken, 403], ['staff', w.staffToken, 403]]) {
        const res = await f.http()[r.method.toLowerCase()](`${API}${url}`).set(token ? f.auth(token) : {}).send(r.method === 'GET' ? undefined : {});
        assert.equal(res.status, want, `${r.method} ${r.path} as ${name} gave ${res.status}`);
      }
    }
  });

  it('accounts list and detail show counts and masked phones, never a secret or a numeric id', async () => {
    const list = await raw(adminToken).get(`/platform/accounts?q=${encodeURIComponent('Pa Owner Co')}`);
    assert.equal(list.status, 200);
    const mine = list.body.items.find((a) => a.public_id === w.owner.accountPublicId);
    assert.ok(mine);
    assert.ok(mine.counts.properties >= 3 && mine.counts.users >= 2);
    const detail = await raw(adminToken).get(`/platform/accounts/${w.owner.accountPublicId}`);
    assert.equal(detail.status, 200);
    const text = JSON.stringify(detail.body);
    for (const bad of ['password', 'hash', 'totp', 'token', 'upi', w.owner.phone, '$2a$', '$2b$']) assert.ok(!text.toLowerCase().includes(bad.toLowerCase()), `the detail shows ${bad}`);
    assert.ok(detail.body.users.every((u) => /^\*+\d{4}$/.test(u.phone_masked)));
    assert.equal((await raw(adminToken).get(`/platform/accounts/${randomUUID()}`)).status, 404);
    assert.equal((await raw(adminToken).get('/platform/accounts?plan=gold')).status, 400);
    assert.equal((await raw(adminToken).get('/platform/stats')).body.accounts.total >= 1, true);
    accountIdsTouched.add(w.owner.accountId);
  });

  it('PATCH changes plan, status, limits and flags, is audited with from and to, and refuses anything else', async () => {
    const url = `/platform/accounts/${w.owner.accountPublicId}`;
    const res = await raw(adminToken).patch(url, { plan: 'pro', limits: { max_properties: 5 }, feature_flags: { bulk_import: false } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.changed.sort(), ['feature_flags', 'limits', 'plan']);
    assert.equal(res.body.account.plan, 'pro');
    assert.equal(res.body.account.limits.max_properties, 5);
    const [rows] = await f.fx.query("SELECT * FROM `platform_audit` WHERE `target_account_id` = ? AND `action` = 'account.updated'", [w.owner.accountId]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].meta.changes.plan.from, 'trial');
    assert.equal((await raw(adminToken).patch(url, { plan: 'pro' })).body.changed.length, 0, 'no change, no new audit row');
    for (const bad of [{ name: 'x' }, { plan: 'gold' }, { feature_flags: { unknown: true } }, { limits: { max_units: 0 } }, {}, { password_hash: 'x' }]) assert.equal((await raw(adminToken).patch(url, bad)).status, 400, JSON.stringify(bad));
    assert.equal((await raw(adminToken).patch(`/platform/accounts/${randomUUID()}`, { plan: 'pro' })).status, 404);
    const sus = await raw(adminToken).patch(url, { status: 'suspended' });
    assert.equal(sus.body.account.status, 'suspended');
    assert.equal((await raw(w.ownerToken).get('/tenants')).status, 401, 'a suspended account is out at once');
    await raw(adminToken).patch(url, { status: 'active' });
    const audit = await raw(adminToken).get(`/platform/audit?account_id=${w.owner.accountPublicId}`);
    assert.ok(audit.body.items.length >= 3);
    assert.ok(audit.body.items.every((i) => i.admin && i.admin.public_id));
  });
});

describe('leads for the platform admin', () => {
  let admin; let adminToken; const tag = `plat-leads-${Date.now()}`;
  before(async () => {
    admin = await makeAdmin(); adminToken = (await login(admin)).body.token;
    for (const [n, svc] of [['One', 'rental_saas'], ['Two', 'custom'], ['Three', 'rental_saas']]) {
      await f.fx.query('INSERT INTO `lead` (`public_id`, `name`, `email`, `phone`, `message`, `service`, `source`, `consent`) VALUES (?, ?, ?, ?, ?, ?, \'site\', 1)', [randomUUID(), `Lead ${n}`, `${n.toLowerCase()}@${tag}.example`, '+918142803436', `message ${tag}`, svc]);
    }
  });
  after(async () => { await f.fx.query('DELETE FROM `lead` WHERE `email` LIKE ?', [`%@${tag}.example`]); });

  it('lists the leads newest first with phone and email, filters by service and text, and pages by cursor', async () => {
    const all = await raw(adminToken).get(`/platform/leads?q=${tag}`);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.deepEqual(all.body.items.map((i) => i.name), ['Lead Three', 'Lead Two', 'Lead One']);
    assert.equal(all.body.items[0].phone, '+918142803436');
    assert.ok(all.body.items[0].email.endsWith(`@${tag}.example`));
    assert.ok(all.body.total >= 3);
    assert.ok(!JSON.stringify(all.body).includes('"id"'), 'no numeric id');
    assert.equal((await raw(adminToken).get(`/platform/leads?q=${tag}&service=custom`)).body.items.length, 1);
    const p1 = await raw(adminToken).get(`/platform/leads?q=${tag}&limit=2`);
    assert.equal(p1.body.items.length, 2);
    assert.ok(p1.body.next_cursor);
    const p2 = await raw(adminToken).get(`/platform/leads?q=${tag}&limit=2&before=${p1.body.next_cursor}`);
    assert.deepEqual(p2.body.items.map((i) => i.name), ['Lead One']);
    assert.equal((await raw(adminToken).get('/platform/leads?service=hacking')).status, 400);
    assert.equal((await raw(adminToken).get('/platform/leads?before=nope')).status, 400);
  });

  it('is for platform admins only, and the audit records the view without any lead detail', async () => {
    assert.equal((await raw(null).get('/platform/leads')).status, 401);
    const [rows] = await f.fx.query("SELECT * FROM `platform_audit` WHERE `admin_id` = ? AND `action` = 'leads.viewed'", [admin.id]);
    assert.ok(rows.length >= 1);
    assert.ok(!JSON.stringify(rows).includes('8142803436') && !JSON.stringify(rows).includes(tag));
  });
});

describe('read only support sessions', () => {
  let w; let admin; let adminToken; let support; let session;
  before(async () => {
    clock('2026-03-15'); w = await buildWorld('Ps'); admin = await makeAdmin();
    adminToken = (await login(admin)).body.token;
    accountIdsTouched.add(w.owner.accountId);
    must(await w.o.patch(`/properties/${w.pg.propertyId}/config`, { upi_vpa: 'owner.secret@okaxis', upi_payee_name: 'Secret Payee' }), 200);
  });
  after(f.cleanup);

  it('needs a reason, refuses act as, and starts a read only session with a short expiry', async () => {
    const url = `/platform/accounts/${w.owner.accountPublicId}/impersonate`;
    assert.equal((await raw(adminToken).post(url, {})).status, 400);
    assert.equal((await raw(adminToken).post(url, { reason: 'abc' })).status, 400);
    assert.equal((await raw(adminToken).post(url, { reason: 'ticket 4471', mode: 'act_as' })).status, 403, 'act as is off');
    assert.equal((await raw(adminToken).post(`/platform/accounts/${randomUUID()}/impersonate`, { reason: 'ticket 4471' })).status, 404);
    const res = await raw(adminToken).post(url, { reason: 'ticket 4471: tenant list looks wrong' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    support = res.body.token; session = res.body.session;
    const minutes = (new Date(session.expires_at).getTime() - Date.now()) / 60000;
    assert.ok(minutes > 28 && minutes <= 30.5, `expires in ${minutes} minutes`);
  });

  it('the support token reads the owner screens, shows the banner flag, and hides UPI ids', async () => {
    const me = await raw(support).get('/auth/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.support_session.read_only, true);
    assert.equal((await raw(support).get('/tenants')).status, 200);
    assert.equal((await raw(support).get('/properties')).status, 200);
    const cfg = await raw(support).get(`/properties/${w.pg.propertyId}/config`);
    assert.equal(cfg.status, 200);
    assert.ok(!JSON.stringify(cfg.body).includes('owner.secret@okaxis') && !JSON.stringify(cfg.body).includes('Secret Payee'));
    assert.equal((await w.o.get(`/properties/${w.pg.propertyId}/config`)).body.config.upi_vpa, 'owner.secret@okaxis', 'the owner still sees their own');
  });

  it('every write is 403, and so are secrets like pay links, screenshots and import files', async () => {
    for (const [m, p, b] of [['post', '/tenants', { name: 'X', phone: '9876500555' }], ['patch', `/rooms/${w.pg.roomId}`, { name: 'Z' }], ['post', '/staff', { name: 'S', phone: '9876500556' }], ['patch', '/account/me', { name: 'Y' }], ['post', '/imports', {}], ['post', '/platform/accounts/' + w.owner.accountPublicId + '/impersonate', { reason: 'nested one' }]]) {
      const res = await raw(support)[m](p, b);
      assert.ok([403].includes(res.status), `${m} ${p} gave ${res.status}`);
    }
    assert.equal((await raw(support).get('/tenancies/' + randomUUID() + '/pay-links')).status, 403);
    assert.equal((await raw(support).get('/payment-submissions/' + randomUUID() + '/screenshot')).status, 403);
    assert.equal((await raw(support).get('/imports/' + randomUUID())).status, 403);
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), 0, 'nothing was written');
    assert.equal((await raw(support).get('/platform/stats')).status, 403, 'a support token is not an admin token');
  });

  it('is isolated to its one account and the start wrote the platform audit row and the owner visible Activity line', async () => {
    const other = await buildWorld('Po');
    accountIdsTouched.add(other.owner.accountId);
    const jwt = require('jsonwebtoken');
    const forged = jwt.sign({ sub: other.owner.userPublicId, apub: other.owner.accountPublicId, role: 'owner', imp: session.public_id }, process.env.JWT_SECRET, { expiresIn: '5m' });
    assert.equal((await raw(forged).get('/tenants')).status, 401, 'the session belongs to another account');
    const act = await w.o.get('/activity?action=support.viewed');
    assert.equal(act.status, 200);
    assert.equal(act.body.items.length, 1);
    assert.match(act.body.items[0].summary, /^CrawlUP support viewed your account on .+ IST$/);
    const [rows] = await f.fx.query('SELECT * FROM `platform_audit` WHERE `target_account_id` = ? ORDER BY `id`', [w.owner.accountId]);
    const actions = rows.map((r) => r.action);
    assert.ok(actions.includes('impersonation.started') && actions.includes('impersonation.request') && actions.includes('impersonation.denied'));
    const started = rows.find((r) => r.action === 'impersonation.started');
    assert.equal(started.reason, 'ticket 4471: tenant list looks wrong');
    const req = rows.find((r) => r.action === 'impersonation.request');
    assert.ok(/^\/api\/v1\//.test(req.meta.route) && !/[0-9a-f]{8}-[0-9a-f]{4}/.test(req.meta.route), 'the route has no ids');
  });

  it('ends by the Exit button, after which the token is dead, and writes the end to both logs', async () => {
    const end = await raw(support).post('/platform/impersonation/end', {});
    assert.equal(end.status, 200);
    assert.equal((await raw(support).get('/tenants')).status, 401);
    assert.equal((await raw(support).post('/platform/impersonation/end', {})).status, 401);
    const [rows] = await f.fx.query("SELECT * FROM `platform_audit` WHERE `target_account_id` = ? AND `action` = 'impersonation.ended'", [w.owner.accountId]);
    assert.equal(rows.length, 1);
    const act = await w.o.get('/activity?action=support.ended');
    assert.equal(act.body.items.length, 1);
  });

  it('expires on its own, and an admin can end a session by its id', async () => {
    const url = `/platform/accounts/${w.owner.accountPublicId}/impersonate`;
    const a = (await raw(adminToken).post(url, { reason: 'ticket 4472 expiry' })).body;
    assert.equal((await raw(a.token).get('/tenants')).status, 200);
    await f.fx.query('UPDATE `platform_impersonation` SET `expires_at` = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE `public_id` = ?', [a.session.public_id]);
    assert.equal((await raw(a.token).get('/tenants')).status, 401, 'the session ran out');
    const b = (await raw(adminToken).post(url, { reason: 'ticket 4473 admin end' })).body;
    assert.equal((await raw(adminToken).post('/platform/impersonation/end', { session_id: b.session.public_id })).status, 200);
    assert.equal((await raw(b.token).get('/tenants')).status, 401);
    assert.equal((await raw(adminToken).post('/platform/impersonation/end', { session_id: 'nope' })).status, 400);
  });

  it('platform_audit is append only: no code path updates or deletes it', () => {
    const files = [];
    (function walk(d) { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } }(path.join(__dirname, '..', 'src')));
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(!/(UPDATE|DELETE\s+FROM)\s+`?platform_audit`?/i.test(text), `${path.basename(file)} changes platform_audit`);
    }
  });
});

describe('creating the first admin, and the migration', () => {
  it('the create command refuses without its flag and without a terminal, and makes no admin by itself', async () => {
    // Other test files make admins with a @crawlup.test email at the same time, so only real looking ones are counted.
    const adminCount = () => f.count("SELECT COUNT(*) FROM `platform_admin` WHERE `email` NOT LIKE '%@crawlup.test'");
    const before = await adminCount();
    const run = (env) => spawnSync(process.execPath, ['src/db/create_platform_admin.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, ...env }, encoding: 'utf8', input: '' });
    const noFlag = run({ ALLOW_CREATE_PLATFORM_ADMIN: '' });
    assert.notEqual(noFlag.status, 0);
    assert.match(noFlag.stderr, /ALLOW_CREATE_PLATFORM_ADMIN=true/);
    const noTty = run({ ALLOW_CREATE_PLATFORM_ADMIN: 'true' });
    assert.notEqual(noTty.status, 0);
    assert.match(noTty.stderr, /interactive terminal/);
    assert.equal(await adminCount(), before);
    assert.ok(!fs.readdirSync(path.join(__dirname, '..', '..', 'database', 'seeds')).some((n) => fs.readFileSync(path.join(__dirname, '..', '..', 'database', 'seeds', n), 'utf8').includes('platform_admin')), 'no seed makes an admin');
  });

  it('running 0016 twice is a no-op', () => {
    const run = () => spawnSync(process.execPath, ['src/db/migrate.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env }, encoding: 'utf8' });
    assert.equal(run().status, 0);
    assert.match(run().stdout, /skipped: 0016_platform_admin\.sql/);
  });
});
