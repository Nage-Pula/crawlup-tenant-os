'use strict';

// The tenant app (Brick TA): owner switch, WhatsApp sign in for tenants, the /me routes, isolation between tenants and between owners, and requests both ways.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
const AUTH = `${API}/auth`;

let w; let other; let t1; let t2; let ten1; let ten2; let tok1; let tok2; let phone1; let otherTenant; let otherToken; let tOther;
const phones = [];

// Sign in a tenant through the real password path (audience tenant). A renter the owner enabled is "pending" until they finish registration
// (WhatsApp code, Google, own password: see auth_redesign.test.js), so this helper gives them a password and marks them registered, like a
// renter who existed before the registration step.
const TENANT_PW = 'tenant-pass-123';
async function tenantSignIn(phone, extra = {}) {
  await f.fx.query("UPDATE `user` SET `password_hash` = ?, `signup_pending` = 0 WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync(TENANT_PW, 4), phone]);
  require('../src/middleware/authCache').clear();
  const verified = await f.http().post(`${AUTH}/login-password`).send({ phone, password: TENANT_PW, audience: 'tenant', ...extra });
  return { verified };
}
const as = (token) => call(token);

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Ta');
  other = await buildWorld('Tb');
  t1 = await makeTenant(w.o);
  t2 = await makeTenant(w.o);
  ten1 = await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  ten2 = await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
  otherTenant = await makeTenant(other.o);
  tOther = await makeTenancy(other.o, otherTenant.public_id, { room_id: other.apt.flatId, start_date: '2026-03-01' });
  must(await w.o.post(`/tenants/${t1.public_id}/app-access/enable`, {}), 200);
  must(await w.o.post(`/tenants/${t2.public_id}/app-access/enable`, {}), 200);
  must(await other.o.post(`/tenants/${otherTenant.public_id}/app-access/enable`, {}), 200);
  phone1 = t1.phone;
  for (const t of [t1, t2, otherTenant]) phones.push(t.phone);
  tok1 = (await tenantSignIn(t1.phone)).verified.body.token;
  tok2 = (await tenantSignIn(t2.phone)).verified.body.token;
  otherToken = (await tenantSignIn(otherTenant.phone)).verified.body.token;
});

after(async () => {
  clock(null);
  for (const p of phones) await f.fx.query('DELETE FROM `auth_otp_code` WHERE `phone_e164` = ?', [p]);
  await f.closeAll();
});

describe('owner switch', () => {
  it('shows the state, and only the owner (not staff) can change it', async () => {
    const t = await makeTenant(w.o);
    assert.equal((await w.o.get(`/tenants/${t.public_id}/app-access`)).body.tenant_app.app_access, 'not_enabled');
    assert.equal((await w.s.post(`/tenants/${t.public_id}/app-access/enable`, {})).status, 403);
    const on = await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {});
    assert.equal(on.body.tenant_app.app_access, 'invited');
    assert.match(on.body.invite.text, /Tenant App/);
    assert.ok(on.body.invite.text.includes('/login-tenant?phone='), 'the link opens the login page with the phone filled in');
    assert.ok(!/link your Google account/i.test(on.body.invite.text), 'the old first-time sentence is gone');
    assert.ok(!JSON.stringify(on.body).includes(t.phone), 'no phone in the answer');
    assert.equal((await w.o.post(`/tenants/${t.public_id}/app-access/invite`, {})).status, 200);
    assert.equal((await w.o.post(`/tenants/${t.public_id}/app-access/disable`, {})).body.tenant_app.app_access, 'disabled');
    assert.equal((await w.o.post(`/tenants/${t.public_id}/app-access/invite`, {})).status, 409);
    const [[u]] = await f.fx.query('SELECT u.role, u.two_factor_method FROM `user` u JOIN `tenant` te ON te.user_id = u.id WHERE te.public_id = ?', [t.public_id]);
    assert.equal(u.role, 'tenant');
    assert.equal(u.two_factor_method, null, 'a renter has no second step');
    const [[pend]] = await f.fx.query('SELECT u.signup_pending FROM `user` u JOIN `tenant` te ON te.user_id = u.id WHERE te.public_id = ?', [t.public_id]);
    assert.equal(Number(pend.signup_pending), 0, 'a provisioned renter signs in with the starting password and is then asked for their own (no registration step)');
  });

  it('refuses a phone that already belongs to a team member, and an archived tenant', async () => {
    const clash = await makeTenant(w.o, { phone: w.staff.phone });
    assert.equal((await w.o.post(`/tenants/${clash.public_id}/app-access/enable`, {})).status, 409);
    const a = await makeTenant(w.o);
    must(await w.o.post(`/tenants/${a.public_id}/archive`, {}), 200);
    assert.equal((await w.o.post(`/tenants/${a.public_id}/app-access/enable`, {})).status, 409);
  });

  it('another owner gets 404', async () => {
    for (const p of ['enable', 'disable', 'invite']) assert.equal((await other.o.post(`/tenants/${t1.public_id}/app-access/${p}`, {})).status, 404);
    assert.equal((await other.o.get(`/tenants/${t1.public_id}/app-access`)).status, 404);
  });
});

