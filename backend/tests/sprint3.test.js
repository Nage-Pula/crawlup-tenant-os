'use strict';

// Sprint 3: the tenant onboarding form builder and its public form, the first time login message with the starting password, and the WhatsApp hub
// (templates with variables, Meta submit and sync, targeted sends with a preview, the host's own bot menu rows). WhatsApp itself is stubbed at fetch:
// nothing here reaches Meta.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');
const config = require('../src/config/env');
const { processPayload } = require('../src/modules/whatsapp_webhook/webhook.service');

const AUTH = `${API}/auth`;
const TENANT_PW = 'tenant-pass-123';
const digits = (p) => String(p).replace(/\D/g, '');

// ---- WhatsApp stub (fetch) ----
const saved = {};
let wire = [];
let metaCalls = [];
let metaStatus = 'PENDING';
function whatsappOn() {
  saved.fetch = global.fetch;
  saved.tok = process.env.WHATSAPP_ACCESS_TOKEN;
  saved.id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  saved.waba = process.env.WHATSAPP_WABA_ID;
  saved.url = config.TENANT_APP_URL;
  process.env.WHATSAPP_ACCESS_TOKEN = 'x';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '1';
  process.env.WHATSAPP_WABA_ID = '999';
  config.TENANT_APP_URL = 'https://tenant.test.example/my';
  wire = []; metaCalls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('/message_templates')) {
      metaCalls.push({ method: init.method, url: String(url), body: init.body ? JSON.parse(init.body) : null });
      if (init.method === 'POST') return { ok: true, status: 200, json: async () => ({ id: 'meta-tpl-1', status: 'PENDING', category: 'UTILITY' }) };
      const name = new URL(String(url)).searchParams.get('name');
      return { ok: true, status: 200, json: async () => ({ data: [{ name, status: metaStatus, id: 'meta-tpl-1', rejected_reason: metaStatus === 'REJECTED' ? 'INVALID_FORMAT' : 'NONE' }] }) };
    }
    wire.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
}
function whatsappOff() {
  global.fetch = saved.fetch;
  for (const [k, v] of [['WHATSAPP_ACCESS_TOKEN', saved.tok], ['WHATSAPP_PHONE_NUMBER_ID', saved.id], ['WHATSAPP_WABA_ID', saved.waba]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  config.TENANT_APP_URL = saved.url;
}
const sentTo = (phone) => wire.filter((m) => m.to === digits(phone));
const openWindow = (phone) => f.fx.query('INSERT INTO `whatsapp_last_inbound` (`phone`, `last_inbound_at`) VALUES (?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE `last_inbound_at` = UTC_TIMESTAMP()', [digits(phone)]);
const closeWindow = (phone) => f.fx.query('DELETE FROM `whatsapp_last_inbound` WHERE `phone` = ?', [digits(phone)]);

async function tenantLogin(phone, password = TENANT_PW) {
  return f.http().post(`${AUTH}/login-password`).send({ phone, password, audience: 'tenant' });
}
const join = (slug) => f.http().get(`${API}/public/join/${slug}`);
const submit = (slug, answers) => f.http().post(`${API}/public/join/${slug}`).send({ answers });

after(async () => { clock(null); await f.closeAll(); });

describe('onboarding form builder', () => {
  let w; let pgForm; let aptForm;
  before(async () => { clock('2026-03-15'); w = await buildWorld('S3a'); });

  it('lists every tenant and stay field in groups, and words the unit picker by property type', async () => {
    const pg = must(await w.o.get('/onboarding-forms/catalog?property_type=pg'), 200).body;
    assert.deepEqual(pg.groups.map((g) => g.key), ['identity', 'kyc', 'stay']);
    const keys = pg.fields.map((x) => x.key);
    for (const k of ['full_name', 'mobile', 'email', 'emergency_name', 'emergency_phone', 'gender', 'dob', 'id_proof_type', 'id_number', 'occupation', 'company_or_college', 'work_shift', 'vehicle_number', 'home_address', 'property', 'unit', 'move_in_date', 'agreed_rent', 'deposit_paid', 'deposit_utr', 'notes']) assert.ok(keys.includes(k), k);
    assert.equal(pg.fields.find((x) => x.key === 'unit').label, 'Room / bed');
    assert.equal(must(await w.o.get('/onboarding-forms/catalog?property_type=residential'), 200).body.fields.find((x) => x.key === 'unit').label, 'Flat');
    assert.equal((await w.s.get('/onboarding-forms/catalog')).status, 403, 'owner only');
  });

  it('saves which fields are included and required, forces the locked ones, and refuses anything unknown', async () => {
    const r = must(await w.o.post('/onboarding-forms', {
      property_id: w.pg.propertyId, title: 'Join PG',
      fields: [{ key: 'email', included: true, required: true }, { key: 'occupation', included: true }, { key: 'unit', included: true, required: true }, { key: 'move_in_date', included: true, required: true }, { key: 'id_number', included: true }, { key: 'id_proof_type', included: true }, { key: 'home_address', included: true }],
    })).body.form;
    pgForm = r;
    assert.match(r.link, /\/join\/[A-Za-z0-9_-]{10,}$/);
    const by = Object.fromEntries(r.fields.map((x) => [x.key, x]));
    assert.deepEqual([by.full_name.included, by.full_name.required, by.mobile.required, by.property.included], [true, true, true, true], 'locked fields are always on');
    assert.deepEqual([by.email.required, by.occupation.required, by.vehicle_number.included], [true, false, false]);
    assert.equal((await w.o.post('/onboarding-forms', { property_id: w.pg.propertyId, fields: [{ key: 'blood_group', included: true }] })).status, 400);
    assert.equal((await w.o.post('/onboarding-forms', { property_id: w.pg.propertyId, fields: [{ key: 'agreed_rent', included: true }] })).status, 400, 'an agreed rent needs a value');
    assert.equal((await w.o.post('/onboarding-forms', { property_id: w.pg.propertyId, evil: 1 })).status, 400);
    aptForm = must(await w.o.post('/onboarding-forms', { property_id: w.apt.propertyId, fields: [{ key: 'unit', included: true, required: true }, { key: 'agreed_rent', included: true, value: 18000 }] })).body.form;
    assert.equal(aptForm.property.type, 'residential');
    assert.equal(aptForm.fields.find((x) => x.key === 'agreed_rent').value, 18000);
  });

  it('builds the link on APP_BASE_URL (where /join is served), and deletes a form so its link stops working', async () => {
    const savedApp = config.TENANT_APP_URL;
    try {
      config.TENANT_APP_URL = 'https://marketing.test.example';
      const made = must(await w.o.post('/onboarding-forms', { property_id: w.pg.propertyId, title: 'Temp form' })).body.form;
      assert.ok(made.link.startsWith('https://app.test.example/join/'), `link is on the APP_BASE_URL origin, got ${made.link}`);
      assert.equal(must(await join(made.slug), 200).status, 200);
      assert.equal((await w.s.del(`/onboarding-forms/${made.public_id}`)).status, 403, 'owner only');
      must(await w.o.del(`/onboarding-forms/${made.public_id}`), 200);
      assert.equal((await join(made.slug)).status, 404);
      assert.equal((await w.o.get(`/onboarding-forms/${made.public_id}`)).status, 404);
    } finally { config.TENANT_APP_URL = savedApp; }
  });

  it('shows the public page only what was included, with the free beds of a PG and the free flats of an apartment', async () => {
    const slug = pgForm.slug;
    const page = must(await join(slug), 200).body;
    assert.equal(page.property.name, 'S3a PG');
    assert.deepEqual(page.fields.map((x) => x.key), ['full_name', 'mobile', 'email', 'id_proof_type', 'id_number', 'occupation', 'home_address', 'property', 'unit', 'move_in_date']);
    assert.equal(page.fields.find((x) => x.key === 'unit').label, 'Room / bed');
    const room101 = page.units.find((u) => u.name === '101');
    assert.equal(room101.mode, 'bed');
    assert.equal(room101.beds.length, 2);
    assert.ok(!JSON.stringify(page).includes('"id":1'), 'no internal ids');
    const apt = must(await join(aptForm.slug), 200).body;
    assert.deepEqual(apt.units.map((u) => [u.name, u.mode]).sort(), [['301', 'unit'], ['302', 'unit']]);
    assert.equal(apt.unit_words.unit, 'Flat');
    assert.equal(apt.fields.find((x) => x.key === 'agreed_rent').value_rupees, 18000);
    assert.equal((await join('x'.repeat(12))).status, 404);
    assert.equal((await join(`${slug}x`)).status, 404);
  });
});

describe('public form: submit once, tenant appears in /tenants, host edits sync to the tenant app', () => {
  let w; let other; let form; let phone; let sub; let tenant;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S3b');
    other = await buildWorld('S3c');
    form = must(await w.o.post('/onboarding-forms', {
      property_id: w.pg.propertyId,
      fields: [{ key: 'email', included: true }, { key: 'emergency_name', included: true }, { key: 'emergency_phone', included: true }, { key: 'gender', included: true }, { key: 'dob', included: true },
        { key: 'id_proof_type', included: true }, { key: 'id_number', included: true, required: true }, { key: 'occupation', included: true }, { key: 'company_or_college', included: true }, { key: 'work_shift', included: true },
        { key: 'vehicle_number', included: true }, { key: 'home_address', included: true }, { key: 'unit', included: true, required: true }, { key: 'move_in_date', included: true, required: true },
        { key: 'deposit_paid', included: true }, { key: 'deposit_utr', included: true }, { key: 'notes', included: true }],
    })).body.form;
    phone = f.randomPhone();
  });

  const answers = () => ({
    full_name: 'Kavya Reddy', mobile: phone, email: 'kavya@example.com', emergency_name: 'Ravi Reddy', emergency_phone: '9876543210', gender: 'female', dob: '1999-05-20',
    id_proof_type: 'aadhaar', id_number: '1234 5678 9012', occupation: 'Engineer', company_or_college: 'Acme', work_shift: 'day', vehicle_number: 'TS09AB1234', home_address: '12 Main Road, Hyderabad',
    unit: w.pg.bedB, move_in_date: '2026-03-10', deposit_paid: '5000', deposit_utr: '123456789012', notes: 'Near the window please',
  });

  it('rejects a bad submission: missing required, unknown field, bad value, a bed of another property, a taken bed', async () => {
    const a = answers();
    assert.equal((await submit(form.slug, { ...a, id_number: '' })).status, 400);
    assert.equal((await submit(form.slug, { ...a, shoe_size: '9' })).status, 400, 'a field that is not on the form');
    assert.equal((await submit(form.slug, { ...a, property: 'x' })).status, 400, 'the property is locked');
    assert.equal((await submit(form.slug, { ...a, mobile: '12345' })).status, 400);
    assert.equal((await submit(form.slug, { ...a, gender: 'robot' })).status, 400);
    assert.equal((await submit(form.slug, { ...a, move_in_date: '1999-01-01' })).status, 400);
    assert.equal((await submit(form.slug, { ...a, unit: w.apt.flatId })).status, 400, 'a flat of another property');
    assert.equal((await submit(form.slug, { ...a, unit: randomUUID() })).status, 400);
    assert.equal((await f.http().post(`${API}/public/join/${form.slug}`).send({ answers: a, owner_account_id: 1 })).status, 400);
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), 0, 'a refused submission leaves nothing behind');
  });

  it('creates the tenant and the stay at once, shows "Onboarded via Form" in /tenants, and rings the bell', async () => {
    const r = must(await submit(form.slug, answers()), 201).body;
    sub = r;
    assert.match(r.reference, /^ON-[0-9A-F]{8}$/);
    assert.equal(r.property_name, 'S3b PG');
    assert.equal(r.locked, true);

    const list = must(await w.o.get('/tenants'), 200).body.tenants;
    tenant = list.find((t) => t.name === 'Kavya Reddy');
    assert.ok(tenant, 'in /tenants right away');
    assert.equal(tenant.onboarded_via_form, true);
    assert.equal(tenant.occupation, 'Engineer');
    assert.equal(tenant.gender, 'female');
    assert.equal(tenant.date_of_birth, '1999-05-20');
    assert.equal(tenant.id_last4, '9012', 'only the last 4 of the ID number');
    assert.equal(tenant.id_proof_type, 'aadhaar');
    assert.equal(tenant.current_tenancy.unit.label, '101 / ' + tenant.current_tenancy.unit.bed.label);
    assert.equal(tenant.current_tenancy.start_date, '2026-03-10');
    assert.match(tenant.notes, /Deposit paid \(tenant says\): Rs 5000/);

    const bell = must(await w.o.get('/notifications'), 200).body.items.find((n) => n.category === 'onboarding');
    assert.ok(bell, 'the host bell rang');
    assert.match(bell.title, /Kavya Reddy joined via your form/);
    assert.equal(bell.target_url, `/tenants/${tenant.public_id}`);

    const [[row]] = await f.fx.query('SELECT `outcome`, `submitted_payload_json`, `ip_hash` FROM `onboarding_submission` WHERE `reference` = ?', [r.reference]);
    assert.equal(row.outcome, 'stay_created');
    assert.ok(!String(typeof row.submitted_payload_json === 'string' ? row.submitted_payload_json : JSON.stringify(row.submitted_payload_json)).includes('1234 5678'), 'the full ID number is never stored');
    assert.match(row.ip_hash, /^[0-9a-f]{64}$/);

    const subs = must(await w.o.get(`/onboarding-forms/${form.public_id}/submissions`), 200).body.submissions;
    assert.equal(subs.length, 1);
    assert.equal(subs[0].tenant.public_id, tenant.public_id);
    assert.equal(must(await w.o.get(`/tenants/${tenant.public_id}/onboarding`), 200).body.onboarding.reference, r.reference);
    assert.equal((await w.s.get(`/tenants/${tenant.public_id}/onboarding`)).status, 200, 'staff can read the review');
    assert.equal((await w.s.get(`/onboarding-forms/${form.public_id}`)).status, 403);
    // the form page no longer offers the taken bed
    const page = must(await join(form.slug), 200).body;
    assert.ok(!page.units.find((u) => u.name === '101').beds.some((b) => b.id === w.pg.bedB));
  });

  it('is immutable for the submitter: the same number can not send again, there is no way to read or edit it', async () => {
    const again = await submit(form.slug, { ...answers(), full_name: 'Someone Else', unit: w.pg.bedC });
    assert.equal(again.status, 409);
    assert.match(again.body.error, /already submitted/);
    for (const m of ['put', 'patch', 'delete']) assert.ok([401, 404].includes((await f.http()[m](`${API}/public/join/${form.slug}`).send({ answers: {} })).status), `${m} has no route and changes nothing`);
    assert.ok([401, 404].includes((await f.http().get(`${API}/public/join/${form.slug}/${sub.reference}`)).status), 'a submission can not be read back');
    const t = must(await w.o.get('/tenants'), 200).body.tenants.find((x) => x.phone.endsWith(phone));
    assert.equal(t.name, 'Kavya Reddy', 'the second send changed nothing');
  });

  it('matches an existing tenant by phone and never overwrites it, and keeps the choice for the host when the stay can not be made', async () => {
    const existing = await makeTenant(w.o, { name: 'Old Name', phone: f.randomPhone(), email: 'keep@example.com' });
    await makeTenancy(w.o, existing.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const r = must(await submit(form.slug, { ...answers(), full_name: 'Hijacker', mobile: existing.phone.replace('+91', ''), email: 'new@example.com', unit: w.pg.bedC }), 201).body;
    assert.ok(r.reference);
    const t = must(await w.o.get(`/tenants/${existing.public_id}`), 200).body.tenant;
    assert.equal(t.name, 'Old Name');
    assert.equal(t.email, 'keep@example.com');
    assert.equal(t.occupation, 'Engineer', 'an empty column is filled');
    assert.equal(t.onboarded_via_form, false, 'an existing tenant is not re-labelled');
    const [[row]] = await f.fx.query('SELECT `outcome` FROM `onboarding_submission` WHERE `reference` = ?', [r.reference]);
    assert.equal(row.outcome, 'existing_tenant');
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy` WHERE `tenant_id` = (SELECT `id` FROM `tenant` WHERE `public_id` = ?)', [existing.public_id]), 1, 'no second stay');
  });

  it('keeps the tenant as a pending stay when the room is taken between page and submit, and only the owner can switch the form off', async () => {
    const noUnit = must(await w.o.post('/onboarding-forms', { property_id: w.pg.propertyId, fields: [{ key: 'unit', included: true }] })).body.form;
    const p2 = f.randomPhone();
    const r = must(await submit(noUnit.slug, { full_name: 'No Date Person', mobile: p2, unit: w.pg.bedC }), 201).body;
    const [[row]] = await f.fx.query('SELECT `outcome`, `tenancy_id` FROM `onboarding_submission` WHERE `reference` = ?', [r.reference]);
    assert.equal(row.outcome, 'pending_stay', 'no move-in date, so no stay yet');
    assert.equal(row.tenancy_id, null);
    const review = must(await w.o.get(`/tenants/${must(await w.o.get('/tenants?q=No Date'), 200).body.tenants[0].public_id}/onboarding`), 200).body.onboarding;
    assert.equal(review.stay_request.unit_label.startsWith('102'), true);
    must(await w.o.patch(`/onboarding-forms/${noUnit.public_id}`, { is_active: false }), 200);
    assert.equal((await join(noUnit.slug)).status, 404, 'a switched off form is gone');
    assert.equal((await submit(noUnit.slug, { full_name: 'Late', mobile: f.randomPhone() })).status, 404);
    assert.equal((await other.o.get(`/onboarding-forms/${noUnit.public_id}`)).status, 404, 'another account sees nothing');
    assert.equal((await other.o.patch(`/onboarding-forms/${noUnit.public_id}`, { is_active: true })).status, 404);
  });

  it('host edits the onboarded tenant on /tenants and the tenant app shows it at once', async () => {
    must(await w.o.patch(`/tenants/${tenant.public_id}`, { name: 'Kavya R', occupation: 'Doctor', vehicle_number: 'KA01XY9999', work_shift: 'night', emergency_contact_name: 'Mother' }), 200);
    const enabled = must(await w.o.post(`/tenants/${tenant.public_id}/app-access/enable`, {}), 200).body;
    await f.fx.query("UPDATE `user` SET `password_hash` = ?, `signup_pending` = 0 WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync(TENANT_PW, 4), tenant.phone]);
    require('../src/middleware/authCache').clear();
    assert.ok(enabled.credentials.password);
    const token = (await tenantLogin(tenant.phone)).body.token;
    assert.ok(token);
    const prof = must(await call(token).get('/me/profile'), 200).body.profile;
    assert.equal(prof.name, 'Kavya R');
    assert.equal(prof.details.occupation, 'Doctor');
    assert.equal(prof.details.vehicle_number, 'KA01XY9999');
    assert.equal(prof.details.work_shift, 'night');
    assert.equal(prof.details.emergency_contact_name, 'Mother');
    assert.ok(!JSON.stringify(prof).includes('9876543210'), 'the emergency phone is masked');
    must(await w.o.patch(`/tenants/${tenant.public_id}`, { occupation: 'Nurse' }), 200);
    assert.equal(must(await call(token).get('/me/profile'), 200).body.profile.details.occupation, 'Nurse', 'a later host edit shows again');
  });
});

describe('first time login link carries the starting password', () => {
  let w; let t; let t2; let firstPw;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S3d');
    t = await makeTenant(w.o, { name: 'Meena Iyer' });
    t2 = await makeTenant(w.o, { name: 'Nikhil Rao' });
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    whatsappOn();
  });
  after(whatsappOff);

  it('sends link and password in the first message (inside the window), and the password really works', async () => {
    await openWindow(t.phone);
    const made = must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200).body;
    const pw = made.credentials.password;
    firstPw = pw;
    const r = must(await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, { initial_password: pw }), 200).body;
    assert.equal(r.sent, true);
    assert.equal(r.password_sent, true);
    const m = sentTo(t.phone)[0];
    assert.equal(m.interactive.action.parameters.url, `https://tenant.test.example/login-tenant?phone=${t.phone.replace(/\D/g, '').slice(-10)}`);
    assert.ok(m.interactive.body.text.includes(pw), 'the password is in the message');
    assert.match(m.interactive.body.text, /choose your own password/i);
    assert.equal((await tenantLogin(t.phone, pw)).status, 200, 'the sent password signs in');
  });

  it('keeps sending the starting password only while it is still the starting password; a chosen password is never sent', async () => {
    wire = [];
    const hashBefore = (await f.fx.query("SELECT `password_hash` FROM `user` WHERE `phone` = ? AND `role` = 'tenant'", [t.phone]))[0][0].password_hash;
    const again = must(await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(again.password_sent, true, 'still the starting password, so it rides along');
    assert.ok(JSON.stringify(sentTo(t.phone)).includes(firstPw));
    wire = [];
    const bad = must(await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, { initial_password: 'guess-guess-1' }), 200).body;
    assert.ok(!JSON.stringify(wire).includes('guess-guess-1'), 'a value from the client is never sent');
    assert.equal(bad.password_sent, true, 'the server decides, not the client');
    assert.equal((await f.fx.query("SELECT `password_hash` FROM `user` WHERE `phone` = ? AND `role` = 'tenant'", [t.phone]))[0][0].password_hash, hashBefore, 'the stored password never changed');
    assert.equal((await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, { shoe: 1 })).status, 400);
    // the tenant chooses their own password: from now on only the link goes
    await f.fx.query("UPDATE `user` SET `password_hash` = ? WHERE `phone` = ? AND `role` = 'tenant'", [require('bcryptjs').hashSync('My-Own-Pass-77', 4), t.phone]);
    await f.fx.query("UPDATE `tenant` SET `app_password_shared` = 0 WHERE `public_id` = ?", [t.public_id]);
    wire = [];
    const later = must(await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(later.password_sent, false);
    assert.ok(!JSON.stringify(sentTo(t.phone)).includes(firstPw) && !JSON.stringify(sentTo(t.phone)).includes('My-Own-Pass-77'));
  });

  it('outside the window the invite template carries no password; the Get Login Details tap then returns the link, mobile and password, bot switch or not', async () => {
    await closeWindow(t2.phone);
    const made = must(await w.o.post(`/tenants/${t2.public_id}/app-access/enable`, {}), 200).body;
    const pw = made.credentials.password;
    const mobile = t2.phone.replace(/\D/g, '').slice(-10);
    wire = [];
    const plain = must(await w.o.post(`/tenants/${t2.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(plain.sent, true);
    assert.equal(plain.password_sent, false);
    assert.ok(!JSON.stringify(wire).includes(pw), 'the plain template never carries the password');
    wire = [];
    process.env.WHATSAPP_INVITE_TEMPLATE_NAME = 'crawlup_residency_portal_v2';
    try {
      const rich = must(await w.o.post(`/tenants/${t2.public_id}/app-access/send-login-link`, {}), 200).body;
      assert.equal(rich.sent, true);
      assert.equal(rich.password_sent, false, 'a UTILITY template never carries credentials');
      const tpl = sentTo(t2.phone)[0];
      assert.equal(tpl.template.name, 'crawlup_residency_portal_v2');
      const vals = tpl.template.components[0].parameters.map((p) => p.text);
      assert.equal(vals.length, 2);
      assert.equal(vals[0], 'Nikhil');
      assert.ok(!JSON.stringify(tpl).includes(pw), 'no password in the template');
    } finally { delete process.env.WHATSAPP_INVITE_TEMPLATE_NAME; }

    // The tap (a quick reply button arrives as type "button") opens the window; the answer is the rich message.
    const tap = async (m) => { wire = []; await processPayload({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ from: digits(t2.phone), id: `wamid.tap-${randomUUID()}`, timestamp: '1760000000', ...m }] } }] }] }); return sentTo(t2.phone); };
    const out = await tap({ type: 'button', button: { text: 'Get Login Details', payload: 'Get Login Details' } });
    assert.equal(out.length, 1);
    assert.equal(out[0].interactive.action.parameters.url, `https://tenant.test.example/login-tenant?phone=${mobile}`);
    assert.ok(out[0].interactive.body.text.includes(pw));
    assert.ok(out[0].interactive.body.text.includes(`Mobile: ${mobile}`));
    assert.equal((await tenantLogin(t2.phone, pw)).status, 200, 'the password in the reply works');
    assert.equal((await tap({ type: 'text', text: { body: 'get login details' } })).length, 1, 'the exact words work too');
    assert.equal((await tap({ type: 'text', text: { body: 'hello' } })).length, 0, 'anything else stays with the bot (which is off)');

    // A chosen password is never sent.
    await f.fx.query('UPDATE `tenant` SET `app_password_shared` = 0 WHERE `public_id` = ?', [t2.public_id]);
    const later = await tap({ type: 'button', button: { text: 'Get Login Details', payload: 'Get Login Details' } });
    assert.equal(later.length, 1);
    assert.ok(!JSON.stringify(later).includes(pw));
    assert.match(later[0].interactive.body.text, /chosen password/i);
  });
});

describe('WhatsApp hub', () => {
  let w; let other; let a1; let a2; let b1; let tplId; let unpaid;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S3h');
    other = await buildWorld('S3o');
    must(await w.o.patch('/account/me', { default_upi_vpa: 'rent.owner@okicici', payee_name: 'Sri PG' }), 200);
    a1 = await makeTenant(w.o, { name: 'Asha Rao' });
    a2 = await makeTenant(w.o, { name: 'Bhanu Teja' });
    b1 = await makeTenant(w.o, { name: 'Chitra Devi' });
    unpaid = await makeTenant(w.o, { name: 'Dev Anand' });
    await makeTenancy(w.o, a1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    await makeTenancy(w.o, a2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    await makeTenancy(w.o, b1.public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    await makeTenancy(w.o, unpaid.public_id, { room_id: w.apt.flatId, start_date: '2026-01-01' });
    // a1 pays rent in full, so only the others owe
    const t1 = (await w.o.get('/tenancies?status=active')).body.tenancies.find((x) => x.tenant.public_id === a1.public_id);
    must(await w.o.post(`/tenancies/${t1.public_id}/payments`, { kind: 'rent', amount_paise: 900000, method: 'cash' }));
    whatsappOn();
  });
  after(whatsappOff);

  it('saves a template with variable chips, refuses an unknown variable, and is owner only and per account', async () => {
    const r = must(await w.o.post('/whatsapp/templates', { name: 'Rent note', body: 'Hi {{ tenant_name }}, room {{room_number}} at {{property_name}} owes {{due_amount}}. Pay to {{upi_id}}.' }), 201).body.template;
    tplId = r.public_id;
    assert.deepEqual(r.variables, ['tenant_name', 'room_number', 'property_name', 'due_amount', 'upi_id']);
    assert.ok(r.body.startsWith('Hi {{tenant_name}}'), 'chips are tidied');
    assert.equal(r.mode, 'free_form');
    assert.equal((await w.o.post('/whatsapp/templates', { name: 'Bad', body: 'Hi {{teant_name}}' })).status, 400);
    assert.equal((await w.o.post('/whatsapp/templates', { name: 'Bad2', body: 'Hi {{tenant_name' })).status, 400);
    assert.equal((await w.s.get('/whatsapp/templates')).status, 403);
    assert.equal((await other.o.patch(`/whatsapp/templates/${tplId}`, { name: 'x' })).status, 404);
    assert.equal(must(await other.o.get('/whatsapp/templates'), 200).body.templates.length, 0);
    const upd = must(await w.o.patch(`/whatsapp/templates/${tplId}`, { name: 'Rent note v2' }), 200).body.template;
    assert.equal(upd.name, 'Rent note v2');
  });

  it('previews who is reached how and what it costs, for exact rooms only', async () => {
    await openWindow(a1.phone);
    await closeWindow(a2.phone);
    const p = must(await w.o.post('/whatsapp/broadcast/preview', { template_id: tplId, audience: { type: 'rooms', property_id: w.pg.propertyId, rooms: ['101'] } }), 200).body;
    assert.equal(p.recipients, 2, 'room 101 has two beds');
    assert.equal(p.inside_window, 1);
    assert.equal(p.via_template, 0);
    assert.equal(p.not_reached, 1, 'outside the window and no approved template');
    assert.match(p.summary, /2 recipients: 1 inside the 24h window/);
    assert.match(p.sample, /^Hi Asha Rao, room 101 at S3h PG owes Rs 0\./);
    const all = must(await w.o.post('/whatsapp/broadcast/preview', { message: 'Hello all', audience: { type: 'all' } }), 200).body;
    assert.equal(all.recipients, 4);
    const floor = must(await w.o.post('/whatsapp/broadcast/preview', { message: 'Hi', audience: { type: 'floor', property_id: w.pg.propertyId, floor_label: 'Ground' } }), 200).body;
    assert.equal(floor.recipients, 3);
    const prop = must(await w.o.post('/whatsapp/broadcast/preview', { message: 'Hi', audience: { type: 'property', property_id: w.apt.propertyId } }), 200).body;
    assert.equal(prop.recipients, 1);
    assert.equal((await w.o.post('/whatsapp/broadcast/preview', { message: 'Hi', audience: { type: 'rooms', rooms: [] } })).status, 400);
    assert.equal((await w.o.post('/whatsapp/broadcast/preview', { template_id: tplId, message: 'both', audience: { type: 'all' } })).status, 400);
    assert.equal((await w.o.post('/whatsapp/broadcast/preview', { message: 'Hi', audience: { type: 'property', property_id: other.pg.propertyId } })).status, 200, 'another account\'s property matches no one of mine');
    assert.equal(must(await w.o.post('/whatsapp/broadcast/preview', { message: 'Hi', audience: { type: 'property', property_id: other.pg.propertyId } }), 200).body.recipients, 0);
  });

  it('sends the interpolated message only to the tenants of the chosen room, and logs it', async () => {
    await openWindow(a1.phone); await openWindow(a2.phone); await openWindow(b1.phone);
    wire = [];
    const r = must(await w.o.post('/whatsapp/broadcast', { template_id: tplId, audience: { type: 'rooms', property_id: w.pg.propertyId, rooms: ['101'] } }), 200).body.broadcast;
    assert.equal(r.recipients, 2);
    assert.equal(r.sent_free, 2);
    assert.equal(sentTo(b1.phone).length, 0, 'room 102 got nothing');
    assert.equal(sentTo(unpaid.phone).length, 0);
    const m = sentTo(a1.phone)[0];
    assert.equal(m.type, 'text');
    assert.equal(m.text.body, 'Hi Asha Rao, room 101 at S3h PG owes Rs 0. Pay to rent.owner@okicici.');
    assert.match(sentTo(a2.phone)[0].text.body, /^Hi Bhanu Teja, room 101 at S3h PG owes Rs \d/);
    const h = must(await w.o.get('/whatsapp/broadcasts'), 200).body.broadcasts;
    assert.equal(h.length, 1);
    assert.equal(h[0].recipients, 2);
    assert.equal(h[0].results.length, 2);
    assert.ok(!JSON.stringify(h).includes(digits(a1.phone)), 'only the last 4 digits are kept');
    assert.equal(must(await other.o.get('/whatsapp/broadcasts'), 200).body.broadcasts.length, 0);
    whatsappOff();
    assert.equal((await w.o.post('/whatsapp/broadcast', { message: 'x', audience: { type: 'all' } })).status, 409, 'WhatsApp off is a plain answer');
    whatsappOn();
  });

  it('can aim at unpaid tenants only, one tenant, or any phone number', async () => {
    await openWindow(unpaid.phone); await openWindow(a1.phone);
    wire = [];
    const r = must(await w.o.post('/whatsapp/broadcast', { message: 'Please pay, {{tenant_name}}', audience: { type: 'overdue' } }), 200).body.broadcast;
    const targets = new Set(wire.map((m) => m.to));
    assert.ok(targets.has(digits(unpaid.phone)), 'a tenant who owes is included');
    assert.ok(!targets.has(digits(a1.phone)), 'a tenant who paid in full is not');
    assert.equal(r.recipients, wire.length + r.not_reached);
    wire = [];
    await openWindow(a1.phone);
    must(await w.o.post('/whatsapp/broadcast', { message: 'Just you', audience: { type: 'tenant', tenant_id: a1.public_id } }), 200);
    assert.deepEqual(wire.map((m) => m.to), [digits(a1.phone)]);
    const stranger = f.randomPhone();
    await openWindow(`+91${stranger}`);
    wire = [];
    must(await w.o.post('/whatsapp/broadcast', { message: 'Hello {{tenant_name}}', audience: { type: 'phones', phones: [stranger] } }), 200);
    assert.equal(wire[0].to, `91${stranger}`);
    assert.equal(wire[0].text.body, 'Hello there');
    assert.equal((await w.o.post('/whatsapp/broadcast', { message: 'x', audience: { type: 'phones', phones: ['123'] } })).status, 400);
  });

  it('submits a template to Meta, syncs the status, and uses the approved template outside the window', async () => {
    const t = must(await w.o.post('/whatsapp/templates', { name: 'Notice', mode: 'meta', category: 'UTILITY', body: 'Hello {{tenant_name}}, water is off in {{room_number}} today.' }), 201).body.template;
    assert.equal(t.meta.status, 'NONE');
    const sent = must(await w.o.post(`/whatsapp/templates/${t.public_id}/submit-meta`, {}), 200).body.template;
    assert.equal(sent.meta.status, 'PENDING');
    assert.match(sent.meta.template_name, /^cu_notice_[0-9a-f]{6}$/);
    const post = metaCalls.find((c) => c.method === 'POST');
    assert.ok(post.url.includes('/999/message_templates'));
    assert.equal(post.body.components[0].text, 'Hello {{1}}, water is off in {{2}} today.');
    assert.deepEqual(post.body.components[0].example.body_text, [['Asha', '302']]);
    assert.equal((await w.o.post(`/whatsapp/templates/${t.public_id}/submit-meta`, {})).status, 409, 'already with Meta');
    // a pending template can not reach tenants outside the window yet
    await closeWindow(a2.phone);
    const pend = must(await w.o.post('/whatsapp/broadcast/preview', { template_id: t.public_id, audience: { type: 'tenant', tenant_id: a2.public_id } }), 200).body;
    assert.equal(pend.not_reached, 1);
    metaStatus = 'APPROVED';
    const synced = must(await w.o.post(`/whatsapp/templates/${t.public_id}/sync`, {}), 200).body.template;
    assert.equal(synced.meta.status, 'APPROVED');
    const pv = must(await w.o.post('/whatsapp/broadcast/preview', { template_id: t.public_id, audience: { type: 'tenant', tenant_id: a2.public_id } }), 200).body;
    assert.equal(pv.via_template, 1);
    assert.equal(pv.est_cost_paise, 46);
    assert.match(pv.summary, /1 via utility template \(~Rs 0\.46 est\.\)/);
    wire = [];
    const r = must(await w.o.post('/whatsapp/broadcast', { template_id: t.public_id, audience: { type: 'tenant', tenant_id: a2.public_id } }), 200).body.broadcast;
    assert.equal(r.sent_template, 1);
    const msg = sentTo(a2.phone)[0];
    assert.equal(msg.type, 'template');
    assert.equal(msg.template.name, sent.meta.template_name);
    assert.deepEqual(msg.template.components[0].parameters.map((p) => p.text), ['Bhanu Teja', '101']);
    metaStatus = 'REJECTED';
    const rej = must(await w.o.post('/whatsapp/templates/sync', {}), 200).body;
    assert.equal(rej.updated, 0, 'only pending ones are asked about');
    metaStatus = 'PENDING';
    // not set up: a plain 409, never a crash
    const waba = process.env.WHATSAPP_WABA_ID; delete process.env.WHATSAPP_WABA_ID;
    const t2 = must(await w.o.post('/whatsapp/templates', { name: 'Notice 2', mode: 'meta', body: 'Hi' }), 201).body.template;
    assert.equal((await w.o.post(`/whatsapp/templates/${t2.public_id}/submit-meta`, {})).status, 409);
    process.env.WHATSAPP_WABA_ID = waba;
    assert.equal((await w.o.post(`/whatsapp/templates/${(await w.o.get('/whatsapp/templates')).body.templates.find((x) => x.mode === 'free_form').public_id}/submit-meta`, {})).status, 409, 'a free form template is not sent to Meta');
  });

  it('adds the host\'s own rows to the tenant bot: House Info, a room only row, and answers them', async () => {
    must(await w.o.put('/account/whatsapp-bot', { enabled: true }), 200);
    const wifi = must(await w.o.post('/whatsapp/bot-items', { kind: 'wifi', title: 'WiFi Password', body: 'Network: CrawlUP-Guest. Password: sunrise2026' }), 201).body.item;
    const food = must(await w.o.post('/whatsapp/bot-items', { kind: 'food', title: 'Food timings', body: 'Breakfast 8 to 10, dinner 8 to 10.', property_id: w.pg.propertyId }), 201).body.item;
    const room101 = must(await w.o.post('/whatsapp/bot-items', { kind: 'custom', title: 'Room 101 geyser', body: 'Geyser switch is outside the bathroom.', room_id: w.pg.roomId, placement: 'main' }), 201).body.item;
    assert.equal(wifi.scope, 'account'); assert.equal(food.scope, 'property'); assert.equal(room101.scope, 'room');
    assert.equal((await w.o.post('/whatsapp/bot-items', { title: 'x', body: 'y', room_id: w.pg.roomId, property_id: w.apt.propertyId })).status, 400, 'a room of another property');
    assert.equal((await w.s.post('/whatsapp/bot-items', { title: 'xx', body: 'y' })).status, 403);
    assert.equal((await other.o.del(`/whatsapp/bot-items/${wifi.public_id}`)).status, 404);

    const say = async (from, interactiveId, text) => {
      wire = [];
      const m = { from, id: `wamid.test-${randomUUID()}`, timestamp: '1760000000', ...(interactiveId ? { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: interactiveId, title: 'x' } } } : { type: 'text', text: { body: text } }) };
      await processPayload({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [m] } }] }] });
      await f.fx.query("DELETE FROM `webhook_event` WHERE `external_id` = ?", [m.id]);
      return wire;
    };
    const rowsOf = (msgs) => (msgs[0].interactive.action.sections[0].rows || []).map((r) => r.title);

    // Asha is in room 101: the menu shows the room row and More / House Info
    const menu = await say(digits(a1.phone), null, 'hi');
    assert.equal(menu[0].type, 'interactive');
    const titles = rowsOf(menu);
    assert.ok(titles.includes('Room 101 geyser'), 'the room 101 row is in the main menu');
    assert.ok(titles.includes('More / House Info'));
    assert.ok(titles.length <= 10);
    // Chitra is in room 102 (same property): no room 101 row
    assert.ok(!rowsOf(await say(digits(b1.phone), null, 'hi')).includes('Room 101 geyser'));

    const info = await say(digits(a1.phone), 'bot_info');
    assert.deepEqual(rowsOf(info), ['WiFi Password', 'Food timings']);
    const answer = await say(digits(a1.phone), `bot_item_${wifi.public_id}`);
    assert.match(answer[0].text.body, /Password: sunrise2026/);
    assert.match(answer[0].text.body, /Send HI for the menu/);
    const roomAnswer = await say(digits(a1.phone), `bot_item_${room101.public_id}`);
    assert.match(roomAnswer[0].text.body, /Geyser switch/);
    // a room row is not readable by a tenant of another room, even with the right id
    assert.match((await say(digits(b1.phone), `bot_item_${room101.public_id}`))[0].text.body, /not available/);
    // a tenant of another property does not see this property's food row
    const aptInfo = await say(digits(unpaid.phone), 'bot_info');
    assert.deepEqual(rowsOf(aptInfo), ['WiFi Password']);
    // the numbered text fallback: 6 is the room row (the first of the main rows)
    assert.match((await say(digits(a1.phone), null, '6'))[0].text.body, /Geyser switch/);

    // switch one off: it disappears; the main menu limit is four
    must(await w.o.patch(`/whatsapp/bot-items/${room101.public_id}`, { is_active: false }), 200);
    assert.ok(!rowsOf(await say(digits(a1.phone), null, 'hi')).includes('Room 101 geyser'));
    for (let i = 0; i < 4; i += 1) must(await w.o.post('/whatsapp/bot-items', { title: `Main ${i}`, body: 'x', placement: 'main' }), 201);
    assert.equal((await w.o.post('/whatsapp/bot-items', { title: 'Main 5', body: 'x', placement: 'main' })).status, 409);
    must(await w.o.del(`/whatsapp/bot-items/${wifi.public_id}`), 200);
  });
});

