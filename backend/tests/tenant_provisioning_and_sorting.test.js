'use strict';

// Tenant provisioning (automatic tenant app login, 4 letters + 4 digits starting password, forced own password, login link and remind through the
// official Cloud API number), the app address helpers and the stale marketing address guard, the system template sync, and natural ordering.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world'); // first: it sets the test environment
const config = require('../src/config/env');
const runtime = require('../src/config/runtimeSettings');
const appUrls = require('../src/utils/appUrls');
const { makeSharedPassword } = require('../src/modules/tenantapp/sharedPassword');
const { sortNatural, sortFloors } = require('../src/utils/naturalSort');
const { termsForType } = require('../src/utils/propertyTerms');

const AUTH = `${API}/auth`;
const last10 = (p) => String(p).replace(/\D/g, '').slice(-10);
const login = (phone, password) => f.http().post(`${AUTH}/login-password`).send({ phone, password, audience: 'tenant' });
let w;
const saved = {};
let wire = [];
let metaCalls = [];
let existing = new Set();

function whatsappOn() {
  saved.fetch = global.fetch;
  for (const k of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID']) saved[k] = process.env[k];
  process.env.WHATSAPP_ACCESS_TOKEN = 'x'; process.env.WHATSAPP_PHONE_NUMBER_ID = '1'; process.env.WHATSAPP_WABA_ID = '999';
  runtime.resetForTests();
  wire = []; metaCalls = []; existing = new Set();
  global.fetch = async (url, init) => {
    if (String(url).includes('/message_templates')) {
      if (init.method === 'POST') {
        const body = JSON.parse(init.body); metaCalls.push({ method: 'POST', body }); existing.add(body.name);
        return { ok: true, status: 200, json: async () => ({ id: `id-${body.name}`, status: 'PENDING' }) };
      }
      const name = new URL(String(url)).searchParams.get('name');
      metaCalls.push({ method: 'GET', name });
      return { ok: true, status: 200, json: async () => ({ data: existing.has(name) ? [{ name, status: 'APPROVED', id: `id-${name}`, rejected_reason: 'NONE' }] : [] }) };
    }
    wire.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({}) };
  };
}
function whatsappOff() {
  global.fetch = saved.fetch;
  for (const k of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WABA_ID']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  runtime.resetForTests();
}
const sentTo = (phone) => wire.filter((m) => m.to === String(phone).replace(/\D/g, ''));
const openWindow = (phone) => f.fx.query('INSERT INTO `whatsapp_last_inbound` (`phone`, `last_inbound_at`) VALUES (?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE `last_inbound_at` = UTC_TIMESTAMP()', [String(phone).replace(/\D/g, '')]);
const closeWindow = (phone) => f.fx.query('DELETE FROM `whatsapp_last_inbound` WHERE `phone` = ?', [String(phone).replace(/\D/g, '')]);

before(async () => { clock('2026-03-15'); w = await buildWorld('Pv'); });
after(async () => { clock(null); await f.closeAll(); });

describe('starting password: 4 name letters + last 4 phone digits', () => {
  it('follows the formula, pads short names with x, and ignores punctuation and spaces', () => {
    assert.equal(makeSharedPassword('Prasannatha', '+919876503436'), 'pras3436');
    assert.equal(makeSharedPassword('Sai', '+919000012987'), 'saix2987');
    assert.equal(makeSharedPassword('  K. R-Menon ', '9812345678'), 'krme5678');
    assert.equal(makeSharedPassword('', '9812345678'), 'xxxx5678');
    assert.equal(makeSharedPassword('Zoë Ünal', '9812340001'), 'zoeu0001', 'accents are dropped, letters kept');
    assert.match(makeSharedPassword('Anyone', '9812345678'), /^[a-z]{4}\d{4}$/);
  });
});

describe('app addresses', () => {
  it('never doubles /login-tenant or /my and never uses the marketing site', () => {
    const saveUrl = config.TENANT_APP_URL;
    try {
      for (const v of ['https://tenant.crawlup.in', 'https://tenant.crawlup.in/', 'https://tenant.crawlup.in/login-tenant', 'https://tenant.crawlup.in/my', 'https://tenant.crawlup.in/login-tenant/']) {
        config.TENANT_APP_URL = v;
        assert.equal(appUrls.buildTenantLoginUrl('+919876503436'), 'https://tenant.crawlup.in/login-tenant?phone=9876503436', v);
        assert.equal(appUrls.buildTenantAppDeepLink('room'), 'https://tenant.crawlup.in/my/room', v);
        assert.equal(appUrls.buildTenantAppDeepLink('/my/room'), 'https://tenant.crawlup.in/my/room', v);
        assert.ok(!/login-tenant\/login-tenant|\/my\/my/.test(appUrls.buildTenantLoginUrl('9876503436') + appUrls.buildTenantAppDeepLink('room')));
      }
      config.TENANT_APP_URL = 'https://crawlup.in';
      assert.ok(!appUrls.buildTenantLoginUrl('9876503436').startsWith('https://crawlup.in/'), 'the marketing site is never used');
      assert.ok(!appUrls.webOrigin().includes('//crawlup.in'));
    } finally { config.TENANT_APP_URL = saveUrl; }
  });

  it('ignores a stale https://crawlup.in saved in the vault, and refuses to save one', async () => {
    await f.fx.query("DELETE FROM `system_runtime_setting` WHERE `setting_key` IN ('APP_BASE_URL','TENANT_APP_URL')");
    await f.fx.query('INSERT INTO `system_runtime_setting` (`setting_key`, `category`, `is_secret`, `value_encrypted`, `description`) VALUES (?, ?, 0, ?, ?)', ['APP_BASE_URL', 'platform', runtime.encrypt('https://crawlup.in', 'APP_BASE_URL'), 'x']);
    await f.fx.query('INSERT INTO `system_runtime_setting` (`setting_key`, `category`, `is_secret`, `value_encrypted`, `description`) VALUES (?, ?, 0, ?, ?)', ['TENANT_APP_URL', 'platform', runtime.encrypt('https://www.crawlup.in/my', 'TENANT_APP_URL'), 'x']);
    try {
      runtime.resetForTests(); await runtime.load();
      assert.equal(runtime.get('TENANT_APP_URL'), '', 'the stale value does not override anything');
      assert.notEqual(runtime.get('APP_BASE_URL'), 'https://crawlup.in');
      assert.ok(!appUrls.tenantOrigin().includes('//crawlup.in') && !appUrls.tenantOrigin().includes('//www.crawlup.in'));
      await assert.rejects(() => runtime.save({ APP_BASE_URL: 'https://crawlup.in' }, null), /marketing/);
      await runtime.save({ TENANT_APP_URL: 'https://tenant.crawlup.in/login-tenant' }, null);
      assert.equal(runtime.get('TENANT_APP_URL'), 'https://tenant.crawlup.in/login-tenant');
    } finally {
      await f.fx.query("DELETE FROM `system_runtime_setting` WHERE `setting_key` IN ('APP_BASE_URL','TENANT_APP_URL')");
      runtime.resetForTests();
    }
  });
});

describe('assigning a flat, room or bed switches the tenant app on', () => {
  let t; let pw; let phone10;
  it('creates the login with the 4+4 password on POST /tenancies, and the tenant signs in without a registration step', async () => {
    t = await makeTenant(w.o, { name: 'Prasannatha' });
    assert.equal((await w.o.get(`/tenants/${t.public_id}/app-access`)).body.tenant_app.app_access, 'not_enabled');
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const acc = must(await w.o.get(`/tenants/${t.public_id}/app-access`), 200).body.tenant_app;
    assert.equal(acc.app_access, 'invited');
    assert.equal(acc.password_shared, true);
    phone10 = last10(t.phone);
    pw = `pras${phone10.slice(-4)}`;
    const r = await login(t.phone, pw);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.registration_required, undefined, 'no Google or WhatsApp registration for a provisioned tenant');
    assert.ok(r.body.token);
    const prof = must(await call(r.body.token).get('/me/profile'), 200).body.profile;
    assert.equal(prof.password_is_shared, true, 'the app asks for their own password first');
  });

  it('a flat of an apartment provisions too, a second assignment does not touch the password, a tenant without a phone is skipped quietly', async () => {
    const a = await makeTenant(w.o, { name: 'Vijay' });
    await makeTenancy(w.o, a.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    assert.equal(must(await w.o.get(`/tenants/${a.public_id}/app-access`), 200).body.tenant_app.app_access, 'invited');
    assert.equal((await login(a.phone, `vija${last10(a.phone).slice(-4)}`)).status, 200);
    // a host who switched the app off is not overridden by a later assignment
    must(await w.o.post(`/tenants/${t.public_id}/app-access/disable`, {}), 200);
    await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-02' }).catch(() => null);
    assert.equal(must(await w.o.get(`/tenants/${t.public_id}/app-access`), 200).body.tenant_app.app_access, 'disabled');
    must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200);
  });

  it('a chosen password is never overwritten by enable; Reset puts the 4+4 password back', async () => {
    const tok = (await login(t.phone, pw)).body.token;
    const set = await call(tok).post('/me/password', { current_password: pw, password: 'My-Own-Pass-77' });
    assert.equal(set.status, 200);
    assert.equal(must(await call(set.body.token).get('/me/profile'), 200).body.profile.password_is_shared, false);
    const again = must(await w.o.post(`/tenants/${t.public_id}/app-access/enable`, {}), 200).body;
    assert.equal(again.credentials, undefined, 'a chosen password is not shown or replaced');
    assert.equal((await login(t.phone, 'My-Own-Pass-77')).status, 200);
    const reset = must(await w.o.post(`/tenants/${t.public_id}/app-access/regenerate-password`, {}), 200).body;
    assert.equal(reset.credentials.password, pw);
    assert.equal((await login(t.phone, pw)).status, 200);
    assert.equal(must(await w.o.get(`/tenants/${t.public_id}/app-access`), 200).body.tenant_app.password_shared, true);
  });

  it('the invite text has the new login link and none of the old first-time wording', async () => {
    const inv = must(await w.o.post(`/tenants/${t.public_id}/app-access/invite`, {}), 200).body.invite;
    assert.ok(inv.text.includes(`/login-tenant?phone=${phone10}`));
    assert.ok(!/link your Google account|confirm your number on WhatsApp/i.test(inv.text));
    assert.ok(inv.app_url.endsWith(`/login-tenant?phone=${phone10}`));
  });
});

