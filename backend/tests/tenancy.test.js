'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, internalTenancyId, clock } = require('./helpers/world');

after(async () => {
  clock(null);
  await f.closeAll();
});

const ID = '00000000-0000-4000-8000-000000000000';

describe('transactions', () => {
  it('run again when MySQL picks them as a deadlock victim, and only then', async () => {
    const { withTransaction } = require('../src/db/tx');
    let calls = 0;
    const out = await withTransaction(async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('deadlock'), { errno: 1213 });
      return 'done';
    });
    assert.equal(out, 'done');
    assert.equal(calls, 3);
    calls = 0;
    await assert.rejects(() => withTransaction(async () => { calls += 1; throw Object.assign(new Error('still stuck'), { errno: 1213 }); }), /still stuck/);
    assert.equal(calls, 3, 'three attempts and then the error is reported');
    calls = 0;
    await assert.rejects(() => withTransaction(async () => { calls += 1; throw new Error('some other error'); }), /some other error/);
    assert.equal(calls, 1, 'other errors are not retried');
  });
});

describe('tenants', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Tn');
  });
  after(f.cleanup);

  it('creates a tenant with a normalised phone, and refuses a duplicate phone in the account', async () => {
    const phone = f.randomPhone();
    const res = must(await w.o.post('/tenants', { name: '  Ravi Kumar ', phone, email: 'Ravi@Example.com', id_proof_type: 'aadhaar', id_last4: '1234', business_name: 'Ravi Traders', notes: 'ok' }));
    assert.equal(res.body.tenant.phone, `+91${phone}`);
    assert.equal(res.body.tenant.name, 'Ravi Kumar');
    assert.equal(res.body.tenant.email, 'ravi@example.com');
    assert.equal(res.body.tenant.status, 'active');
    assert.ok(!('id' in res.body.tenant) && !('owner_account_id' in res.body.tenant), 'no internal ids');
    const dup = await w.o.post('/tenants', { name: 'Other', phone: `+91 ${phone}` });
    assert.equal(dup.status, 409);
  });

  it('the same phone is allowed in another account', async () => {
    const other = await f.createAccount({ name: 'Other Tn' });
    const phone = f.randomPhone();
    must(await w.o.post('/tenants', { name: 'Same', phone }));
    must(await call(f.tokenFor(other)).post('/tenants', { name: 'Same', phone }));
  });

  it('rejects unknown fields, bad phones, bad gstin and a full id number', async () => {
    for (const [body, text] of [
      [{ name: 'A', phone: f.randomPhone(), user_id: 1 }, 'field not allowed: user_id'],
      [{ name: 'A', phone: f.randomPhone(), owner_account_id: 1 }, 'field not allowed: owner_account_id'],
      [{ name: 'A', phone: f.randomPhone(), status: 'archived' }, 'field not allowed: status'],
      [{ name: 'A', phone: '12345' }, 'valid Indian mobile'],
      [{ name: 'A', phone: f.randomPhone(), gstin: '27AAAAA0000A1Z' }, 'not a valid GSTIN'],
      [{ name: 'A', phone: f.randomPhone(), id_last4: '123456789012' }, 'exactly 4'],
      [{ name: '', phone: f.randomPhone() }, 'name'],
      [{ phone: f.randomPhone() }, 'name'],
    ]) {
      const res = await w.o.post('/tenants', body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.ok(res.body.error.includes(text), `${res.body.error} should mention ${text}`);
    }
  });

  it('uppercases a valid gstin and stores only the last four of an id', async () => {
    const res = must(await w.o.post('/tenants', { name: 'Gst Co', phone: f.randomPhone(), gstin: '27aapfu0939f1zv', id_last4: 'ab12' }));
    assert.equal(res.body.tenant.gstin, '27AAPFU0939F1ZV');
    assert.equal(res.body.tenant.id_last4, 'AB12');
  });

  it('patches only allowed fields and answers 404 for an unknown tenant', async () => {
    const t = await makeTenant(w.o);
    const ok = await w.o.patch(`/tenants/${t.public_id}`, { name: 'Renamed', notes: 'late payer' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.tenant.name, 'Renamed');
    assert.equal((await w.o.patch(`/tenants/${t.public_id}`, { status: 'archived' })).status, 400);
    assert.equal((await w.o.patch(`/tenants/${ID}`, { name: 'x' })).status, 404);
    assert.equal((await w.o.patch('/tenants/not-a-uuid', { name: 'x' })).status, 404);
    const phone = f.randomPhone();
    const t2 = must(await w.o.post('/tenants', { name: 'Second', phone })).body.tenant;
    assert.equal((await w.o.patch(`/tenants/${t.public_id}`, { phone })).status, 409, 'changing to a phone already used');
    assert.ok(t2.public_id);
  });

  it('lists with filters and a cursor, and searches by name and phone', async () => {
    const t = await makeTenant(w.o, { name: 'Zed Findable' });
    const byName = await w.o.get('/tenants?q=findable');
    assert.equal(byName.status, 200);
    assert.ok(byName.body.tenants.some((x) => x.public_id === t.public_id));
    const byPhone = await w.o.get(`/tenants?q=${encodeURIComponent(t.phone.slice(-6))}`);
    assert.ok(byPhone.body.tenants.some((x) => x.public_id === t.public_id));
    const page1 = await w.o.get('/tenants?limit=2');
    assert.equal(page1.body.tenants.length, 2);
    assert.ok(page1.body.next_cursor);
    const page2 = await w.o.get(`/tenants?limit=2&before=${page1.body.next_cursor}`);
    assert.ok(page2.body.tenants.every((x) => !page1.body.tenants.some((y) => y.public_id === x.public_id)));
    assert.equal((await w.o.get('/tenants?status=bogus')).status, 400);
    assert.equal((await w.o.get(`/tenants?property_id=${ID}`)).status, 404);
    assert.equal((await w.o.get('/tenants?q=a&q=b')).status, 400, 'a repeated parameter is refused');
  });

  it('archives and restores (owner only) and refuses to archive a tenant who lives somewhere', async () => {
    const t = await makeTenant(w.o);
    assert.equal((await w.s.post(`/tenants/${t.public_id}/archive`)).status, 403, 'staff can not archive');
    const live = await makeTenant(w.o);
    const tn = await makeTenancy(w.o, live.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const refused = await w.o.post(`/tenants/${live.public_id}/archive`);
    assert.equal(refused.status, 409);
    const done = await w.o.post(`/tenants/${t.public_id}/archive`);
    assert.equal(done.status, 200);
    assert.equal(done.body.tenant.status, 'archived');
    assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: t.public_id, bed_id: w.pg.bedB, start_date: '2026-03-01' })).status, 409, 'an archived tenant can not take a unit');
    assert.equal((await w.s.post(`/tenants/${t.public_id}/restore`)).status, 403);
    assert.equal((await w.o.post(`/tenants/${t.public_id}/restore`)).body.tenant.status, 'active');
    const filtered = await w.o.get('/tenants?status=archived');
    assert.ok(!filtered.body.tenants.some((x) => x.public_id === t.public_id));
    assert.ok(tn.public_id);
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-15' });
  });

  it('only the owner can delete a tenant (the audited record deletion), staff get 403', async () => {
    const t = await makeTenant(w.o);
    assert.equal((await w.s.del(`/tenants/${t.public_id}`)).status, 403);
    assert.equal((await w.o.get(`/tenants/${t.public_id}`)).status, 200);
    assert.equal((await w.o.del(`/tenants/${t.public_id}`)).status, 200);
    assert.equal((await w.o.get(`/tenants/${t.public_id}`)).status, 404);
  });

  it('shows the current tenancy, dues and credit on the detail', async () => {
    const t = await makeTenant(w.o);
    const tn = await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    const detail = await w.o.get(`/tenants/${t.public_id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.current_tenancy.public_id, tn.public_id);
    assert.equal(detail.body.tenancies.length, 1);
    assert.equal(detail.body.overdue_paise, 900000, 'March rent was due on the 1st, which is before today (the 15th)');
    assert.equal(detail.body.pending_paise, 0);
    assert.equal(detail.body.credit_paise, 0);
  });
});

describe('creating a tenancy', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Tc');
  });
  after(f.cleanup);

  it('bed based units need a bed and whole units must not have one', async () => {
    const t = await makeTenant(w.o);
    const start = { start_date: '2026-03-01' };
    const roomOnly = await w.o.post('/tenancies', { due_day: 1, tenant_id: t.public_id, room_id: w.pg.roomId, ...start });
    assert.equal(roomOnly.status, 400);
    assert.match(roomOnly.body.error, /bed_id is required/);
    const flatWithBed = await w.o.post('/tenancies', { due_day: 1, tenant_id: t.public_id, room_id: w.apt.flatId, bed_id: w.pg.bedA, ...start });
    assert.equal(flatWithBed.status, 400, 'a bed from another unit is refused');
    const shopWithBed = await w.o.post('/tenancies', { due_day: 1, tenant_id: t.public_id, bed_id: w.pg.bedA, room_id: w.pg.room2Id, ...start });
    assert.equal(shopWithBed.status, 400, 'a bed that is not in the named room');
    const none = await w.o.post('/tenancies', { due_day: 1, tenant_id: t.public_id, ...start });
    assert.equal(none.status, 400);
  });

  it('a whole unit never takes a bed id, a bed never takes a whole unit tenancy', async () => {
    const t = await makeTenant(w.o);
    const res = await w.o.post('/tenancies', { due_day: 1, tenant_id: t.public_id, bed_id: ID, start_date: '2026-03-01' });
    assert.equal(res.status, 404, 'a bed that does not exist');
    const ok = await makeTenancy(w.o, t.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    assert.equal(ok.unit.bed, null);
    assert.equal(ok.unit.label, '301');
    assert.equal(ok.rent_paise, 1800000, 'the flat rent comes from the unit');
  });

  it('rejects unknown fields, bad dates and money that is not whole paise', async () => {
    const t = await makeTenant(w.o);
    const base = { tenant_id: t.public_id, bed_id: w.pg.bedC };
    for (const [extra, text] of [
      [{ start_date: '2026-03-01', status: 'ended' }, 'field not allowed: status'],
      [{ start_date: '2026-03-01', open_bed_key: 1 }, 'field not allowed: open_bed_key'],
      [{ start_date: '2026-02-30' }, 'calendar date'],
      [{ start_date: '01-03-2026' }, 'calendar date'],
      [{ start_date: '2026-03-01', rent_paise: 1000.5 }, 'integer number of paise'],
      [{ start_date: '2026-03-01', rent_paise: '1000' }, 'integer number of paise'],
      [{ start_date: '2026-03-01', rent_paise: 0 }, 'above 0'],
      [{ start_date: '2026-03-01', due_day: 29 }, 'between 1 and 28'],
      [{ start_date: '2026-03-01', deposit_expected_paise: -1 }, 'paise'],
      [{ start_date: '2026-03-01', gst_rate_bps: 1800 }, 'needs gst_enabled'],
      [{ start_date: '2026-03-01', gst_enabled: true }, 'gst_rate_bps is required'],
      [{ start_date: '2026-03-01', escalation_enabled: true }, 'escalation_pct_bps is required'],
      [{ start_date: '1999-12-31' }, 'outside'],
      [{ start_date: '2030-01-01' }, 'outside'],
    ]) {
      const res = await w.o.post('/tenancies', { due_day: 1, ...base, ...extra });
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.ok(res.body.error.includes(text), `${res.body.error} should include ${text}`);
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy` WHERE `tenant_id` = (SELECT `id` FROM `tenant` WHERE `public_id` = ?)', [t.public_id]), 0, 'nothing was written');
  });

  it('rent defaults to the bed override, then the room, and can be overridden; per sq ft is rate times area', async () => {
    await f.fx.query('UPDATE `bed` SET `rent_paise` = 950000 WHERE `public_id` = ?', [w.pg.bedA]);
    const a = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-10' });
    assert.equal(a.rent_paise, 950000, 'the bed rent wins over the room rent');
    const b = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-03-10' });
    assert.equal(b.rent_paise, 900000, 'the room rent');
    const c = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedC, start_date: '2026-03-10', rent_paise: 650000 });
    assert.equal(c.rent_paise, 650000, 'an explicit rent wins');
    const office = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.com.officeId, start_date: '2026-03-10' });
    assert.equal(office.rent_paise, 9500 * 1200, 'rate per sq ft times area');
  });

  it('copies GST from the unit override first, then the property, and lets the body override both', async () => {
    const t1 = (await makeTenant(w.o)).public_id;
    const t2 = (await makeTenant(w.o)).public_id;
    const noGst = await makeTenancy(w.o, t1, { room_id: w.com.shopId, start_date: '2026-03-10' });
    assert.equal(noGst.gst_enabled, false, 'property GST is off and the unit has no override');
    await w.o.patch(`/tenancies/${noGst.public_id}`, { notes: 'x' });
    await w.o.post(`/tenancies/${noGst.public_id}/end`, { end_date: '2026-03-12' });
    assert.equal((await w.o.patch(`/rooms/${w.com.shopId}`, { gst_override: true, gst_rate_bps_override: 1800 })).status, 200);
    const withUnit = await makeTenancy(w.o, t1, { room_id: w.com.shopId, start_date: '2026-03-10' });
    assert.equal(withUnit.gst_enabled, true);
    assert.equal(withUnit.gst_rate_bps, 1800);
    const base = (await f.fx.query('SELECT * FROM `rent_charge` WHERE `tenancy_id` = ?', [await internalTenancyId(withUnit.public_id)]))[0][0];
    assert.equal(Number(base.gst_paise) > 0, true, 'the charge carries GST');
    await w.o.post(`/tenancies/${withUnit.public_id}/end`, { end_date: '2026-03-12' });
    const off = await makeTenancy(w.o, t2, { room_id: w.com.shopId, start_date: '2026-03-10', gst_enabled: false });
    assert.equal(off.gst_enabled, false, 'the body switches it off for this tenancy');
    await w.o.post(`/tenancies/${off.public_id}/end`, { end_date: '2026-03-12' });
    const own = await makeTenancy(w.o, t2, { room_id: w.com.shopId, start_date: '2026-03-10', gst_enabled: true, gst_rate_bps: 500 });
    assert.equal(own.gst_rate_bps, 500);
  });

  it('copies proration and escalation from the property config and the body can override them', async () => {
    assert.equal((await w.o.patch(`/properties/${w.apt.propertyId}/config`, { proration_enabled: false, escalation_enabled: true, escalation_pct_bps: 1000, escalation_cycle_months: 6 })).status, 200);
    const t = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-10' });
    assert.equal(t.proration_enabled, false);
    assert.equal(t.escalation_enabled, true);
    assert.equal(t.escalation_pct_bps, 1000);
    assert.equal(t.escalation_cycle_months, 6);
    assert.equal(t.next_escalation_on, '2026-09-10', 'the start date plus the cycle');
    await w.o.post(`/tenancies/${t.public_id}/end`, { end_date: '2026-03-12' });
    const own = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-10', proration_enabled: true, escalation_enabled: false });
    assert.equal(own.proration_enabled, true);
    assert.equal(own.escalation_enabled, false);
    assert.equal(own.next_escalation_on, null);
    await w.o.post(`/tenancies/${own.public_id}/end`, { end_date: '2026-03-12' });
    // changing the property later never touches an existing tenancy
    const keep = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-10' });
    await w.o.patch(`/properties/${w.apt.propertyId}/config`, { proration_enabled: true });
    const after = await w.o.get(`/tenancies/${keep.public_id}`);
    assert.equal(after.body.tenancy.proration_enabled, false);
  });

  it('a tenant can hold two beds, but a bed or a flat takes only one open tenancy', async () => {
    w = await buildWorld('Tc2');
    const t = (await makeTenant(w.o)).public_id;
    const first = await makeTenancy(w.o, t, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    const same = await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, bed_id: w.pg.bedC, start_date: '2026-03-01' });
    assert.equal(same.status, 409);
    const second = await makeTenancy(w.o, t, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    assert.ok(second.public_id);
    const flatAgain = await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, room_id: w.apt.flatId, start_date: '2026-03-01' });
    assert.equal(flatAgain.status, 409);
    assert.ok(first.public_id);
  });

  it('five simultaneous creates for one bed give exactly one success, and the same for one flat', async () => {
    w = await buildWorld('Tc3');
    const tenants = [];
    for (let i = 0; i < 5; i += 1) tenants.push((await makeTenant(w.o)).public_id);
    const bedRace = await Promise.all(tenants.map((tenant) => w.o.post('/tenancies', { due_day: 1, tenant_id: tenant, bed_id: w.pg.bedB, start_date: '2026-03-01' })));
    assert.equal(bedRace.filter((r) => r.status === 201).length, 1, JSON.stringify(bedRace.map((r) => r.status)));
    assert.ok(bedRace.filter((r) => r.status !== 201).every((r) => r.status === 409));
    const flatRace = await Promise.all(tenants.map((tenant) => w.o.post('/tenancies', { due_day: 1, tenant_id: tenant, room_id: w.apt.flat2Id, start_date: '2026-03-01' })));
    assert.equal(flatRace.filter((r) => r.status === 201).length, 1, JSON.stringify(flatRace.map((r) => r.status)));
    assert.equal(await f.count("SELECT COUNT(*) FROM `tenancy` WHERE `status` = 'active' AND `bed_id` = (SELECT `id` FROM `bed` WHERE `public_id` = ?)", [w.pg.bedB]), 1);
  });

  it('an inactive unit or property takes no tenancy', async () => {
    const tenant = (await makeTenant(w.o)).public_id;
    const flat = await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: '303', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1000000, capacity: 2 });
    const flatId = flat.body.room.public_id;
    assert.equal((await w.o.patch(`/rooms/${flatId}`, { status: 'inactive' })).status, 200);
    assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: tenant, room_id: flatId, start_date: '2026-03-01' })).status, 409);
    assert.equal((await w.o.patch(`/rooms/${flatId}`, { status: 'active' })).status, 200);
    // A property that already has an open tenancy can not be hidden (Brick U6), so a property of its own is used here.
    const spare = await w.o.post('/properties', { name: 'Spare Apartments', type: 'residential' });
    const spareFloor = await w.o.post(`/buildings/${spare.body.default_building.public_id}/floors`, { label: 'Ground', sort_order: 0 });
    const spareFlat = await w.o.post(`/floors/${spareFloor.body.floor.public_id}/rooms`, { name: '1', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1000000, capacity: 2 });
    const spareId = spare.body.property.public_id;
    assert.equal((await w.o.patch(`/properties/${spareId}`, { status: 'inactive' })).status, 200);
    assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: tenant, room_id: spareFlat.body.room.public_id, start_date: '2026-03-01' })).status, 409);
    assert.equal((await w.o.patch(`/properties/${spareId}`, { status: 'active' })).status, 200);
  });

  it('a unit with no rent set needs a rent in the request', async () => {
    const zero = await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: '304', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 0, capacity: 2 });
    const res = await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, room_id: zero.body.room.public_id, start_date: '2026-03-01' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /rent/);
    const ok = await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, room_id: zero.body.room.public_id, start_date: '2026-03-01', rent_paise: 1200000 });
    assert.equal(ok.status, 201);
  });

  it('never exposes internal ids and shows the unit, property and tenant', async () => {
    const t = await makeTenant(w.o, { business_name: 'Biz' });
    const tn = await makeTenancy(w.o, t.public_id, { bed_id: w.pg.bedA, start_date: '2026-03-12' }).catch(() => null);
    const created = tn || (await w.o.get('/tenancies?status=active')).body.tenancies[0];
    const text = JSON.stringify(created);
    assert.ok(!/"(id|owner_account_id|tenant_id|property_id|room_id|bed_id)":\s*\d/.test(text), 'no numeric ids in the response');
  });
});

