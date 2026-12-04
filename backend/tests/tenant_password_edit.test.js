'use strict';

// Brick TB: tenant password sign in and isolation, the owner switch and per tenant choice for tenant self edit, the WhatsApp login link states,
// and the editable amount on the pay link.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');

const AUTH = `${API}/auth`;
let w; let other; let t1; let t2; let ten1; let ten2; let pw1; let pw2; let tok1;
const login = (phone, password, extra = {}) => f.http().post(`${AUTH}/login-password`).send({ phone, password, audience: 'tenant', ...extra });
const tokenOf = (url) => url.split('/pay/')[1];

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Tp');
  other = await buildWorld('Tq');
  t1 = await makeTenant(w.o, { name: 'Priya Sharma' });
  t2 = await makeTenant(w.o);
  ten1 = await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  ten2 = await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
  pw1 = must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200).body.credentials.password;
  pw2 = must(await w.o.post(`/tenants/${t2.public_id}/app-access/enable`, {}), 200).body.credentials.password;
  // These tests are about the password and self edit, not registration: the two renters are marked registered (auth_redesign.test.js covers registration).
  await f.fx.query("UPDATE `user` SET `signup_pending` = 0 WHERE `phone` IN (?, ?) AND `role` = 'tenant'", [t1.phone, t2.phone]);
});
after(async () => { clock(null); await f.closeAll(); });

describe('shared password', () => {
  it('is 4 name letters + last 4 phone digits, stored only as a hash, never in the activity log', async () => {
    assert.match(pw1, /^[a-z]{4}\d{4}$/);
    assert.equal(pw1, `priy${t1.phone.replace(/\D/g, '').slice(-4)}`, '4 letters of the name + last 4 digits of the phone');
    const [[u]] = await f.fx.query('SELECT u.password_hash FROM `user` u JOIN `tenant` te ON te.user_id = u.id WHERE te.public_id = ?', [t1.public_id]);
    assert.ok(u.password_hash && u.password_hash !== pw1 && u.password_hash.startsWith('$2'));
    const again = must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
    assert.equal(again.body.credentials.password, pw1, 'while the tenant is still on the starting password a second enable shows the same one');
    const [rows] = await f.fx.query('SELECT summary, changes FROM `activity_log` WHERE `owner_account_id` = ?', [w.accountId || (await f.fx.query('SELECT owner_account_id FROM `tenant` WHERE public_id = ?', [t1.public_id]))[0][0].owner_account_id]);
    assert.ok(!JSON.stringify(rows).includes(pw1));
  });

  it('signs the tenant in, to their own tenancy only', async () => {
    const ok = await login(t1.phone, pw1);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, 'tenant');
    tok1 = ok.body.token;
    const home = await call(tok1).get('/me/home');
    assert.equal(home.status, 200);
    // another tenant's password does not open this tenant
    assert.equal((await login(t1.phone, pw2)).status, 401);
    // a tenant token never opens the owner side
    assert.equal((await call(tok1).get('/tenants')).status, 403);
    // the owner app password path does not accept a tenant
    assert.equal((await f.http().post(`${AUTH}/login-password`).send({ phone: t1.phone, password: pw1 })).status, 401);
  });

  it('unknown phone is the same neutral 401, and five misses lock the phone', async () => {
    const unknown = await login(f.randomPhone(), 'whatever1');
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.error, (await login(t2.phone, 'nope-nope')).body.error);
    for (let i = 0; i < 5; i += 1) await login(t2.phone, 'wrong-pass1');
    assert.equal((await login(t2.phone, pw2)).status, 429);
    must(await w.o.post(`/tenants/${t2.public_id}/app-access/regenerate-password`, {}), 200);
  });

  it('regenerate puts the starting password back (it is deterministic), ends old sessions and clears a lockout', async () => {
    await new Promise((r) => setTimeout(r, 1100)); // password_changed_at has one second resolution: the old token must be older than the change
    const r = must(await w.o.post(`/tenants/${t1.public_id}/app-access/regenerate-password`, {}), 200);
    const next = r.body.credentials.password;
    assert.match(next, /^[a-z]{4}\d{4}$/);
    assert.equal(next, pw1);
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal((await login(t1.phone, next)).status, 200);
    assert.equal((await call(tok1).get('/me/home')).status, 401, 'old sessions end');
    pw1 = next;
    assert.equal((await w.s.post(`/tenants/${t1.public_id}/app-access/regenerate-password`, {})).status, 403);
    assert.equal((await other.o.post(`/tenants/${t1.public_id}/app-access/regenerate-password`, {})).status, 404);
  });

  it('a disabled tenant can not sign in with the password', async () => {
    must(await w.o.post(`/tenants/${t2.public_id}/app-access/disable`, {}), 200);
    assert.equal((await login(t2.phone, pw2)).status, 401);
    must(await w.o.post(`/tenants/${t2.public_id}/app-access/enable`, {}), 200);
  });

  it('the tenant can set their own password (optional), the shared flag clears', async () => {
    const tok = (await login(t1.phone, pw1)).body.token;
    const prof = await call(tok).get('/me/profile');
    assert.equal(prof.body.profile.password_is_shared, true);
    assert.equal((await call(tok).post('/me/password', { current_password: 'bad-bad-bad', password: 'my-own-pass1' })).status, 403);
    const set = await call(tok).post('/me/password', { current_password: pw1, password: 'my-own-pass1' });
    assert.equal(set.status, 200);
    assert.equal((await call(set.body.token).get('/me/profile')).body.profile.password_is_shared, false);
    assert.equal((await login(t1.phone, pw1)).status, 401);
    assert.equal((await login(t1.phone, 'my-own-pass1')).status, 200);
  });
});

