'use strict';

// Phase 2 vacancy predictor: manual notices, the upcoming list with days left and rent at risk, confirm / relist / cancel, and isolation between accounts.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, call, must, buildWorld, makeTenant, makeTenancy, internalTenancyId, clock } = require('./helpers/world');

let w; let other; let t1; let t2; let ten1; let ten2;

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Vc');
  const o2 = await f.createAccount({ name: 'Other Vc Co' });
  other = call(f.tokenFor(o2));
  t1 = await makeTenant(w.o);
  t2 = await makeTenant(w.o);
  ten1 = await makeTenancy(w.o, t1.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
  ten2 = await makeTenancy(w.o, t2.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
});

after(async () => {
  clock(null);
  await f.closeAll();
});

describe('vacancies', () => {
  let first;

  it('a manual notice is created confirmed, with days left and the rent at risk', async () => {
    const r = must(await w.o.post('/vacancies', { tenancy_id: ten1.public_id, planned_date: '2026-03-22' }));
    first = r.body.vacancy;
    assert.equal(first.status, 'confirmed');
    assert.equal(first.channel, 'manual');
    assert.equal(first.expected_vacate_date, '2026-03-22');
    assert.equal(first.days_remaining, 7);
    assert.equal(first.monthly_rent_at_risk_paise, ten1.rent_paise);
    assert.equal(first.unit.bed.public_id, w.pg.bedA);
    assert.equal(first.property.public_id, w.pg.propertyId);
    assert.equal(first.tenancy_id, ten1.public_id);
  });

  it('refuses a second live notice, a past date, a bad date, an unknown field and a stranger\'s tenancy', async () => {
    const dup = await w.o.post('/vacancies', { tenancy_id: ten1.public_id, planned_date: '2026-03-25' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.vacancy_id, first.public_id);
    assert.equal((await w.o.post('/vacancies', { tenancy_id: ten2.public_id, planned_date: '2026-03-10' })).status, 400);
    assert.equal((await w.o.post('/vacancies', { tenancy_id: ten2.public_id, planned_date: '2027-12-31' })).status, 400);
    assert.equal((await w.o.post('/vacancies', { tenancy_id: ten2.public_id, planned_date: 'soon' })).status, 400);
    assert.equal((await w.o.post('/vacancies', { tenancy_id: ten2.public_id, planned_date: '2026-03-25', status: 'open' })).body.error, 'field not allowed: status');
    assert.equal((await other.post('/vacancies', { tenancy_id: ten2.public_id, planned_date: '2026-03-25' })).status, 404);
    assert.equal((await w.o.post('/vacancies', { tenancy_id: randomUUID(), planned_date: '2026-03-25' })).status, 404);
  });

  it('lists a tenant\'s WhatsApp notice too, buckets them 7 / 15 / 30 days and totals the rent', async () => {
    const tenancyInternal = await internalTenancyId(ten2.public_id);
    const [[row]] = await f.fx.query('SELECT `tenant_id`, `property_id` FROM `tenancy` WHERE `id` = ?', [tenancyInternal]);
    await f.fx.query(
      "INSERT INTO `vacate_notice` (`public_id`, `owner_account_id`, `property_id`, `tenancy_id`, `tenant_id`, `planned_date`, `channel`, `status`) VALUES (?, ?, ?, ?, ?, '2026-04-05', 'whatsapp', 'open')",
      [randomUUID(), w.owner.accountId, row.property_id, tenancyInternal, row.tenant_id]
    );
    const r = must(await w.o.get('/vacancies/upcoming'), 200).body;
    assert.equal(r.window_days, 30);
    assert.deepEqual(r.vacancies.map((v) => v.expected_vacate_date), ['2026-03-22', '2026-04-05']);
    assert.deepEqual(r.vacancies.map((v) => v.days_remaining), [7, 21]);
    assert.equal(r.vacancies[1].channel, 'whatsapp');
    assert.equal(r.summary.within_7.count, 1);
    assert.equal(r.summary.within_15.count, 1);
    assert.equal(r.summary.within_30.count, 2);
    assert.equal(r.summary.within_30.rent_at_risk_paise, ten1.rent_paise + ten2.rent_paise);
    assert.equal(r.summary.total_rent_at_risk_paise, ten1.rent_paise + ten2.rent_paise);
    const narrow = must(await w.o.get('/vacancies/upcoming?days=10'), 200).body;
    assert.equal(narrow.vacancies.length, 1);
    assert.equal((await w.o.get('/vacancies/upcoming?days=0')).status, 400);
    assert.equal((await w.o.get('/vacancies/upcoming?days=abc')).status, 400);
  });

  it('filters by property, lets staff read it, and hides it from another account', async () => {
    assert.equal(must(await w.o.get(`/vacancies/upcoming?property_id=${w.pg.propertyId}`), 200).body.vacancies.length, 2);
    assert.equal(must(await w.o.get(`/vacancies/upcoming?property_id=${w.apt.propertyId}`), 200).body.vacancies.length, 0);
    assert.equal(must(await w.s.get('/vacancies/upcoming'), 200).body.vacancies.length, 2);
    assert.equal(must(await other.get('/vacancies/upcoming'), 200).body.vacancies.length, 0);
    assert.equal((await other.get(`/vacancies/upcoming?property_id=${w.pg.propertyId}`)).status, 404);
  });

  it('confirm, mark_relisted and cancel move the notice, and a cancelled one leaves the list', async () => {
    const list = (await w.o.get('/vacancies/upcoming')).body.vacancies;
    const whatsapp = list.find((v) => v.channel === 'whatsapp');
    const c = must(await w.o.patch(`/vacancies/${whatsapp.public_id}`, { action: 'confirm', planned_date: '2026-04-08' }), 200).body.vacancy;
    assert.equal(c.status, 'confirmed');
    assert.equal(c.expected_vacate_date, '2026-04-08');
    const r = must(await w.o.patch(`/vacancies/${whatsapp.public_id}`, { action: 'mark_relisted' }), 200).body.vacancy;
    assert.equal(r.status, 'relisted');
    assert.equal((await w.o.get('/vacancies/upcoming')).body.vacancies.length, 2, 'a relisted notice is still a coming vacancy');
    assert.equal((await w.o.patch(`/vacancies/${whatsapp.public_id}`, { action: 'mark_relisted' })).status, 409);
    assert.equal((await w.o.patch(`/vacancies/${whatsapp.public_id}`, { action: 'confirm', planned_date: 'x' })).status, 400);
    assert.equal((await w.o.patch(`/vacancies/${first.public_id}`, { action: 'cancel', planned_date: '2026-03-30' })).status, 400);
    assert.equal((await w.o.patch(`/vacancies/${first.public_id}`, { action: 'explode' })).status, 400);
    assert.equal((await other.patch(`/vacancies/${first.public_id}`, { action: 'cancel' })).status, 404);
    const gone = must(await w.o.patch(`/vacancies/${first.public_id}`, { action: 'cancel' }), 200).body.vacancy;
    assert.equal(gone.status, 'cancelled');
    assert.equal((await w.o.patch(`/vacancies/${first.public_id}`, { action: 'confirm' })).status, 409);
    assert.deepEqual((await w.o.get('/vacancies/upcoming')).body.vacancies.map((v) => v.public_id), [whatsapp.public_id]);
    const [logs] = await f.fx.query("SELECT `action` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` LIKE 'vacancy.%'", [w.owner.accountId]);
    assert.ok(logs.length >= 4);
  });

  it('a cancelled notice can be replaced, and an overdue one is listed as overdue until the tenancy ends', async () => {
    const again = must(await w.o.post('/vacancies', { tenancy_id: ten1.public_id, planned_date: '2026-03-16' }));
    clock('2026-03-20');
    const r = (await w.o.get('/vacancies/upcoming')).body.vacancies.find((v) => v.public_id === again.body.vacancy.public_id);
    assert.equal(r.days_remaining, -4);
    assert.equal(r.overdue, true);
    await f.fx.query("UPDATE `tenancy` SET `status` = 'ended', `end_date` = '2026-03-18' WHERE `public_id` = ?", [ten1.public_id]);
    assert.ok(!(await w.o.get('/vacancies/upcoming')).body.vacancies.some((v) => v.public_id === again.body.vacancy.public_id));
    assert.equal((await w.o.patch(`/vacancies/${again.body.vacancy.public_id}`, { action: 'confirm' })).status, 409);
    clock('2026-03-15');
  });
});