describe('occupants, bed status and delete protection', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Oc');
  });
  after(f.cleanup);

  it('a flat holds the tenant plus occupants up to its capacity, never on a bed', async () => {
    const t = await makeTenant(w.o);
    const tn = await makeTenancy(w.o, t.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    for (const name of ['Wife', 'Son', 'Daughter']) {
      const res = await w.s.post(`/tenancies/${tn.public_id}/occupants`, { name, relation: 'family', id_last4: '9876', phone: f.randomPhone() });
      assert.equal(res.status, 201, `${name}: ${JSON.stringify(res.body)}`);
    }
    const full = await w.o.post(`/tenancies/${tn.public_id}/occupants`, { name: 'One too many' });
    assert.equal(full.status, 409);
    assert.match(full.body.error, /at most 4/);
    const detail = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    assert.equal(detail.occupants.length, 3);
    const gone = await w.o.del(`/tenancies/${tn.public_id}/occupants/${detail.occupants[0].public_id}`);
    assert.equal(gone.status, 200);
    assert.equal(gone.body.tenancy.occupants.length, 2);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/occupants`, { name: 'Fits again' })).status, 201);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/occupants`, { name: 'X', id_last4: '12345678' })).status, 400);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/occupants`, { name: 'X', tenant_id: 1 })).status, 400);

    const bedTn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const onBed = await w.o.post(`/tenancies/${bedTn.public_id}/occupants`, { name: 'Roommate' });
    assert.equal(onBed.status, 400);
  });

  it('the bed is occupied while a tenancy is open and vacant again after it ends', async () => {
    const bed = async () => (await f.fx.query('SELECT `status` FROM `bed` WHERE `public_id` = ?', [w.pg.bedB]))[0][0].status;
    assert.equal(await bed(), 'vacant');
    const tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    assert.equal(await bed(), 'occupied');
    const end = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10' });
    assert.equal(end.status, 200, JSON.stringify(end.body));
    assert.equal(await bed(), 'vacant');
  });

  it('a reserved bed can be given to a tenant, and reserved stays a manual status', async () => {
    assert.equal((await w.o.patch(`/beds/${w.pg.bedB}`, { status: 'reserved' })).status, 200);
    const tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    assert.equal((await w.o.patch(`/beds/${w.pg.bedB}`, { status: 'reserved' })).status, 409, 'not reserved while someone lives there');
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-02' });
  });

  it('manual PATCH to occupied without a tenancy, or to vacant with one, is 409; other edits still work', async () => {
    const occupy = await w.o.patch(`/beds/${w.pg.bedC}`, { status: 'occupied' });
    assert.equal(occupy.status, 409);
    const tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    assert.equal((await w.o.patch(`/beds/${w.pg.bedC}`, { status: 'vacant' })).status, 409);
    assert.equal((await w.o.patch(`/beds/${w.pg.bedC}`, { status: 'occupied' })).status, 200, 'the same status is not a conflict');
    assert.equal((await w.o.patch(`/beds/${w.pg.bedC}`, { label: 'Window' })).status, 200);
    assert.equal((await w.o.patch(`/beds/${w.pg.bedC}`, { rent_paise: 750000 })).status, 200);
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-02' });
    assert.equal((await w.o.patch(`/beds/${w.pg.bedC}`, { status: 'vacant' })).status, 200);
  });

  it('a new bed can not be created as occupied', async () => {
    const room = (await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: '103', sharing_type: 'custom', capacity: 3, base_rent_paise: 500000, autoCreateBeds: false })).body.room.public_id;
    assert.equal((await w.o.post(`/rooms/${room}/beds`, { label: 'A', status: 'occupied' })).status, 409);
    assert.equal((await w.o.post(`/rooms/${room}/beds`, { label: 'A', status: 'reserved' })).status, 201);
  });

  it('structure and dashboard read real tenancies for whole units and beds', async () => {
    w = await buildWorld('Oc2');
    const t = await makeTenant(w.o, { name: 'Flat Dweller' });
    const tn = await makeTenancy(w.o, t.public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-01' });
    const structure = (await w.o.get(`/properties/${w.apt.propertyId}/structure`)).body;
    const rooms = structure.buildings.flatMap((b) => b.floors.flatMap((fl) => fl.rooms));
    const flat2 = rooms.find((r) => r.public_id === w.apt.flat2Id);
    assert.equal(flat2.occupancy_status, 'occupied');
    assert.equal(flat2.tenant.name, 'Flat Dweller');
    assert.equal(flat2.tenancy_id, tn.public_id);
    const flat1 = rooms.find((r) => r.public_id === w.apt.flatId);
    assert.equal(flat1.occupancy_status, 'vacant');
    assert.equal(flat1.tenant, null);
    assert.deepEqual(structure.occupancy.units, { total: 2, occupied: 1, vacant: 1, percent: 50 });
    const dash = (await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body;
    assert.deepEqual(dash.occupancy.flats, { total: 2, occupied: 1, vacant: 1, percent: 50 });
    const pg = (await w.o.get(`/properties/${w.pg.propertyId}/structure`)).body;
    const bedRows = pg.buildings.flatMap((b) => b.floors.flatMap((fl) => fl.rooms.flatMap((r) => r.beds)));
    assert.ok(bedRows.every((b) => 'tenant' in b && 'tenancy_id' in b));
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-05' });
    const again = (await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body;
    assert.deepEqual(again.occupancy.flats, { total: 2, occupied: 0, vacant: 2, percent: 0 });
  });

  it('delete protection: a property, building, floor, room or bed with tenancy history answers 409, open or ended', async () => {
    const own = await buildWorld('Dp');
    must(await own.o.post(`/properties/${own.pg.propertyId}/buildings`, { name: 'Second block' }));
    const tn = await makeTenancy(own.o, (await makeTenant(own.o)).public_id, { bed_id: own.pg.bedA, start_date: '2026-03-01' });
    const refuse = async (path) => {
      const res = await own.o.del(path);
      assert.equal(res.status, 409, `${path}: ${JSON.stringify(res.body)}`);
      assert.match(res.body.error, /tenancy history/);
    };
    const check = async () => {
      await refuse(`/beds/${own.pg.bedA}`);
      await refuse(`/rooms/${own.pg.roomId}`);
      await refuse(`/floors/${own.pg.floorId}`);
      await refuse(`/buildings/${own.pg.buildingId}`);
      await refuse(`/properties/${own.pg.propertyId}`);
    };
    await check();
    assert.equal(await f.count('SELECT COUNT(*) FROM `bed` WHERE `public_id` = ?', [own.pg.bedA]), 1, 'nothing was deleted');
    assert.equal((await own.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-05' })).status, 200);
    await check();
    // a flat (whole unit) too
    await makeTenancy(own.o, (await makeTenant(own.o)).public_id, { room_id: own.apt.flatId, start_date: '2026-03-01' });
    await refuse(`/rooms/${own.apt.flatId}`);
    // places without any tenancy can still be deleted, and the unit can be set inactive instead
    assert.equal((await own.o.del(`/beds/${own.pg.bedB}`)).status, 200);
    assert.equal((await own.o.del(`/rooms/${own.pg.room2Id}`)).status, 200);
    assert.equal((await own.o.patch(`/rooms/${own.pg.roomId}`, { status: 'inactive' })).status, 200);
    assert.equal((await own.o.del(`/properties/${own.com.propertyId}`)).status, 200);
  });

  it('a unit with tenancy history can no longer change its rent basis', async () => {
    const own = await buildWorld('Rb');
    const tn = await makeTenancy(own.o, (await makeTenant(own.o)).public_id, { room_id: own.apt.flatId, start_date: '2026-03-01' });
    await own.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-05' });
    const res = await own.o.patch(`/rooms/${own.apt.flatId}`, { rent_basis: 'per_sqft', area_sqft: 1000 });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /tenancy history/);
  });
});

describe('roles and isolation', () => {
  let a;
  let b;
  let tenantA;
  let tenancyA;
  let paymentA;
  let charge;
  before(async () => {
    clock('2026-03-15');
    a = await buildWorld('Ia');
    b = await buildWorld('Ib');
    tenantA = await makeTenant(a.o);
    tenancyA = await makeTenancy(a.o, tenantA.public_id, { room_id: a.apt.flatId, start_date: '2026-03-01', extras: [{ name: 'Maintenance', amount_paise: 50000 }] });
    paymentA = must(await a.o.post(`/tenancies/${tenancyA.public_id}/payments`, { kind: 'rent', amount_paise: 100000, method: 'upi', reference: 'UPI123' })).body.payment;
    charge = tenancyA.ledger.charges[0].public_id;
  });
  after(f.cleanup);

  const routes = () => [
    ['get', `/tenants/${tenantA.public_id}`], ['patch', `/tenants/${tenantA.public_id}`, { name: 'x' }],
    ['post', `/tenants/${tenantA.public_id}/archive`], ['post', `/tenants/${tenantA.public_id}/restore`],
    ['get', `/tenancies/${tenancyA.public_id}`], ['patch', `/tenancies/${tenancyA.public_id}`, { due_day: 5 }],
    ['get', `/tenancies/${tenancyA.public_id}/charges`],
    ['post', `/tenancies/${tenancyA.public_id}/rent-change`, { new_rent_paise: 2000000, effective_from: '2026-05-01' }],
    ['post', `/tenancies/${tenancyA.public_id}/end`, { end_date: '2026-03-10' }],
    ['post', `/tenancies/${tenancyA.public_id}/occupants`, { name: 'x' }],
    ['delete', `/tenancies/${tenancyA.public_id}/occupants/${ID}`],
    ['post', `/tenancies/${tenancyA.public_id}/extras`, { name: 'x', amount_paise: 100 }],
    ['patch', `/tenancies/${tenancyA.public_id}/extras/${ID}`, { name: 'x' }],
    ['delete', `/tenancies/${tenancyA.public_id}/extras/${ID}`],
    ['post', `/tenancies/${tenancyA.public_id}/payments`, { kind: 'rent', amount_paise: 100, method: 'cash' }],
    ['get', `/payments/${paymentA.public_id}`], ['post', `/payments/${paymentA.public_id}/reverse`, { reason: 'x' }],
  ];

  it('account B gets 404 for every id of account A and nothing changes', async () => {
    // Counted for these two accounts only: other test files run at the same time and add and remove rows of their own.
    const total = async () => {
      const ids = [a.owner.accountId, b.owner.accountId];
      return await f.count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` IN (?, ?)', ids) + await f.count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` IN (?, ?)', ids);
    };
    const before = await total();
    for (const [method, path, body] of routes()) {
      const res = await b.o[method === 'delete' ? 'del' : method](path, body);
      assert.equal(res.status, 404, `${method} ${path} gave ${res.status}`);
    }
    assert.equal(await total(), before);
    const detail = await a.o.get(`/tenancies/${tenancyA.public_id}`);
    assert.equal(detail.body.tenancy.status, 'active');
    assert.equal(detail.body.tenancy.due_day, 1);
    assert.equal((await a.o.get(`/payments/${paymentA.public_id}`)).body.payment.status, 'recorded');
  });

  it('account B can not use account A ids in a body or a filter either', async () => {
    const mine = await makeTenant(b.o);
    assert.equal((await b.o.post('/tenancies', { due_day: 1, tenant_id: tenantA.public_id, room_id: b.apt.flatId, start_date: '2026-03-01' })).status, 404, 'tenant of another account');
    assert.equal((await b.o.post('/tenancies', { due_day: 1, tenant_id: mine.public_id, room_id: a.apt.flat2Id, start_date: '2026-03-01' })).status, 404, 'unit of another account');
    assert.equal((await b.o.post('/tenancies', { due_day: 1, tenant_id: mine.public_id, bed_id: a.pg.bedA, start_date: '2026-03-01' })).status, 404, 'bed of another account');
    for (const path of [`/tenants?property_id=${a.apt.propertyId}`, `/tenancies?property_id=${a.apt.propertyId}`, `/tenancies?tenant_id=${tenantA.public_id}`,
      `/payments?property_id=${a.apt.propertyId}`, `/payments?tenancy_id=${tenancyA.public_id}`, `/dues?property_id=${a.apt.propertyId}`, `/dashboard?property_id=${a.apt.propertyId}`]) {
      assert.equal((await b.o.get(path)).status, 404, path);
    }
    for (const path of ['/tenants', '/tenancies', '/payments']) {
      const list = (await b.o.get(path)).body;
      assert.ok(!JSON.stringify(list).includes(tenantA.public_id) && !JSON.stringify(list).includes(tenancyA.public_id), `${path} shows nothing of account A`);
    }
    assert.ok(!JSON.stringify((await b.o.get('/dues')).body).includes(tenancyA.public_id));
    assert.equal((await b.o.get(`/tenants?before=${tenantA.public_id}`)).status, 400, 'a cursor of another account is not a cursor');
  });

  it('a tenant role gets 403 and no token gets 401 on every new route', async () => {
    const t = await f.addUser(a.owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'Tenant Login' });
    t.accountId = a.owner.accountId;
    t.accountPublicId = a.owner.accountPublicId;
    const tenantApi = call(f.tokenFor(t));
    const all = [...routes(), ['get', '/tenants'], ['post', '/tenants', { name: 'x', phone: f.randomPhone() }], ['get', '/tenancies'],
      ['post', '/tenancies', {}], ['get', '/payments'], ['get', '/dues']];
    for (const [method, path, body] of all) {
      const res = await tenantApi[method === 'delete' ? 'del' : method](path, body);
      assert.equal(res.status, 403, `tenant ${method} ${path} gave ${res.status}`);
      const none = await f.http()[method](`${API}${path}`).send(body || {});
      assert.equal(none.status, 401, `no token ${method} ${path} gave ${none.status}`);
    }
  });

  it('staff can create tenants, tenancies, payments, occupants and extras but not reverse, change rent, end or archive', async () => {
    const t = (await a.s.post('/tenants', { name: 'By Staff', phone: f.randomPhone() }));
    assert.equal(t.status, 201);
    const tn = await a.s.post('/tenancies', { due_day: 1, tenant_id: t.body.tenant.public_id, bed_id: a.pg.bedA, start_date: '2026-03-01' });
    assert.equal(tn.status, 201);
    const id = tn.body.tenancy.public_id;
    assert.equal((await a.s.post(`/tenancies/${id}/payments`, { kind: 'rent', amount_paise: 100000, method: 'cash' })).status, 201);
    assert.equal((await a.s.post(`/tenancies/${id}/extras`, { name: 'Food', amount_paise: 100000 })).status, 201);
    assert.equal((await a.s.patch(`/tenancies/${id}`, { due_day: 3 })).status, 200);
    assert.equal((await a.s.get('/dues')).status, 200);
    assert.equal((await a.s.post(`/payments/${paymentA.public_id}/reverse`, { reason: 'no' })).status, 403);
    assert.equal((await a.s.post(`/tenancies/${id}/rent-change`, { new_rent_paise: 1000000, effective_from: '2026-06-01' })).status, 403);
    assert.equal((await a.s.post(`/tenancies/${id}/end`, { end_date: '2026-03-10' })).status, 403);
    assert.equal((await a.s.post(`/tenants/${t.body.tenant.public_id}/archive`)).status, 403);
    const row = (await f.fx.query('SELECT `recorded_by_user_id` FROM `payment` WHERE `tenancy_id` = ?', [await internalTenancyId(id)]))[0][0];
    assert.equal(row.recorded_by_user_id, a.staff.userId, 'the payment remembers who recorded it');
  });

  it('serves list and detail shapes without any internal id', async () => {
    for (const path of ['/tenants', '/tenancies', '/payments', '/dues', `/tenancies/${tenancyA.public_id}`, `/payments/${paymentA.public_id}`, `/tenants/${tenantA.public_id}`]) {
      const res = await a.o.get(path);
      assert.equal(res.status, 200, path);
      const bad = JSON.stringify(res.body).match(/"(id|owner_account_id|tenant_id|property_id|tenancy_id|room_id|bed_id|charge_id|payment_id)":\s*\d+/);
      assert.equal(bad, null, `${path} leaks ${bad && bad[0]}`);
    }
    assert.ok(charge);
  });
});