describe('Payment link button: bill details from the Tenant Services number, UPI id only after the Please Pay tap', () => {
  let w; let t; let ten; let phone;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('S3p');
    t = await makeTenant(w.o, { name: 'Esha Rao' });
    phone = t.phone;
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    ten = (await w.o.get('/tenancies?status=active')).body.tenancies.find((x) => x.tenant.public_id === t.public_id);
    whatsappOn();
  });
  after(whatsappOff);
  const tap = async (m) => { wire = []; await processPayload({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ from: digits(phone), id: `wamid.pay-${randomUUID()}`, timestamp: '1760000000', ...m }] } }] }] }); return sentTo(phone); };

  it('needs a UPI id first, and the staff may send it, a stranger may not', async () => {
    const none = must(await w.o.post(`/tenancies/${ten.public_id}/pay-requests`, {}), 200).body;
    assert.equal(none.sent, false); assert.equal(none.reason, 'no_upi');
    must(await w.o.patch('/account/me', { default_upi_vpa: 'rent.owner@okicici', payee_name: 'Sri PG' }), 200);
    assert.equal((await w.o.post(`/tenancies/${ten.public_id}/pay-requests`, { shoe: 1 })).status, 400);
    assert.equal((await w.o.post(`/tenancies/${ten.public_id}/pay-requests`, { amount_paise: -5 })).status, 400);
    assert.equal((await w.s.post(`/tenancies/${ten.public_id}/pay-requests`, {})).status, 200);
  });

  it('inside the window: bill details and a Please Pay button, no UPI id in it; the tap brings the UPI id and the pay page', async () => {
    await openWindow(phone);
    wire = [];
    const r = must(await w.o.post(`/tenancies/${ten.public_id}/pay-requests`, {}), 200).body;
    assert.equal(r.sent, true); assert.equal(r.mode, 'free');
    const m = sentTo(phone)[0];
    assert.equal(m.interactive.type, 'button');
    const btn = m.interactive.action.buttons[0].reply;
    assert.equal(btn.title, 'Please Pay');
    assert.match(m.interactive.body.text, /Total due: Rs /);
    assert.ok(!m.interactive.body.text.includes('okicici'), 'the UPI id is not in the first message');
    // The tap, as a reply button (free message) ...
    const out = await tap({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: btn.id, title: 'Please Pay' } } });
    assert.equal(out.length, 1);
    assert.match(out[0].interactive.body.text, /UPI ID: rent\.owner@okicici/);
    assert.match(out[0].interactive.body.text, /Name: Sri PG/);
    assert.match(out[0].interactive.action.parameters.url, /\/pay\/.+\?intent=1$/);
  });

  it('outside the window the template carries the payload; the template tap (type button) is answered too, and another phone is never served', async () => {
    await closeWindow(phone);
    const before = (await w.o.post(`/tenancies/${ten.public_id}/pay-requests`, {}));
    assert.equal(before.body.sent, false); assert.equal(before.body.reason, 'no_template');
    process.env.WHATSAPP_PAY_REQUEST_TEMPLATE_NAME = 'crawlup_pay_request_v2';
    let payload;
    try {
      wire = [];
      const r = must(await w.o.post(`/tenancies/${ten.public_id}/pay-requests`, { amount_paise: 250000 }), 200).body;
      assert.equal(r.sent, true); assert.equal(r.mode, 'template');
      const tpl = sentTo(phone)[0];
      assert.equal(tpl.template.name, 'crawlup_pay_request_v2');
      assert.equal(tpl.template.components[0].parameters.length, 5);
      const q = tpl.template.components.find((c) => c.sub_type === 'quick_reply');
      payload = q.parameters[0].payload;
      assert.match(payload, /^payreq:/);
      assert.ok(!JSON.stringify(tpl).includes('okicici'));
    } finally { delete process.env.WHATSAPP_PAY_REQUEST_TEMPLATE_NAME; }
    const out = await tap({ type: 'button', button: { text: 'Please Pay', payload } });
    assert.equal(out.length, 1);
    assert.match(out[0].interactive.body.text, /pay Rs 2500\.00/);
    assert.match(out[0].interactive.body.text, /rent\.owner@okicici/);
    // the same words typed by a stranger get nothing
    wire = [];
    await processPayload({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messages: [{ from: '919000012345', id: `wamid.x-${randomUUID()}`, timestamp: '1760000000', type: 'button', button: { text: 'Please Pay', payload } }] } }] }] });
    assert.equal(wire.length, 0);
  });
});