describe('tenant sign in', () => {
  it('signs a tenant in with a password, the first sign in makes the state active, the session is a tenant one', async () => {
    const [[row]] = await f.fx.query('SELECT app_access FROM `tenant` WHERE public_id = ?', [t1.public_id]);
    assert.equal(row.app_access, 'active');
    const me = await f.http().get(`${API}/auth/me`).set(f.auth(tok1));
    assert.equal(me.body.user.role, 'tenant');
  });

  it('a phone that is not enabled gets the same neutral answer as an unknown one', async () => {
    const t = await makeTenant(w.o); phones.push(t.phone);
    const unknown = await f.http().post(`${AUTH}/login-password`).send({ phone: f.randomPhone(), password: 'whatever-12', audience: 'tenant' });
    const notEnabled = await f.http().post(`${AUTH}/login-password`).send({ phone: t.phone, password: 'whatever-12', audience: 'tenant' });
    assert.equal(unknown.status, 401);
    assert.deepEqual(notEnabled.body, unknown.body);
    const reset = await f.http().post(`${AUTH}/forgot-password/start`).send({ phone: t.phone, audience: 'tenant' });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.devCode, undefined, 'no code is made for a phone that is not enabled');
  });

  it('a disabled or archived tenant cannot sign in, and a disabled one loses the open session', async () => {
    const t = await makeTenant(w.o); phones.push(t.phone);
    must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200);
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    const ok = await tenantSignIn(t.phone);
    assert.equal(ok.verified.status, 200);
    must(await w.o.post(`/tenants/${t.public_id}/app-access/disable`, {}), 200);
    assert.equal((await as(ok.verified.body.token).get('/me/home')).status, 401, 'the open session ends');
    assert.equal((await tenantSignIn(t.phone)).verified.status, 401);
    const reset = await f.http().post(`${AUTH}/forgot-password/start`).send({ phone: t.phone, audience: 'tenant' });
    assert.equal(reset.body.devCode, undefined, 'a disabled tenant gets no code');
    must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200);
    await f.fx.query("UPDATE `tenant` SET `status` = 'archived' WHERE `public_id` = ?", [t.public_id]);
    assert.equal((await tenantSignIn(t.phone)).verified.status, 401);
  });

  it('a tenant login does not work on the owner app paths', async () => {
    const pw = await f.http().post(`${AUTH}/login-password`).send({ phone: phone1, password: TENANT_PW });
    assert.equal(pw.status, 401);
    const reset = await f.http().post(`${AUTH}/forgot-password/start`).send({ phone: phone1 });
    assert.equal(reset.body.devCode, undefined, 'the owner app never makes a code for a renter');
    const gl = await f.http().post(`${AUTH}/google/login`).send({ credential: 'x'.repeat(40) });
    assert.ok([401, 503].includes(gl.status));
  });

  it('tenant, staff and owner tokens stay on their own side', async () => {
    assert.equal((await as(tok1).get('/tenants')).status, 403);
    assert.equal((await as(tok1).get('/tenancies')).status, 403);
    assert.equal((await as(tok1).get('/requests')).status, 403);
    assert.equal((await as(w.ownerToken).get('/me/home')).status, 403);
    assert.equal((await as(w.staffToken).get('/me/home')).status, 403);
    assert.equal((await f.http().get(`${API}/me/home`)).status, 401);
  });
});