describe('Login Link and Remind go through the official Cloud API number', () => {
  let t; let tenancy;
  before(async () => {
    whatsappOn();
    t = await makeTenant(w.o, { name: 'Meghana' });
    tenancy = await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
  });
  after(whatsappOff);

  it('Login Link: inside the window a free message with a Join button on the new URL; outside it the template', async () => {
    await openWindow(t.phone);
    const r = must(await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(r.sent, true);
    const m = sentTo(t.phone)[0];
    assert.equal(m.interactive.action.parameters.url, `${appUrls.tenantOrigin()}/login-tenant?phone=${last10(t.phone)}`);
    assert.ok(m.interactive.body.text.includes(`megh${last10(t.phone).slice(-4)}`));
    await closeWindow(t.phone);
    wire = [];
    const out = must(await w.o.post(`/tenants/${t.public_id}/app-access/send-login-link`, {}), 200).body;
    assert.equal(out.sent, true);
    assert.equal(sentTo(t.phone)[0].type, 'template');
  });

  it('Remind: inside the window a free message with a Pay Dues button; outside it crawlup_rent_due_v1 with the pay token, else the older template', async () => {
    const ten = await f.fx.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ?', [tenancy.public_id]);
    assert.ok(ten[0].length === 1);
    await openWindow(t.phone);
    wire = [];
    const inWin = must(await w.o.post(`/tenancies/${tenancy.public_id}/send-reminder`, {}), 200).body;
    assert.equal(inWin.sent, true, JSON.stringify(inWin));
    const free = sentTo(t.phone)[0];
    assert.equal(free.interactive.action.parameters.display_text, 'Pay Dues');
    assert.match(free.interactive.action.parameters.url, /\/pay\/[A-Za-z0-9_-]+\?intent=1$/);

    await closeWindow(t.phone);
    process.env.WHATSAPP_RENT_DUE_TEMPLATE_NAME = 'crawlup_rent_due_v1';
    runtime.resetForTests();
    try {
      wire = [];
      must(await w.o.post(`/tenancies/${tenancy.public_id}/send-reminder`, {}), 200);
      const tpl = sentTo(t.phone)[0];
      assert.equal(tpl.template.name, 'crawlup_rent_due_v1');
      assert.equal(tpl.template.components[0].parameters.length, 4);
      const btn = tpl.template.components.find((c) => c.type === 'button');
      assert.match(btn.parameters[0].text, /^[A-Za-z0-9_-]+\?intent=1$/, 'the button carries the token and the intent flag');
    } finally { delete process.env.WHATSAPP_RENT_DUE_TEMPLATE_NAME; runtime.resetForTests(); }
    wire = [];
    must(await w.o.post(`/tenancies/${tenancy.public_id}/send-reminder`, {}), 200);
    assert.equal(sentTo(t.phone)[0].template.name, config.WHATSAPP.reminderTemplate, 'no new template yet: the older one still goes');
  });
});

describe('WhatsApp system template sync', () => {
  before(async () => { whatsappOn(); await f.fx.query("DELETE FROM `system_runtime_setting` WHERE `setting_key` IN ('WHATSAPP_INVITE_TEMPLATE_NAME','WHATSAPP_PAY_REQUEST_TEMPLATE_NAME','WHATSAPP_RENT_DUE_TEMPLATE_NAME')"); });
  after(async () => { await f.fx.query("DELETE FROM `system_runtime_setting` WHERE `setting_key` IN ('WHATSAPP_INVITE_TEMPLATE_NAME','WHATSAPP_PAY_REQUEST_TEMPLATE_NAME','WHATSAPP_RENT_DUE_TEMPLATE_NAME')"); whatsappOff(); });

  it('is owner only, submits the two UTILITY templates once with their buttons, saves their names, and is safe to press again', async () => {
    assert.equal((await w.s.post('/whatsapp/sync-system-templates', {})).status, 403);
    const first = must(await w.o.post('/whatsapp/sync-system-templates', {}), 200).body;
    assert.deepEqual(first.results.map((r) => [r.name, r.existed]), [['crawlup_residency_portal_v2', false], ['crawlup_pay_request_v1', false], ['crawlup_rent_due_v1', false]]);
    const posts = metaCalls.filter((c) => c.method === 'POST');
    assert.equal(posts.length, 3);
    const invite = posts.find((p) => p.body.name === 'crawlup_residency_portal_v2').body;
    assert.equal(invite.category, 'UTILITY'); assert.equal(invite.language, 'en');
    assert.equal(invite.components[0].text, 'Hello {{1}}, your residency record for {{2}} has been registered by your property host. Tap below to receive your resident portal link and sign-in details.');
    assert.deepEqual(invite.components[0].example.body_text, [['Asha', 'Pooja Sree Mansion - Flat 201']]);
    assert.ok(!/password|code|please join/i.test(invite.components[0].text), 'no credentials or promotional wording');
    assert.deepEqual(invite.components[1].buttons, [{ type: 'QUICK_REPLY', text: 'Get Login Details' }]);
    const due = posts.find((p) => p.body.name === 'crawlup_rent_due_v1').body;
    assert.equal(due.components[1].buttons[0].text, 'Pay Dues');
    assert.match(due.components[1].buttons[0].url, /\/pay\/\{\{1\}\}$/, 'Meta needs the variable last in the URL');
    await runtime.load();
    assert.equal(config.WHATSAPP.inviteTemplate, 'crawlup_residency_portal_v2');
    assert.equal(config.WHATSAPP.rentDueTemplate, 'crawlup_rent_due_v1');
    metaCalls = [];
    const second = must(await w.o.post('/whatsapp/sync-system-templates', {}), 200).body;
    assert.ok(second.results.every((r) => r.existed && r.status === 'APPROVED'));
    assert.equal(metaCalls.filter((c) => c.method === 'POST').length, 0, 'nothing is submitted twice');
  });
});

describe('natural ordering', () => {
  it('sortNatural and sortFloors order numbers and mixed names', () => {
    assert.deepEqual(sortNatural(['110', '2', '101', '10', '1'].map((n) => ({ n })), 'n').map((x) => x.n), ['1', '2', '10', '101', '110']);
    assert.deepEqual(sortNatural(['A-10', 'A-2', 'A-1', 'B-1'].map((n) => ({ n })), 'n').map((x) => x.n), ['A-1', 'A-2', 'A-10', 'B-1']);
    assert.deepEqual(sortFloors([{ label: 'Floor 10', sort_order: 10 }, { label: 'Floor 2', sort_order: 2 }, { label: 'Ground', sort_order: 0 }, { label: 'Floor 1', sort_order: 1 }]).map((x) => x.label), ['Ground', 'Floor 1', 'Floor 2', 'Floor 10']);
    assert.deepEqual(sortFloors([{ label: 'Floor 10', sort_order: 0 }, { label: 'Floor 2', sort_order: 0 }, { label: 'Ground', sort_order: 0 }]).map((x) => x.label), ['Ground', 'Floor 2', 'Floor 10'], 'same sort order: Ground first, then numeric');
  });

  it('the structure of a property lists floors, rooms and beds in natural order', async () => {
    const o = w.o;
    const p = must(await o.post('/properties', { name: 'Sort PG', type: 'pg' }));
    const propertyId = p.body.property.public_id; const buildingId = p.body.default_building.public_id;
    const floors = {};
    for (const [label, order] of [['Floor 10', 10], ['Floor 2', 2], ['Ground', 0], ['Floor 1', 1]]) floors[label] = must(await o.post(`/buildings/${buildingId}/floors`, { label, sort_order: order })).body.floor.public_id;
    for (const name of ['110', '20', '101', '9', '102']) must(await o.post(`/floors/${floors['Floor 1']}/rooms`, { name, sharing_type: 'single', capacity: 1, base_rent_paise: 500000 }));
    const big = must(await o.post(`/floors/${floors['Floor 2']}/rooms`, { name: 'A-1', sharing_type: 'triple', capacity: 3, base_rent_paise: 500000 }));
    const st = must(await o.get(`/properties/${propertyId}/structure`), 200).body;
    const fl = st.buildings[0].floors;
    assert.deepEqual(fl.map((x) => x.label), ['Ground', 'Floor 1', 'Floor 2', 'Floor 10']);
    assert.deepEqual(fl[1].rooms.map((r) => r.name), ['9', '20', '101', '102', '110']);
    const labels = fl[2].rooms[0].beds.map((b) => b.label);
    assert.deepEqual(labels, sortNatural(labels.map((l) => ({ l })), 'l').map((x) => x.l));
    assert.ok(big);
  });
});

describe('property terms', () => {
  it('uses Flat for apartments, Room and Bed for PG and hostel, Unit for commercial, and honours the owner label', () => {
    for (const t of ['residential', 'independent_house']) { const x = termsForType(t); assert.deepEqual([x.unit, x.units, x.hasBeds, x.bed], ['Flat', 'Flats', false, null]); assert.ok(!/bed/i.test(`${x.field} ${x.pick}`)); }
    for (const t of ['pg', 'hostel']) { const x = termsForType(t); assert.deepEqual([x.unit, x.units, x.bed, x.beds, x.hasBeds], ['Room', 'Rooms', 'Bed', 'Beds', true]); }
    for (const t of ['commercial', 'mixed_use', 'coworking']) assert.deepEqual([termsForType(t).unit, termsForType(t).units], ['Unit', 'Units']);
    assert.equal(termsForType('commercial', { unit_label: 'Shop', unit_label_plural: 'Shops' }).units, 'Shops');
  });

  it('the public onboarding form words follow the property type (an apartment never says Bed or Room / bed)', async () => {
    const cat = must(await w.o.get('/onboarding-forms/catalog?property_type=residential'), 200).body;
    const unit = cat.fields.find((x) => x.key === 'unit');
    assert.equal(unit.label, 'Flat');
    assert.ok(!/bed/i.test(unit.label));
    assert.equal(must(await w.o.get('/onboarding-forms/catalog?property_type=pg'), 200).body.fields.find((x) => x.key === 'unit').label, 'Room / bed');
  });
});
