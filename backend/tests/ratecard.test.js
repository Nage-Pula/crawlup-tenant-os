'use strict';

// Brick D1: the owner's rate card and what it fills in. Rule A: nothing is filled until the owner has set it. Rule B: every filled
// value can still be given in the request.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { f, call, must, buildWorld, makeTenant, makeProperty, clock } = require('./helpers/world');

after(async () => {
  clock(null);
  await f.closeAll();
});

const logs = async (accountId, action) => {
  const [rows] = await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = ? ORDER BY `id`', [accountId, action]);
  return rows;
};
const INR = (rupees) => rupees * 100;

describe('rate card: rent by sharing type', () => {
  let w;
  let other;
  let ob;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Rc');
    other = await f.createAccount({ name: 'Other Rc Co' });
    ob = call(f.tokenFor(other));
  });
  after(f.cleanup);

  it('starts empty and applicable for a PG, and not applicable for an apartment building', async () => {
    const pg = await w.o.get(`/properties/${w.pg.propertyId}/sharing-rents`);
    assert.deepEqual(pg.body, { applicable: true, sharing_rents: [] });
    const apt = await w.o.get(`/properties/${w.apt.propertyId}/sharing-rents`);
    assert.deepEqual(apt.body, { applicable: false, sharing_rents: [] });
  });

  it('PUT replaces the set; GET returns it single to four with the beds of each; staff read, only the owner writes', async () => {
    const put = await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [
      { sharing_type: 'triple', rent_paise: INR(7500) }, { sharing_type: 'single', rent_paise: INR(14000) }, { sharing_type: 'double', rent_paise: INR(9000) },
    ] });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual(put.body.sharing_rents, [
      { sharing_type: 'single', beds: 1, rent_paise: 1400000 }, { sharing_type: 'double', beds: 2, rent_paise: 900000 }, { sharing_type: 'triple', beds: 3, rent_paise: 750000 },
    ]);
    assert.deepEqual((await w.s.get(`/properties/${w.pg.propertyId}/sharing-rents`)).body, put.body, 'staff read the same card');
    assert.equal((await w.s.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [] })).status, 403);
    const dropped = await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: INR(15000) }, { sharing_type: 'double', rent_paise: INR(9000) }] });
    assert.deepEqual(dropped.body.sharing_rents.map((r) => r.sharing_type), ['single', 'double'], 'a type left out loses its rent');
    assert.equal(dropped.body.sharing_rents[0].rent_paise, 1500000);
  });

  it('validates: type, duplicates, amount, unknown fields, body shape, property type', async () => {
    const url = `/properties/${w.pg.propertyId}/sharing-rents`;
    const bad = [
      [{ sharing_rents: [{ sharing_type: 'custom', rent_paise: 100 }] }, /sharing_type must be one of/],
      [{ sharing_rents: [{ sharing_type: 'single', rent_paise: 100 }, { sharing_type: 'single', rent_paise: 200 }] }, /listed twice/],
      [{ sharing_rents: [{ sharing_type: 'single', rent_paise: 0 }] }, /rent_paise must be a whole number of paise above 0/],
      [{ sharing_rents: [{ sharing_type: 'single', rent_paise: 12.5 }] }, /rent_paise/],
      [{ sharing_rents: [{ sharing_type: 'single', rent_paise: '100' }] }, /rent_paise/],
      [{ sharing_rents: [{ sharing_type: 'single', rent_paise: 100, property_id: 1 }] }, /field not allowed: property_id/],
      [{ sharing_rents: [{ sharing_type: 'single', rent_paise: 100 }], owner_account_id: 1 }, /field not allowed: owner_account_id/],
      [{ sharing_rents: 'x' }, /must be an array/], [{}, /must be an array/], [[], /JSON object/],
      [{ sharing_rents: Array.from({ length: 5 }, () => ({ sharing_type: 'single', rent_paise: 1 })) }, /at most 4/],
    ];
    for (const [body, pattern] of bad) {
      const res = await w.o.put(url, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    const apt = await w.o.put(`/properties/${w.apt.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: 100 }] });
    assert.equal(apt.status, 400);
    assert.match(apt.body.error, /only for PG and hostel/);
  });

  it('another owner gets 404 on read and write, and nothing changes', async () => {
    const before = (await w.o.get(`/properties/${w.pg.propertyId}/sharing-rents`)).body;
    assert.equal((await ob.get(`/properties/${w.pg.propertyId}/sharing-rents`)).status, 404);
    assert.equal((await ob.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: 1 }] })).status, 404);
    assert.deepEqual((await w.o.get(`/properties/${w.pg.propertyId}/sharing-rents`)).body, before);
  });

  it('writes one audit row per change, in the same transaction, none when nothing changed', async () => {
    const before = (await logs(w.owner.accountId, 'sharing_rent.update')).length;
    await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: INR(16000) }, { sharing_type: 'double', rent_paise: INR(9000) }] });
    const rows = await logs(w.owner.accountId, 'sharing_rent.update');
    assert.equal(rows.length, before + 1);
    const last = rows[rows.length - 1];
    assert.equal(last.entity_type, 'sharing_rent');
    assert.deepEqual(last.changes, { single_rent_paise: { from: 1500000, to: 1600000 } });
    assert.equal(last.actor_role, 'owner');
    await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: INR(16000) }, { sharing_type: 'double', rent_paise: INR(9000) }] });
    assert.equal((await logs(w.owner.accountId, 'sharing_rent.update')).length, before + 1, 'saying the same again writes nothing');
  });
});

describe('rate card: monthly extras', () => {
  let w;
  let ob;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Re');
    ob = call(f.tokenFor(await f.createAccount({ name: 'Other Re Co' })));
  });
  after(f.cleanup);
  const url = () => `/properties/${w.pg.propertyId}/recurring-charges`;

  it('starts empty; the owner adds, changes and removes an extra; staff can only read', async () => {
    assert.deepEqual((await w.o.get(url())).body, { recurring_charges: [] });
    const made = await w.o.post(url(), { name: '  Food  ', amount_paise: INR(2500), basis: 'per_bed' });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const c = made.body.recurring_charge;
    assert.deepEqual({ name: c.name, amount_paise: c.amount_paise, basis: c.basis, prorate: c.prorate, active: c.active }, { name: 'Food', amount_paise: 250000, basis: 'per_bed', prorate: true, active: true });
    assert.deepEqual((await w.s.get(url())).body.recurring_charges.map((x) => x.name), ['Food']);
    for (const res of [await w.s.post(url(), { name: 'X', amount_paise: 1, basis: 'per_bed' }), await w.s.patch(`${url()}/${c.public_id}`, { name: 'Y' }), await w.s.del(`${url()}/${c.public_id}`)]) assert.equal(res.status, 403);
    const patched = await w.o.patch(`${url()}/${c.public_id}`, { amount_paise: INR(2600), prorate: false, basis: 'per_unit' });
    assert.deepEqual({ a: patched.body.recurring_charge.amount_paise, p: patched.body.recurring_charge.prorate, b: patched.body.recurring_charge.basis }, { a: 260000, p: false, b: 'per_unit' });
    const gone = await w.o.del(`${url()}/${c.public_id}`);
    assert.deepEqual(gone.body, { deleted: true, deactivated: false });
    assert.deepEqual((await w.o.get(url())).body.recurring_charges, []);
    assert.equal((await w.o.patch(`${url()}/${c.public_id}`, { name: 'Late' })).status, 404);
  });

  it('validates the body and refuses unknown fields', async () => {
    const bad = [
      [{ amount_paise: 1, basis: 'per_bed' }, /name is required/], [{ name: '', amount_paise: 1, basis: 'per_bed' }, /name/], [{ name: 'x'.repeat(61), amount_paise: 1, basis: 'per_bed' }, /at most 60/],
      [{ name: 'A<b>', amount_paise: 1, basis: 'per_bed' }, /angle brackets/],
      [{ name: 'A', amount_paise: 0, basis: 'per_bed' }, /above 0/], [{ name: 'A', amount_paise: 1.5, basis: 'per_bed' }, /amount_paise/], [{ name: 'A', basis: 'per_bed' }, /amount_paise/],
      [{ name: 'A', amount_paise: 1, basis: 'monthly' }, /basis must be one of/], [{ name: 'A', amount_paise: 1 }, /basis must be one of/],
      [{ name: 'A', amount_paise: 1, basis: 'per_bed', prorate: 'yes' }, /prorate must be true or false/],
      [{ name: 'A', amount_paise: 1, basis: 'per_bed', active: false }, /field not allowed: active/], [{ name: 'A', amount_paise: 1, basis: 'per_bed', property_id: 1 }, /field not allowed: property_id/],
    ];
    for (const [body, pattern] of bad) {
      const res = await w.o.post(url(), body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    const c = (await w.o.post(url(), { name: 'Keep', amount_paise: 100, basis: 'per_bed' })).body.recurring_charge.public_id;
    assert.match((await w.o.patch(`${url()}/${c}`, {})).body.error, /nothing to change/);
    assert.match((await w.o.patch(`${url()}/${c}`, { active: false })).body.error, /field not allowed: active/);
  });

  it('is capped at 20 and isolated: another owner gets 404 for the property and for a charge id', async () => {
    const c = (await w.o.get(url())).body.recurring_charges[0];
    assert.equal((await ob.get(url())).status, 404);
    assert.equal((await ob.post(url(), { name: 'Z', amount_paise: 1, basis: 'per_bed' })).status, 404);
    assert.equal((await ob.patch(`${url()}/${c.public_id}`, { name: 'Z' })).status, 404);
    assert.equal((await ob.del(`${url()}/${c.public_id}`)).status, 404);
    // a charge id of the same owner under another property is a 404 too
    assert.equal((await w.o.patch(`/properties/${w.apt.propertyId}/recurring-charges/${c.public_id}`, { name: 'Z' })).status, 404);
    for (let i = (await w.o.get(url())).body.recurring_charges.length; i < 20; i += 1) must(await w.o.post(url(), { name: `Extra ${i}`, amount_paise: 100, basis: 'per_unit' }));
    const over = await w.o.post(url(), { name: 'One too many', amount_paise: 100, basis: 'per_unit' });
    assert.equal(over.status, 409);
    assert.match(over.body.error, /at most 20/);
  });

  it('audits every change with the name, and removing an extra a tenancy copied only switches it off', async () => {
    const w2 = await buildWorld('Rd');
    const u = `/properties/${w2.pg.propertyId}/recurring-charges`;
    const c = (await w2.o.post(u, { name: 'Maintenance', amount_paise: 50000, basis: 'per_bed' })).body.recurring_charge;
    await w2.o.patch(`${u}/${c.public_id}`, { amount_paise: 60000 });
    const rows = await logs(w2.owner.accountId, 'recurring_charge.update');
    assert.equal(rows.length, 2);
    assert.match(rows[0].summary, /Added monthly extra "Maintenance"/);
    assert.deepEqual(rows[1].changes, { amount_paise: { from: 50000, to: 60000 } });
    const t = await makeTenant(w2.o);
    must(await w2.o.post('/tenancies', { tenant_id: t.public_id, bed_id: w2.pg.bedA, start_date: '2026-03-01', due_day: 5 }));
    const off = await w2.o.del(`${u}/${c.public_id}`);
    assert.deepEqual(off.body, { deleted: true, deactivated: true });
    assert.deepEqual((await w2.o.get(u)).body.recurring_charges, []);
    const [[row]] = await f.fx.query('SELECT `active` FROM `recurring_charge_default` WHERE `public_id` = ?', [c.public_id]);
    assert.equal(row.active, 0, 'kept, switched off');
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy_extra` WHERE `owner_account_id` = ?', [w2.owner.accountId]), 1, 'the tenant keeps the extra');
    assert.equal((await logs(w2.owner.accountId, 'recurring_charge.update')).length, 3);
  });
});

describe('rate card: deposit, due day and late fee in the config', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Rf');
  });
  after(f.cleanup);
  const url = () => `/properties/${w.pg.propertyId}/config`;

  it('ships with nothing set', async () => {
    const c = (await w.o.get(url())).body.config;
    assert.deepEqual({ ...c, updated_at: undefined }, { ...c, updated_at: undefined, deposit_mode: null, deposit_months: null, deposit_fixed_paise: null, due_day_default: null, late_fee_enabled: false, late_fee_paise_per_day: 0, late_fee_grace_days: 0 });
    assert.equal(c.deposit_mode, null);
    assert.equal(c.due_day_default, null);
    assert.equal(c.late_fee_enabled, false);
  });

  it('sets and clears each value; every combination is checked with a clear 400; staff can not change it', async () => {
    const ok = await w.o.patch(url(), { deposit_mode: 'months', deposit_months: 2, due_day_default: 5, late_fee_enabled: true, late_fee_paise_per_day: 5000, late_fee_grace_days: 5 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual({ m: ok.body.config.deposit_mode, n: ok.body.config.deposit_months, d: ok.body.config.due_day_default, l: ok.body.config.late_fee_enabled, p: ok.body.config.late_fee_paise_per_day, g: ok.body.config.late_fee_grace_days }, { m: 'months', n: 2, d: 5, l: true, p: 5000, g: 5 });
    const fixed = await w.o.patch(url(), { deposit_mode: 'fixed', deposit_fixed_paise: 1500000 });
    assert.equal(fixed.body.config.deposit_fixed_paise, 1500000);
    const cleared = await w.o.patch(url(), { deposit_mode: null, deposit_months: null, deposit_fixed_paise: null, due_day_default: null, late_fee_enabled: false, late_fee_paise_per_day: 0, late_fee_grace_days: 0 });
    assert.deepEqual({ m: cleared.body.config.deposit_mode, d: cleared.body.config.due_day_default, l: cleared.body.config.late_fee_enabled }, { m: null, d: null, l: false });
    const cases = [
      [{ deposit_mode: 'months' }, /deposit_months is required when deposit_mode is months/],
      [{ deposit_mode: 'fixed', deposit_fixed_paise: null }, /deposit_fixed_paise is required when deposit_mode is fixed/],
      [{ deposit_mode: 'weeks', deposit_months: 1 }, /deposit_mode must be one of/],
      [{ deposit_months: 0 }, /deposit_months must be an integer between 1 and 24/], [{ deposit_months: 25 }, /between 1 and 24/],
      [{ deposit_fixed_paise: 0 }, /above 0/],
      [{ due_day_default: 0 }, /between 1 and 28/], [{ due_day_default: 29 }, /between 1 and 28/], [{ due_day_default: '5' }, /due_day_default/],
      [{ late_fee_enabled: true }, /late_fee_paise_per_day must be above 0/],
      [{ late_fee_grace_days: 31 }, /between 0 and 30/], [{ late_fee_paise_per_day: -1 }, /late_fee_paise_per_day/],
    ];
    for (const [body, pattern] of cases) {
      const res = await w.o.patch(url(), body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    assert.equal((await w.s.patch(url(), { due_day_default: 3 })).status, 403);
    assert.equal((await w.s.get(url())).status, 200, 'staff can read the card');
  });

  it('audits the change as property_config.update', async () => {
    await w.o.patch(url(), { due_day_default: 7 });
    const rows = await logs(w.owner.accountId, 'property_config.update');
    assert.deepEqual(rows[rows.length - 1].changes.due_day_default, { from: null, to: 7 });
    await w.o.patch(url(), { due_day_default: null });
  });
});

describe('rate card: a new room', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Rr');
    must(await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: INR(14000) }, { sharing_type: 'double', rent_paise: INR(9000) }, { sharing_type: 'four', rent_paise: INR(6000) }] }), 200);
  });
  after(f.cleanup);
  const room = (api, body) => api.post(`/floors/${w.pg.floorId}/rooms`, body);

  it('a sharing type alone gives its beds and the rent the owner set for it', async () => {
    const res = must(await room(w.s, { name: 'D-201', sharing_type: 'double' }));
    assert.equal(res.body.room.capacity, 2);
    assert.equal(res.body.room.base_rent_paise, 900000);
    assert.deepEqual(res.body.beds.map((b) => b.label), ['A', 'B']);
    assert.deepEqual(res.body.auto_filled, { capacity: true, base_rent_paise: true });
    assert.equal(res.body.beds[0].effective_rent_paise, 900000);
    const four = must(await room(w.o, { name: 'D-202', sharing_type: 'four', bedLabelStyle: 'numeric' }));
    assert.deepEqual(four.body.beds.map((b) => b.label), ['1', '2', '3', '4']);
    assert.equal(four.body.room.base_rent_paise, 600000);
  });

  it('an explicit rent wins, an explicit capacity wins, and a changed card does not touch rooms already made', async () => {
    const mine = must(await room(w.o, { name: 'D-203', sharing_type: 'double', base_rent_paise: 1000000 }));
    assert.equal(mine.body.room.base_rent_paise, 1000000);
    assert.deepEqual(mine.body.auto_filled, { capacity: true, base_rent_paise: false });
    const cap = must(await room(w.o, { name: 'D-204', sharing_type: 'single', capacity: 2 }));
    assert.equal(cap.body.room.capacity, 2);
    assert.deepEqual(cap.body.auto_filled, { capacity: false, base_rent_paise: true });
    const first = must(await room(w.o, { name: 'D-205', sharing_type: 'single' }));
    must(await w.o.put(`/properties/${w.pg.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'single', rent_paise: INR(15000) }] }), 200);
    assert.equal((await w.o.get(`/rooms/${first.body.room.public_id}`)).body.room.base_rent_paise, 1400000, 'an existing room keeps its rent');
    assert.equal(must(await room(w.o, { name: 'D-206', sharing_type: 'single' })).body.room.base_rent_paise, 1500000, 'a new one takes the new rent');
  });

  it('with no rent set for the type the answer names the rate card, and nothing is created', async () => {
    const count = () => f.count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    const before = await count();
    const res = await room(w.o, { name: 'D-207', sharing_type: 'triple' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'no rent is set for triple sharing: set it in Property settings, Rate card, or send base_rent_paise');
    assert.equal(await count(), before);
    assert.equal(must(await room(w.o, { name: 'D-208', sharing_type: 'triple', base_rent_paise: 700000 })).body.room.capacity, 3, 'with a rent of its own it works');
  });

  it('custom sharing and every other kind of unit still need their own rent, and a property with no card is never filled', async () => {
    assert.equal((await room(w.o, { name: 'D-209', sharing_type: 'custom', capacity: 5 })).status, 400);
    const noRent = await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: 'F-1', unit_category: 'flat', rent_basis: 'per_flat', capacity: 2 });
    assert.equal(noRent.status, 400);
    assert.equal(noRent.body.error, 'base_rent_paise must be a non-negative integer (paise)');
    const hostel = await makeProperty(w.o, 'Rr Hostel', 'hostel');
    const res = await w.o.post(`/floors/${hostel.floorId}/rooms`, { name: 'H-1', sharing_type: 'double' });
    assert.equal(res.status, 400, 'a second property has its own, empty, card');
    assert.match(res.body.error, /no rent is set for double sharing/);
    must(await w.o.put(`/properties/${hostel.propertyId}/sharing-rents`, { sharing_rents: [{ sharing_type: 'double', rent_paise: INR(5000) }] }), 200);
    assert.equal(must(await w.o.post(`/floors/${hostel.floorId}/rooms`, { name: 'H-1', sharing_type: 'double' })).body.room.base_rent_paise, 500000, 'a hostel has a card too');
  });
});

describe('rate card: a new tenancy', () => {
  let w;
  let n = 0;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Rt');
  });
  after(f.cleanup);
  const lease = async (api, unit, body = {}) => {
    n += 1;
    const t = await makeTenant(api);
    return api.post('/tenancies', { tenant_id: t.public_id, start_date: '2026-03-01', ...unit, ...body });
  };
  const extrasOf = (res) => res.body.tenancy.extras.map((x) => `${x.name}:${x.amount_paise}`).sort();

  it('with nothing set on the card nothing is filled: a due day is required, the deposit is 0 and there are no extras', async () => {
    const none = await lease(w.o, { bed_id: w.pg.bedA });
    assert.equal(none.status, 400);
    assert.equal(none.body.error, 'due_day is required: send it, or set a suggested due day in Property settings, Rate card');
    const ok = await lease(w.o, { bed_id: w.pg.bedA }, { due_day: 12 });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.tenancy.due_day, 12);
    assert.equal(ok.body.tenancy.deposit_expected_paise, 0);
    assert.deepEqual(ok.body.tenancy.extras, []);
    assert.deepEqual(ok.body.applied_defaults, { due_day: false, deposit: false, extras: false });
    const [[row]] = await f.fx.query('SELECT `late_fee_enabled`, `late_fee_paise_per_day`, `late_fee_grace_days` FROM `tenancy` WHERE `public_id` = ?', [ok.body.tenancy.public_id]);
    assert.deepEqual({ ...row }, { late_fee_enabled: 0, late_fee_paise_per_day: 0, late_fee_grace_days: 0 });
    must(await w.o.post(`/tenancies/${ok.body.tenancy.public_id}/end`, { end_date: '2026-03-05' }), 200);
  });

  it('GET /tenancy-defaults says what a tenancy would start with: nulls while the card is empty', async () => {
    const d = await w.s.get(`/tenancy-defaults?bed_id=${w.pg.bedB}`);
    assert.equal(d.status, 200);
    assert.deepEqual(d.body, { rent_paise: 900000, deposit_expected_paise: null, due_day: null, extras: [], late_fee: { enabled: false, paise_per_day: 0, grace_days: 0 } });
  });

  describe('once the owner has set the card', () => {
    before(async () => {
      must(await w.o.patch(`/properties/${w.pg.propertyId}/config`, { deposit_mode: 'months', deposit_months: 2, due_day_default: 5, late_fee_enabled: true, late_fee_paise_per_day: 5000, late_fee_grace_days: 5 }), 200);
      for (const c of [{ name: 'Food', amount_paise: 250000, basis: 'per_bed' }, { name: 'Maintenance', amount_paise: 50000, basis: 'per_bed', prorate: false }, { name: 'Parking', amount_paise: 100000, basis: 'per_unit' }]) {
        must(await w.o.post(`/properties/${w.pg.propertyId}/recurring-charges`, c));
      }
    });

    it('the deposit, due day and per bed extras come from the card, and the late fee settings are kept on the tenancy', async () => {
      const res = await lease(w.s, { bed_id: w.pg.bedB });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const t = res.body.tenancy;
      assert.equal(t.rent_paise, 900000);
      assert.equal(t.deposit_expected_paise, 1800000, 'two months of 9,000');
      assert.equal(t.due_day, 5);
      assert.deepEqual(extrasOf(res), ['Food:250000', 'Maintenance:50000']);
      assert.deepEqual(t.extras.map((x) => [x.name, x.prorate]).sort(), [['Food', true], ['Maintenance', false]]);
      assert.deepEqual(res.body.applied_defaults, { due_day: true, deposit: true, extras: true });
      const [[row]] = await f.fx.query('SELECT `late_fee_enabled`, `late_fee_paise_per_day`, `late_fee_grace_days` FROM `tenancy` WHERE `public_id` = ?', [t.public_id]);
      assert.deepEqual({ ...row }, { late_fee_enabled: 1, late_fee_paise_per_day: 5000, late_fee_grace_days: 5 });
      const [[src]] = await f.fx.query('SELECT COUNT(*) AS n FROM `tenancy_extra` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?) AND `recurring_default_id` IS NOT NULL', [t.public_id]);
      assert.equal(src.n, 2, 'each extra remembers the default it came from');
      // the bill really includes them: March 1 start, a whole month
      const charges = (await w.o.get(`/tenancies/${t.public_id}/charges`)).body.charges;
      assert.ok(charges.some((c) => c.kind === 'extra' || /Food/.test(JSON.stringify(c))), 'the extras are billed');
    });

    it('GET /tenancy-defaults shows the same values, per bed or per whole unit, and a whole unit gets the per unit extras only', async () => {
      const bed = await w.o.get(`/tenancy-defaults?bed_id=${w.pg.bedC}`);
      assert.equal(bed.body.rent_paise, 700000);
      assert.equal(bed.body.deposit_expected_paise, 1400000);
      assert.equal(bed.body.due_day, 5);
      assert.deepEqual(bed.body.extras.map((x) => x.name).sort(), ['Food', 'Maintenance']);
      assert.deepEqual(bed.body.late_fee, { enabled: true, paise_per_day: 5000, grace_days: 5 });
      must(await w.o.patch(`/properties/${w.apt.propertyId}/config`, { deposit_mode: 'fixed', deposit_fixed_paise: 3000000 }), 200);
      const flat = await w.o.get(`/tenancy-defaults?room_id=${w.apt.flatId}`);
      assert.equal(flat.body.deposit_expected_paise, 3000000, 'a fixed deposit');
      assert.equal(flat.body.due_day, null, 'this property has no suggestion');
      assert.deepEqual(flat.body.extras, [], 'the card of another property is not used');
    });

    it('everything can be overridden in the request: due day, deposit (even 0), and the extras (even none)', async () => {
      const own = await lease(w.o, { bed_id: w.pg.bedA }, { due_day: 20, deposit_expected_paise: 0, extras: [{ name: 'Locker', amount_paise: 30000 }] });
      assert.equal(own.status, 201, JSON.stringify(own.body));
      assert.equal(own.body.tenancy.due_day, 20);
      assert.equal(own.body.tenancy.deposit_expected_paise, 0);
      assert.deepEqual(extrasOf(own), ['Locker:30000']);
      assert.deepEqual(own.body.applied_defaults, { due_day: false, deposit: false, extras: false });
      const [[src]] = await f.fx.query('SELECT COUNT(*) AS n FROM `tenancy_extra` WHERE `tenancy_id` = (SELECT `id` FROM `tenancy` WHERE `public_id` = ?) AND `recurring_default_id` IS NOT NULL', [own.body.tenancy.public_id]);
      assert.equal(src.n, 0);
      must(await w.o.post(`/tenancies/${own.body.tenancy.public_id}/end`, { end_date: '2026-03-10' }), 200);
      const none = await lease(w.o, { bed_id: w.pg.bedA }, { extras: [], deposit_expected_paise: 123456 });
      assert.deepEqual(none.body.tenancy.extras, []);
      assert.equal(none.body.tenancy.deposit_expected_paise, 123456);
      assert.equal(none.body.tenancy.due_day, 5, 'the suggestion still fills what was left out');
    });

    it('the due day belongs to the tenancy: changing the suggestion later changes no tenancy, and tenancies differ', async () => {
      const a = await lease(w.o, { bed_id: w.pg.bed2 || w.pg.bedC });
      assert.equal(a.status, 201, JSON.stringify(a.body));
      assert.equal(a.body.tenancy.due_day, 5);
      must(await w.o.patch(`/properties/${w.pg.propertyId}/config`, { due_day_default: 15 }), 200);
      assert.equal((await w.o.get(`/tenancies/${a.body.tenancy.public_id}`)).body.tenancy.due_day, 5, 'an existing tenancy keeps its day');
      const room2 = must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: 'T-9', sharing_type: 'single', base_rent_paise: 800000 }));
      const b = await lease(w.o, { bed_id: room2.body.beds[0].public_id });
      assert.equal(b.body.tenancy.due_day, 15, 'a new tenancy takes the new suggestion');
      const room4 = must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: 'T-11', sharing_type: 'single', base_rent_paise: 800000 }));
      const c = await lease(w.o, { bed_id: room4.body.beds[0].public_id }, { due_day: 9 });
      assert.equal(c.status, 201, JSON.stringify(c.body));
      assert.equal(c.body.tenancy.due_day, 9);
      assert.equal((await w.o.patch(`/tenancies/${c.body.tenancy.public_id}`, { due_day: 11 })).body.tenancy.due_day, 11, 'and it can still be edited per tenant');
      assert.equal((await w.o.get(`/tenancies/${b.body.tenancy.public_id}`)).body.tenancy.due_day, 15);
    });

    it('a deposit counted in months follows the rent the tenancy really has, not the room rent', async () => {
      must(await w.o.patch(`/properties/${w.pg.propertyId}/config`, { deposit_mode: 'months', deposit_months: 3 }), 200);
      const room3 = must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: 'T-10', sharing_type: 'single', base_rent_paise: 800000 }));
      const res = await lease(w.o, { bed_id: room3.body.beds[0].public_id }, { rent_paise: 1000000 });
      assert.equal(res.body.tenancy.deposit_expected_paise, 3000000);
    });

    it('the defaults route checks ids and isolation: 400 for no id, a bad id or both pointing apart; 404 for another owner', async () => {
      assert.equal((await w.o.get('/tenancy-defaults')).status, 400);
      assert.equal((await w.o.get('/tenancy-defaults?room_id=nope')).status, 400);
      assert.equal((await w.o.get(`/tenancy-defaults?room_id=${w.pg.roomId}`)).status, 400, 'a bed room needs a bed');
      assert.equal((await w.o.get(`/tenancy-defaults?room_id=${w.apt.flatId}&bed_id=${w.pg.bedA}`)).status, 400, 'the bed is not in that room');
      const ob = call(f.tokenFor(await f.createAccount({ name: 'Other Rt Co' })));
      assert.equal((await ob.get(`/tenancy-defaults?bed_id=${w.pg.bedA}`)).status, 404);
      assert.equal((await ob.get(`/tenancy-defaults?room_id=${w.apt.flatId}`)).status, 404);
    });
  });
});

describe('migration 0012', () => {
  it('can be applied again and again without an error or a change', async () => {
    const mysql = require('mysql2/promise');
    const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'database', 'migrations', '0012_rate_card.sql'), 'utf8');
    const conn = await mysql.createConnection({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER, password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, multipleStatements: true });
    try {
      const shape = async () => {
        const [cols] = await conn.query("SELECT table_name AS t, COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name IN ('property_config','tenancy','tenancy_extra','sharing_rent','recurring_charge_default') GROUP BY table_name ORDER BY table_name");
        const [checks] = await conn.query("SELECT COUNT(*) AS n FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND constraint_type = 'CHECK'");
        return JSON.stringify([cols, checks]);
      };
      const before = await shape();
      await conn.query(sql);
      await conn.query(sql);
      assert.equal(await shape(), before);
    } finally {
      await conn.end();
    }
  });
});