describe('my tenancy, dues, pay, history', () => {
  it('home shows only my tenancy, the owner contact, and no internal ids or other tenants', async () => {
    const r = await as(tok1).get('/me/home');
    assert.equal(r.status, 200);
    assert.equal(r.body.tenancies.length, 1);
    assert.equal(r.body.selected.public_id, ten1.public_id);
    assert.equal(r.body.selected.rent_paise, 900000 / 1);
    assert.ok(r.body.owner.phone);
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes(ten2.public_id) && !text.includes(t2.public_id) && !text.includes(t2.name));
  });

  it('dues in paise, pay data with the UPI uri, and a pay link is not needed', async () => {
    await w.o.patch('/account/me', { default_upi_vpa: 'host@okbank', payee_name: 'Host PG' });
    const d = await as(tok1).get('/me/dues');
    assert.equal(d.status, 200);
    assert.equal(d.body.outstanding_paise, d.body.overdue_paise + d.body.pending_paise);
    assert.ok(d.body.charges.length >= 1);
    const p = await as(tok1).get('/me/pay');
    assert.equal(p.body.upi_vpa, 'host@okbank');
    assert.match(p.body.upi_uri, /^upi:\/\/pay\?pa=host@okbank/);
    const h = await as(tok1).get('/me/rent-history');
    assert.equal(h.status, 200);
    assert.ok(Array.isArray(h.body.charges));
  });

  it('tenancy_id picks only my own tenancy: another tenant\'s and another owner\'s are the same 404', async () => {
    for (const path of ['home', 'dues', 'pay', 'payments', 'bills', 'notices', 'requests', 'rent-history', 'payment-submissions']) {
      assert.equal((await as(tok1).get(`/me/${path}?tenancy_id=${ten2.public_id}`)).status, 404, path);
      assert.equal((await as(tok1).get(`/me/${path}?tenancy_id=${tOther.public_id}`)).status, 404, path);
      assert.equal((await as(tok1).get(`/me/${path}?tenancy_id=${randomUUID()}`)).status, 404, path);
      assert.equal((await as(tok1).get(`/me/${path}?tenancy_id=nope`)).status, 400, path);
      assert.equal((await as(tok1).get(`/me/${path}?tenancy_id=${ten1.public_id}`)).status, 200, path);
    }
  });
});

describe('payment claims and receipts', () => {
  it('submits a UTR, rejects a bad one and a duplicate, caps pending, never touches the ledger, owner confirms', async () => {
    assert.equal((await as(tok1).post('/me/payment-submissions', { utr: '123', amount_paise: 1000 })).status, 400);
    const ok = await as(tok1).post('/me/payment-submissions', { utr: '310987654321', amount_paise: 500000 });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.status, 'pending_verification');
    assert.equal(ok.body.utr_number, '********4321');
    assert.equal((await as(tok2).post('/me/payment-submissions', { utr: '310987654321', amount_paise: 500000 })).status, 409, 'same UTR in the account');
    const [[pay]] = await f.fx.query('SELECT COUNT(*) AS c FROM `payment` WHERE `tenancy_id` = (SELECT id FROM tenancy WHERE public_id = ?)', [ten1.public_id]);
    assert.equal(Number(pay.c), 0);
    await as(tok1).post('/me/payment-submissions', { utr: '310987654322', amount_paise: 100 });
    await as(tok1).post('/me/payment-submissions', { utr: '310987654323', amount_paise: 100 });
    assert.equal((await as(tok1).post('/me/payment-submissions', { utr: '310987654324', amount_paise: 100 })).status, 429);
    const list = await as(tok1).get('/me/payment-submissions');
    assert.equal(list.body.items.length, 3);
    assert.ok(!JSON.stringify(list.body).includes('310987654321'), 'UTR is masked');
    assert.equal((await as(tok2).get('/me/payment-submissions')).body.items.length, 0);
    const [[chan]] = await f.fx.query("SELECT channel FROM payment_submission WHERE owner_account_id = ? AND utr_number = '310987654321'", [w.owner.accountId]);
    assert.equal(chan.channel, 'tenant_app');
    const queue = await w.o.get('/payment-submissions');
    const mine = queue.body.submissions.find((s) => s.utr_number === '310987654321');
    must(await w.o.post(`/payment-submissions/${mine.public_id}/approve`, {}), 200);
    const after = await as(tok1).get('/me/payment-submissions');
    assert.equal(after.body.items.find((s) => s.status === 'verified').receipt_no >= 1, true);
  });

  it('payments and receipts are mine only', async () => {
    const rec = must(await w.o.post(`/tenancies/${ten2.public_id}/payments`, { kind: 'rent', amount_paise: 100000, method: 'cash' })).body.payment;
    const own = await as(tok2).get('/me/payments');
    assert.equal(own.body.items.length, 1);
    assert.equal((await as(tok2).get(`/me/payments/${rec.public_id}`)).status, 200);
    assert.equal((await as(tok1).get(`/me/payments/${rec.public_id}`)).status, 404, 'another tenant');
    assert.equal((await as(otherToken).get(`/me/payments/${rec.public_id}`)).status, 404, 'another owner');
    assert.equal((await as(tok1).get('/me/payments')).body.items.some((p) => p.public_id === rec.public_id), false);
    const n = await as(tok2).get('/me/notices');
    assert.ok(n.body.items.some((i) => /Payment of Rs 1000.00/.test(i.text)));
  });

  it('scan-payment answers cleanly when the reader is off, and needs a file', async () => {
    const none = await as(tok1).post('/me/scan-payment', {});
    assert.ok([400, 200].includes(none.status));
    const r = await f.http().post(`${API}/me/scan-payment`).set(f.auth(tok1)).attach('file', PNG, 'pay.png');
    assert.ok(r.status < 500, String(r.status));
  });
});