describe('public form: host earliest move-in date, and a shared flat stays open for every flatmate', () => {
  let w; let form;
  before(async () => {
    clock('2026-12-05');
    w = await buildWorld('S3shared');
    form = must(await w.o.post('/onboarding-forms', { property_id: w.apt.propertyId, fields: [{ key: 'unit', included: true, required: true }, { key: 'move_in_date', included: true, required: true }] })).body.form;
  });
  const one = (phone, name, extra = {}) => ({ full_name: name, mobile: phone, unit: w.apt.flatId, move_in_date: '2026-05-20', ...extra });

  it('takes an old move in date by default and keeps to the earliest date the host sets', async () => {
    assert.equal(must(await join(form.slug), 200).body.earliest_move_in, '2000-01-01');
    must(await w.o.patch(`/onboarding-forms/${form.public_id}`, { earliest_move_in: '2026-04-01' }), 200);
    assert.equal(must(await join(form.slug), 200).body.earliest_move_in, '2026-04-01');
    const low = await submit(form.slug, one(f.randomPhone(), 'Too Early', { move_in_date: '2026-03-31' }));
    assert.equal(low.status, 400);
    assert.match(JSON.stringify(low.body), /before 2026-04-01/);
    assert.equal((await w.o.patch(`/onboarding-forms/${form.public_id}`, { earliest_move_in: 'soon' })).status, 400);
  });

  it('the first person gets the stay; the flat is still listed and the next people join it as occupants', async () => {
    const first = must(await submit(form.slug, one(f.randomPhone(), 'First Person')), 201);
    assert.equal(first.body.status, 'received');
    const page = must(await join(form.slug), 200).body;
    const flat = page.units.find((u) => u.room_id === w.apt.flatId);
    assert.ok(flat, 'the taken flat is still on the form');
    assert.equal(flat.shared, true);
    for (const n of ['Second', 'Third']) must(await submit(form.slug, one(f.randomPhone(), `${n} Person`)), 201);
    assert.equal(await f.count("SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = (SELECT `id` FROM `room` WHERE `public_id` = ?) AND `status` = 'active'", [w.owner.accountId, w.apt.flatId]), 1, 'one tenancy, never three');
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy_occupant` WHERE `owner_account_id` = ?', [w.owner.accountId]), 0, 'nobody is added to the flat before the host confirms');
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [w.owner.accountId]), 3, 'all three are people in Tenants, waiting in the queue');
    const [[q]] = await f.fx.query("SELECT te.public_id FROM `tenant` te JOIN `onboarding_submission` s ON s.tenant_id = te.id WHERE te.owner_account_id = ? AND s.outcome = 'pending_stay' ORDER BY te.id LIMIT 1", [w.owner.accountId]).then(([r]) => [r]);
    assert.ok(q, 'a queued person');
    must(await w.o.post(`/tenants/${q.public_id}/onboarding/confirm-unit`, {}), 200);
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy_occupant` WHERE `owner_account_id` = ?', [w.owner.accountId]), 1, 'confirmed: now an occupant');
    assert.equal((await w.o.post(`/tenants/${q.public_id}/onboarding/confirm-unit`, {})).status, 409, 'confirming twice does nothing');
  });
});