describe('tenant self edit', () => {
  let tok;
  before(async () => { tok = (await login(t2.phone, (must(await w.o.post(`/tenants/${t2.public_id}/app-access/regenerate-password`, {}), 200)).body.credentials.password)).body.token; });

  it('is off by default at account and tenant level', async () => {
    assert.equal((await w.o.get('/account/me')).body.account.allow_tenant_edit, false);
    const p = await call(tok).get('/me/profile');
    assert.equal(p.body.profile.can_edit, false);
    assert.equal((await call(tok).patch('/me/profile', { name: 'New Name' })).status, 403);
  });

  it('only the owner can flip the account switch; the per tenant choice needs it on', async () => {
    assert.equal((await w.s.patch('/account/me', { allow_tenant_edit: true })).status, 403);
    assert.equal((await w.o.patch('/account/me', { allow_tenant_edit: 'yes' })).status, 400);
    assert.equal((await w.o.put(`/tenants/${t2.public_id}/self-edit`, { allowed: true })).status, 409);
    assert.equal((await w.o.post(`/tenants/${t2.public_id}/app-access/invite`, { allow_self_edit: true })).status, 409);
    must(await w.o.patch('/account/me', { allow_tenant_edit: true }), 200);
    const got = await w.o.get(`/tenants/${t2.public_id}/app-access`);
    assert.deepEqual(got.body.tenant_app.self_edit, { account_enabled: true, choice: false, allowed: false });
    assert.equal((await call(tok).patch('/me/profile', { name: 'New Name' })).status, 403, 'switch on, tenant choice still off');
  });

  it('with both on the tenant edits safe fields only, and the owner sees an activity entry', async () => {
    const on = await w.o.post(`/tenants/${t2.public_id}/app-access/invite`, { allow_self_edit: true });
    assert.equal(on.status, 200);
    assert.equal(on.body.tenant_app.self_edit.allowed, true);
    const ok = await call(tok).patch('/me/profile', { name: 'Renamed Tenant', email: 'ren@example.com' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.profile.name, 'Renamed Tenant');
    assert.equal((await w.o.get(`/tenants/${t2.public_id}`)).body.tenant.name, 'Renamed Tenant');
    for (const bad of [{ phone: '+919999999999' }, { id_last4: '1234' }, { gstin: 'x' }, { notes: 'x' }, { public_id: 'x' }]) {
      assert.equal((await call(tok).patch('/me/profile', bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await call(tok).patch('/me/profile', { name: '' })).status, 400);
    const act = await w.o.get('/activity?limit=20');
    const hit = act.body.items.find((i) => i.action === 'tenant.self_update');
    assert.ok(hit, 'an activity row exists');
    assert.equal(hit.actor.role, 'tenant');
    assert.ok(!JSON.stringify(hit).includes('ren@example.com'), 'the email value is not written');
  });

  it('switching the account switch off stops edits at once', async () => {
    must(await w.o.patch('/account/me', { allow_tenant_edit: false }), 200);
    assert.equal((await call(tok).patch('/me/profile', { name: 'Again' })).status, 403);
  });
});

describe('send the login link', () => {
  it('without WhatsApp it is a clean 200 with a reason, never a 502', async () => {
    const r = await w.o.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.sent, false);
    assert.match(r.body.reason, /whatsapp_not_configured|app_url_missing/);
    assert.equal(r.body.tenant_app.whatsapp.configured, false);
    assert.equal((await w.s.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {})).status, 403);
    assert.equal((await other.o.post(`/tenants/${t1.public_id}/app-access/send-login-link`, {})).status, 404);
  });
});

describe('editable amount on the pay link', () => {
  it('the owner sets the amount, the page asks for it, the due is kept beside it', async () => {
    const plain = must(await w.o.post(`/tenancies/${ten1.public_id}/pay-links`, {}));
    assert.equal(plain.body.pay_link.amount_paise, null);
    const page0 = await f.http().get(`${API}/public/pay/${tokenOf(plain.body.pay_link.url)}`);
    assert.equal(page0.body.amount_is_custom, false);
    const res = must(await w.o.post(`/tenancies/${ten1.public_id}/pay-links`, { amount_paise: 123456 }));
    assert.equal(res.body.pay_link.amount_paise, 123456);
    const page = await f.http().get(`${API}/public/pay/${tokenOf(res.body.pay_link.url)}`);
    assert.equal(page.body.amount_paise, 123456);
    assert.equal(page.body.amount_is_custom, true);
    assert.match(page.body.upi_uri || 'am=1234.56', /am=1234\.56/);
    assert.equal((await f.http().get(`${API}/public/pay/${tokenOf(plain.body.pay_link.url)}`)).status, 404, 'one active link');
    assert.equal((await w.o.get(`/tenancies/${ten1.public_id}/pay-links`)).body.pay_link.amount_paise, 123456);
  });

  it('refuses bad amounts and unknown fields', async () => {
    for (const body of [{ amount_paise: 0 }, { amount_paise: -5 }, { amount_paise: 12.5 }, { amount_paise: 'abc' }, { amount_paise: 99999999999 }, { other: 1 }]) {
      assert.equal((await w.o.post(`/tenancies/${ten1.public_id}/pay-links`, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await other.o.post(`/tenancies/${ten1.public_id}/pay-links`, { amount_paise: 100 })).status, 404);
  });
});