describe('requests, both ways', () => {
  let reqId;
  it('a tenant creates a request, the owner sees it in the inbox and the activity stream, replies, resolves, the tenant sees it', async () => {
    const made = await f.http().post(`${API}/me/requests`).set(f.auth(tok1)).field('type', 'maintenance').field('text', 'The fan is not working').attach('photo', PNG, 'fan.png');
    assert.equal(made.status, 201, JSON.stringify(made.body));
    reqId = made.body.request.public_id;
    assert.equal(made.body.request.status, 'open');
    assert.equal(made.body.messages.length, 1);
    const inbox = await w.o.get('/requests?status=open');
    assert.ok(inbox.body.items.some((r) => r.public_id === reqId && r.tenant.name === t1.name));
    assert.equal((await w.o.get('/requests/count')).body.count >= 1, true);
    assert.equal((await w.s.get(`/requests/${reqId}`)).status, 200, 'staff can read');
    const act = await w.o.get('/activity');
    const row = act.body.items.find((a) => a.action === 'tenant_request.create');
    assert.ok(row);
    assert.ok(!JSON.stringify(row).includes('fan is not working'), 'the text is not in the activity log');
    const reply = await w.s.post(`/requests/${reqId}/reply`, { text: 'Electrician comes tomorrow' });
    assert.equal(reply.body.request.status, 'in_progress');
    must(await w.o.post(`/requests/${reqId}/status`, { status: 'resolved', note: 'Fan replaced' }), 200);
    const seen = await as(tok1).get(`/me/requests/${reqId}`);
    assert.equal(seen.body.request.status, 'resolved');
    assert.deepEqual(seen.body.messages.map((m) => m.from), ['tenant', 'staff', 'owner']);
    const follow = await as(tok1).post(`/me/requests/${reqId}/reply`, { text: 'Still noisy' });
    assert.equal(follow.body.request.status, 'open', 'a follow up reopens a resolved request');
    assert.equal((await f.http().get(`${API}/me/requests/${reqId}/photo`).set(f.auth(tok1))).status, 200);
    assert.equal((await w.o.get(`/requests/${reqId}/photo`)).status, 200);
  });

  it('validation: type, text, unknown fields, status values', async () => {
    assert.equal((await as(tok1).post('/me/requests', { type: 'bad', text: 'x' })).status, 400);
    assert.equal((await as(tok1).post('/me/requests', { type: 'other', text: '  ' })).status, 400);
    assert.equal((await as(tok1).post('/me/requests', { type: 'other', text: 'x', status: 'resolved' })).status, 400);
    assert.equal((await w.o.post(`/requests/${reqId}/status`, { status: 'nope' })).status, 400);
  });

  it('isolation: another tenant, another owner and the other owner\'s staff get 404', async () => {
    assert.equal((await as(tok2).get(`/me/requests/${reqId}`)).status, 404);
    assert.equal((await as(tok2).post(`/me/requests/${reqId}/reply`, { text: 'hi' })).status, 404);
    assert.equal((await as(tok2).get(`/me/requests/${reqId}/photo`)).status, 404);
    assert.equal((await as(otherToken).get(`/me/requests/${reqId}`)).status, 404);
    assert.equal((await other.o.get(`/requests/${reqId}`)).status, 404);
    assert.equal((await other.o.post(`/requests/${reqId}/reply`, { text: 'hi' })).status, 404);
    assert.equal((await other.o.post(`/requests/${reqId}/status`, { status: 'closed' })).status, 404);
    assert.equal((await other.o.get(`/requests/${reqId}/photo`)).status, 404);
    assert.equal((await as(tok2).get('/me/requests')).body.items.length, 0);
    assert.equal((await other.o.get('/requests')).body.items.length, 0);
    assert.equal((await other.o.get(`/requests?property_id=${w.pg.propertyId}`)).status, 404);
  });

  it('a closed request takes no more follow ups', async () => {
    must(await w.o.post(`/requests/${reqId}/status`, { status: 'closed' }), 200);
    assert.equal((await as(tok1).post(`/me/requests/${reqId}/reply`, { text: 'again' })).status, 409);
  });
});

describe('bills, profile, analytics, ids', () => {
  it('a distributed bill shows my share only, with the breakup, and nobody else\'s', async () => {
    const util = must(await w.o.patch(`/properties/${w.pg.propertyId}/utilities`, { accounts: [
      { utility_type: 'electricity', room_id: w.pg.roomId, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal', pay_url: 'https://pay.example.com/bill' },
    ] }), 200);
    const acct = util.body.utility_accounts.find((u) => u.utility_type === 'electricity').public_id;
    const bill = must(await w.o.post(`/utility-accounts/${acct}/readings`, { period_ym: '2026-03', curr_reading: 50, prev_reading: 0 })).body.bill.public_id;
    must(await w.o.post(`/utility-bills/${bill}/distribute`, {}), 200);
    const mine = await as(tok1).get('/me/bills');
    assert.equal(mine.body.items.length, 1);
    const item = mine.body.items[0];
    assert.equal(item.bill_total_paise, 50000);
    assert.equal(item.my_share_paise, 25000);
    assert.equal(item.pay_url, 'https://pay.example.com/bill');
    assert.match(item.method, /Metered/);
    const text = JSON.stringify(mine.body);
    assert.ok(!text.includes(t2.name) && !text.includes(ten2.public_id));
    assert.equal((await as(otherToken).get('/me/bills')).status, 200);
    assert.equal((await as(otherToken).get(`/me/bills/${bill}/file`)).status, 404, 'another owner');
    assert.equal((await as(tok1).get(`/me/bills/${bill}/file`)).status, 404, 'no file on this bill');
    const dues = await as(tok1).get('/me/dues');
    assert.ok(dues.body.charges.some((c) => c.utility && c.utility.utility_type === 'electricity'));
  });

  it('bills are read only, profile masks phone and id', async () => {
    assert.ok([403, 404].includes((await as(tok1).post('/me/bills', {})).status));
    assert.equal((await as(tok1).get(`/me/bills/${randomUUID()}/file`)).status, 404);
    await w.o.patch(`/tenants/${t1.public_id}`, { id_proof_type: 'aadhaar', id_last4: '4321' });
    const p = await as(tok1).get('/me/profile');
    assert.equal(p.body.profile.id_on_file.masked, 'XXXX 4321');
    assert.ok(!p.body.profile.phone.includes(t1.phone.slice(3, 9)));
    assert.ok(p.body.owner.whatsapp_url.startsWith('https://wa.me/'));
  });

  it('analytics: a tenant may send tenant keys only', async () => {
    const ok = await as(tok1).post('/analytics/track', { events: [{ event_type: 'feature_used', feature_key: 'tenant_pay_opened', session_id: 'sess-tenant-0001' }] });
    assert.equal(ok.status, 202);
    const bad = await as(tok1).post('/analytics/track', { events: [{ event_type: 'feature_used', feature_key: 'dashboard_view', session_id: 'sess-tenant-0001' }] });
    assert.equal(bad.status, 400);
  });

  it('a malformed id in a /me path is a 404 before any login check', async () => {
    assert.equal((await f.http().get(`${API}/me/payments/nope`)).status, 404);
    assert.equal((await f.http().get(`${API}/me/requests/12345`)).status, 404);
  });
});
