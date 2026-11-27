'use strict';

// Brick E1: utilities and bills. How each utility is charged (the owner chooses), readings, bills of the board, fixed bills, and how a
// bill is shared among tenants and taken back.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { f, call, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const bills = require('../src/modules/utilities/bills.service');
const fixedJob = require('../src/jobs/utility_fixed_bills');

after(async () => {
  clock(null);
  await f.closeAll();
});

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.alloc(40)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(40, 0x20)]);
const logs = async (accountId, action) => (await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = ? ORDER BY `id`', [accountId, action]))[0];
const util = (api, propertyId, accounts, extra = {}) => api.patch(`/properties/${propertyId}/utilities`, { accounts, ...extra });
const find = (res, type, roomPublic = null) => res.body.utility_accounts.find((u) => u.utility_type === type && (u.room ? u.room.public_id : null) === roomPublic);
const chargesOf = async (api, tenancyId) => (await api.get(`/tenancies/${tenancyId}/charges`)).body.charges;
const multipart = (token, method, url, fields, files = {}) => {
  const req = f.http()[method](`/api/v1${url}`).set(f.auth(token));
  for (const [k, v] of Object.entries(fields)) req.field(k, String(v));
  for (const [k, [buf, name]] of Object.entries(files)) req.attach(k, buf, name);
  return req;
};

describe('utility settings', () => {
  let w;
  let ob;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Us');
    ob = call(f.tokenFor(await f.createAccount({ name: 'Other Us Co' })));
  });
  after(f.cleanup);
  const p = () => w.pg.propertyId;

  it('starts with nothing set; staff read, only the owner changes', async () => {
    assert.deepEqual((await w.s.get(`/properties/${p()}/utilities`)).body.utility_accounts, []);
    assert.equal((await util(w.s, p(), [{ utility_type: 'water', charge_method: 'off' }])).status, 403);
    const made = await util(w.o, p(), [{ utility_type: 'water', charge_method: 'off' }]);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.equal(find(made, 'water').charge_method, 'off');
    assert.equal(find(made, 'water').arrival_status, null);
  });

  it('each method asks for what it needs, with a clear 400 and no silent default', async () => {
    const bad = [
      [{ utility_type: 'gas' }, /charge_method is required/],
      [{ charge_method: 'off' }, /utility_type is required/],
      [{ utility_type: 'gas', charge_method: 'submeter', meter_scope: 'property', split_rule: 'equal' }, /rate_paise is required for submeter/],
      [{ utility_type: 'gas', charge_method: 'submeter', rate_paise: 900, split_rule: 'equal' }, /meter_scope is required for submeter/],
      [{ utility_type: 'gas', charge_method: 'submeter', rate_paise: 900, meter_scope: 'property' }, /split_rule is required for submeter/],
      [{ utility_type: 'gas', charge_method: 'fixed', fixed_basis: 'per_bed' }, /fixed_paise is required for fixed/],
      [{ utility_type: 'gas', charge_method: 'fixed', fixed_paise: 5000 }, /fixed_basis is required for fixed/],
      [{ utility_type: 'gas', charge_method: 'govt', split_rule: 'equal' }, /arrival is required for govt/],
      [{ utility_type: 'gas', charge_method: 'govt', arrival: 'upload', split_rule: 'equal' }, /consumer_no is required when the bill arrives by upload/],
      [{ utility_type: 'gas', charge_method: 'govt', arrival: 'manual' }, /split_rule is required for govt/],
      [{ utility_type: 'gas', charge_method: 'submeter', rate_paise: 900, meter_scope: 'flat', split_rule: 'equal' }, /whole_unit for a meter of one flat/],
      [{ utility_type: 'gas', charge_method: 'submeter', rate_paise: 900, meter_scope: 'room', split_rule: 'whole_unit' }, /split_rule must be one of: equal, by_head, by_reading/],
      [{ utility_type: 'gas', charge_method: 'bbps' }, /charge_method must be one of/],
      [{ utility_type: 'gas', charge_method: 'fixed', fixed_paise: 0, fixed_basis: 'per_bed' }, /above 0/],
      [{ utility_type: 'gas', charge_method: 'fixed', fixed_paise: 1.5, fixed_basis: 'per_bed' }, /fixed_paise/],
      [{ utility_type: 'gas', charge_method: 'govt', arrival: 'carrier', split_rule: 'equal' }, /arrival must be one of/],
      [{ utility_type: 'gas', charge_method: 'govt', arrival: 'manual', split_rule: 'equal', pay_url: 'http://insecure.example' }, /full https address/],
      [{ utility_type: 'gas', charge_method: 'off', owner_account_id: 1 }, /field not allowed: owner_account_id/],
      [{ utility_type: 'gas', charge_method: 'off', property_id: 'x' }, /field not allowed: property_id/],
      [{ utility_type: 'gas', charge_method: 'off', room_id: 'nope' }, /room_id is invalid/],
    ];
    for (const [account, pattern] of bad) {
      const res = await util(w.o, p(), [account]);
      assert.equal(res.status, 400, JSON.stringify(account));
      assert.match(res.body.error, pattern, JSON.stringify(account));
    }
    assert.equal((await w.o.get(`/properties/${p()}/utilities`)).body.utility_accounts.length, 1, 'a refused change saves nothing');
    assert.equal((await util(w.o, p(), [{ utility_type: 'gas', charge_method: 'off' }], { owner_account_id: 1 })).status, 400);
    assert.equal((await w.o.patch(`/properties/${p()}/utilities`, { accounts: 'x' })).status, 400);
  });

  it('saves each method with only the fields that belong to it, and shows how a govt bill arrives', async () => {
    const res = await util(w.o, p(), [
      { utility_type: 'electricity', charge_method: 'submeter', rate_paise: 1000, meter_scope: 'property', split_rule: 'equal', require_photo: true, fixed_paise: 777 },
      { utility_type: 'gas', charge_method: 'fixed', fixed_paise: 20000, fixed_basis: 'per_bed', rate_paise: 5 },
      { utility_type: 'other', label: 'Board', charge_method: 'govt', arrival: 'email', consumer_no: 'CN 123/4', split_rule: 'by_head', biller_name: 'TGSPDCL' },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const e = find(res, 'electricity');
    assert.deepEqual({ m: e.charge_method, r: e.rate_paise, s: e.meter_scope, fx: e.fixed_paise, ph: e.require_photo }, { m: 'submeter', r: 1000, s: 'property', fx: null, ph: true });
    const g = find(res, 'gas');
    assert.deepEqual({ fx: g.fixed_paise, b: g.fixed_basis, r: g.rate_paise, sr: g.split_rule }, { fx: 20000, b: 'per_bed', r: null, sr: 'equal' });
    const o = find(res, 'other');
    assert.equal(o.arrival_status.state, 'needs_setup');
    assert.match(o.arrival_status.text, /email is not connected yet|Forwarding bills by email/);
    for (const arrival of ['manual', 'upload']) {
      const again = await util(w.o, p(), [{ public_id: o.public_id, arrival, consumer_no: 'CN 123/4' }]);
      assert.equal(find(again, 'other').arrival_status.state, 'ready', arrival);
    }
  });

  it('one entry per utility and place, a room must belong to the property, and an account can not move rooms', async () => {
    const dup = await util(w.o, p(), [{ utility_type: 'electricity', charge_method: 'off' }]);
    assert.equal(dup.status, 409);
    assert.match(dup.body.error, /there is already electricity for this property/);
    const meter = await util(w.o, p(), [{ utility_type: 'electricity', room_id: w.pg.roomId, charge_method: 'submeter', rate_paise: 1100, meter_scope: 'room', split_rule: 'by_head' }]);
    assert.equal(meter.status, 200, JSON.stringify(meter.body));
    const m = find(meter, 'electricity', w.pg.roomId);
    assert.equal(m.room.name, '101');
    assert.equal((await util(w.o, p(), [{ public_id: m.public_id, room_id: w.pg.room2Id }])).status, 400);
    assert.equal((await util(w.o, p(), [{ utility_type: 'water', room_id: w.apt.flatId, charge_method: 'off' }])).status, 404, 'a room of another property');
    assert.equal((await util(w.o, p(), [{ utility_type: 'water', room_id: w.pg.roomId, charge_method: 'submeter', rate_paise: 1, meter_scope: 'property', split_rule: 'equal' }])).status, 400, 'a room meter is not a property meter');
    const flat = await util(w.o, w.apt.propertyId, [{ utility_type: 'electricity', room_id: w.apt.flatId, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'flat', split_rule: 'whole_unit' }]);
    assert.equal(flat.status, 200, JSON.stringify(flat.body));
    const bedFlat = await util(w.o, p(), [{ utility_type: 'water', room_id: w.pg.roomId, charge_method: 'govt', arrival: 'manual', split_rule: 'whole_unit' }]);
    assert.equal(bedFlat.status, 400);
    assert.match(bedFlat.body.error, /whole_unit needs a whole unit|must be one of: equal, by_head, by_reading/);
  });

  it('apply_to_meters copies the property setting to the meters of its rooms', async () => {
    const before = find(await w.o.get(`/properties/${p()}/utilities`), 'electricity', w.pg.roomId);
    assert.equal(before.rate_paise, 1100);
    const root = find(await w.o.get(`/properties/${p()}/utilities`), 'electricity');
    const res = await util(w.o, p(), [{ public_id: root.public_id, charge_method: 'submeter', meter_scope: 'room', rate_paise: 1250, split_rule: 'equal' }], { apply_to_meters: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.updated_meters, 1);
    assert.equal(find(res, 'electricity', w.pg.roomId).rate_paise, 1250);
  });

  it('removing an entry deletes it, or switches it off when it has history', async () => {
    const gas = find(await w.o.get(`/properties/${p()}/utilities`), 'gas');
    const gone = await w.o.patch(`/properties/${p()}/utilities`, { remove: [gas.public_id] });
    assert.deepEqual(gone.body.removed, [gas.public_id]);
    assert.equal(find(gone, 'gas'), undefined);
    assert.equal(await f.count('SELECT COUNT(*) FROM `utility_account` WHERE `public_id` = ?', [gas.public_id]), 0);
    assert.equal((await w.o.patch(`/properties/${p()}/utilities`, { remove: [gas.public_id] })).status, 404);
  });

  it('another owner gets 404 for the property, its accounts and its pay link; audit rows say what changed', async () => {
    assert.equal((await ob.get(`/properties/${p()}/utilities`)).status, 404);
    assert.equal((await ob.patch(`/properties/${p()}/utilities`, { remove: [] })).status, 404);
    const e = find(await w.o.get(`/properties/${p()}/utilities`), 'electricity');
    assert.equal((await ob.get(`/utility-accounts/${e.public_id}/pay-link`)).status, 404);
    assert.equal((await ob.get(`/utility-accounts/${e.public_id}/readings`)).status, 404);
    assert.equal((await util(ob, p(), [{ utility_type: 'water', charge_method: 'off' }])).status, 404);
    const rows = await logs(w.owner.accountId, 'utility_account.update');
    assert.ok(rows.length >= 5);
    assert.ok(rows.every((r) => r.entity_type === 'utility_account' && r.actor_role === 'owner'));
    assert.ok(rows.some((r) => r.changes && r.changes.rate_paise && r.changes.rate_paise.to === 1250));
  });

  it('the pay link is the owner\'s own page, else the board of the state, else BBPS; the app never pays', async () => {
    const accounts = (await w.o.get(`/properties/${w.apt.propertyId}/utilities`)).body.utility_accounts;
    const flat = accounts.find((a) => a.utility_type === 'electricity');
    const bbps = await w.o.get(`/utility-accounts/${flat.public_id}/pay-link`);
    assert.equal(bbps.body.source, 'bbps');
    assert.match(bbps.body.url, /^https:\/\//);
    await w.o.patch(`/properties/${w.apt.propertyId}`, { state: 'Telangana' });
    const board = await w.s.get(`/utility-accounts/${flat.public_id}/pay-link`);
    assert.deepEqual({ source: board.body.source, name: board.body.board_name }, { source: 'board', name: 'TGSPDCL' });
    await util(w.o, w.apt.propertyId, [{ public_id: flat.public_id, biller_name: 'My own board', pay_url: 'https://pay.example.org/electricity' }]);
    const own = await w.o.get(`/utility-accounts/${flat.public_id}/pay-link`);
    assert.deepEqual({ url: own.body.url, source: own.body.source, name: own.body.board_name }, { url: 'https://pay.example.org/electricity', source: 'account', name: 'My own board' });
    assert.ok(!JSON.stringify(own.body).includes('amount'), 'only a link: nothing to pay is built here');
  });
});

describe('meter readings', () => {
  let w;
  let meter;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Mr');
    const res = await util(w.o, w.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 1050, meter_scope: 'property', split_rule: 'equal' }]);
    meter = find(res, 'electricity').public_id;
  });
  after(f.cleanup);
  const url = () => `/utility-accounts/${meter}/readings`;

  it('units are current minus previous and the amount is units times the rate, in whole paise, and the bill waits for review', async () => {
    const first = await w.o.post(url(), { period_ym: '2026-02', prev_reading: 1000, curr_reading: 1124 });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.deepEqual({ units: first.body.reading.units, amount: first.body.reading.amount_paise, prev: first.body.reading.prev_reading }, { units: 124, amount: 130200, prev: 1000 });
    assert.deepEqual({ s: first.body.bill.status, src: first.body.bill.source, amt: first.body.bill.amount_paise, units: first.body.bill.units }, { s: 'to_review', src: 'submeter', amt: 130200, units: 124 });
    const second = await w.s.post(url(), { period_ym: '2026-03', curr_reading: 1200 });
    assert.equal(second.body.reading.prev_reading, 1124, 'the previous reading is the last one entered');
    assert.equal(second.body.reading.amount_paise, 76 * 1050);
    assert.equal(await f.count('SELECT COUNT(*) FROM `rent_charge` WHERE `owner_account_id` = ? AND `kind` = ?', [w.owner.accountId, 'utility']), 0, 'nothing reaches a tenant yet');
    const list = (await w.o.get(url())).body;
    assert.deepEqual(list.readings.map((r) => r.period_ym), ['2026-03', '2026-02']);
    assert.equal(list.utility_account.rate_paise, 1050);
  });

  it('refuses a reading that does not fit: first reading, order, month, below previous, same month, other fields', async () => {
    const cases = [
      [{ period_ym: '2026-04', curr_reading: 1300 }, 400, /has not started/],
      [{ period_ym: '2026-03', curr_reading: 1300 }, 409, /2026-03 or later is already entered/],
      [{ period_ym: '2026-02', curr_reading: 1300 }, 409, /already entered/],
      [{ period_ym: 'March', curr_reading: 1300 }, 400, /period_ym must be a month/],
      [{ period_ym: '2026-03', curr_reading: -5 }, 400, /curr_reading/], [{ period_ym: '2026-03', curr_reading: 1.5 }, 400, /curr_reading/], [{ period_ym: '2026-03' }, 400, /curr_reading/],
      [{ period_ym: '2026-03', curr_reading: 5, prev_reading: 3 }, 400, /prev_reading is only for the first reading/],
      [{ period_ym: '2026-03', curr_reading: 5, owner_account_id: 1 }, 400, /field not allowed/],
    ];
    for (const [body, status, pattern] of cases) {
      const res = await w.o.post(url(), body);
      assert.equal(res.status, status, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    const w2 = await buildWorld('Mr2');
    const m2 = find(await util(w2.o, w2.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 100, meter_scope: 'property', split_rule: 'equal' }]), 'electricity').public_id;
    assert.match((await w2.o.post(`/utility-accounts/${m2}/readings`, { period_ym: '2026-03', curr_reading: 10 })).body.error, /prev_reading is required for the first reading/);
    assert.match((await w2.o.post(`/utility-accounts/${m2}/readings`, { period_ym: '2026-03', prev_reading: 50, curr_reading: 10 })).body.error, /can not be below the previous reading \(50\)/);
  });

  it('the amount uses whole numbers with no floating point, even for a huge reading', async () => {
    const w3 = await buildWorld('Mr3');
    const m3 = find(await util(w3.o, w3.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 3, meter_scope: 'property', split_rule: 'equal' }]), 'electricity').public_id;
    const big = await w3.o.post(`/utility-accounts/${m3}/readings`, { period_ym: '2026-03', prev_reading: 0, curr_reading: 2000000000 });
    assert.equal(big.status, 201);
    assert.equal(big.body.reading.amount_paise, 6000000000);
    const huge = await util(w3.o, w3.pg.propertyId, [{ public_id: m3, rate_paise: 100000000000 }]);
    assert.equal(huge.status, 200);
    const w4 = await buildWorld('Mr4');
    const m4 = find(await util(w4.o, w4.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 100000000000, meter_scope: 'property', split_rule: 'equal' }]), 'electricity').public_id;
    const over = await w4.o.post(`/utility-accounts/${m4}/readings`, { period_ym: '2026-03', prev_reading: 0, curr_reading: 2000000000 });
    assert.equal(over.status, 400);
    assert.match(over.body.error, /too large/);
  });

  it('no units used means a reading and no bill', async () => {
    const w5 = await buildWorld('Mr5');
    const m5 = find(await util(w5.o, w5.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 100, meter_scope: 'property', split_rule: 'equal' }]), 'electricity').public_id;
    const res = await w5.o.post(`/utility-accounts/${m5}/readings`, { period_ym: '2026-03', prev_reading: 40, curr_reading: 40 });
    assert.equal(res.status, 201);
    assert.equal(res.body.bill, null);
    assert.match(res.body.note, /No units were used/);
    assert.equal(await f.count('SELECT COUNT(*) FROM `utility_bill` WHERE `owner_account_id` = ?', [w5.owner.accountId]), 0);
  });

  it('a photo is stored when sent and required when the meter says so; only real pictures are accepted', async () => {
    const w6 = await buildWorld('Mr6');
    const acc = find(await util(w6.o, w6.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 100, meter_scope: 'property', split_rule: 'equal', require_photo: true }]), 'electricity').public_id;
    const u = `/utility-accounts/${acc}/readings`;
    const none = await w6.o.post(u, { period_ym: '2026-02', prev_reading: 0, curr_reading: 10 });
    assert.equal(none.status, 400);
    assert.match(none.body.error, /a photo of the meter is required/);
    const fake = await multipart(w6.ownerToken, 'post', u, { period_ym: '2026-02', prev_reading: 0, curr_reading: 10 }, { photo: [Buffer.from('not a picture at all, just text'), 'm.png'] });
    assert.equal(fake.status, 400);
    assert.match(fake.body.error, /jpeg, png or webp/);
    const pdf = await multipart(w6.ownerToken, 'post', u, { period_ym: '2026-02', prev_reading: 0, curr_reading: 10 }, { photo: [PDF, 'm.pdf'] });
    assert.equal(pdf.status, 400, 'a meter photo is a picture, not a PDF');
    assert.equal(await f.count('SELECT COUNT(*) FROM `meter_reading` WHERE `owner_account_id` = ?', [w6.owner.accountId]), 0, 'nothing was saved');
    const ok = await multipart(w6.staffToken, 'post', u, { period_ym: '2026-02', prev_reading: '0', curr_reading: '25', note: 'Read by Ravi' }, { photo: [PNG, 'meter.png'] });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.reading.has_photo, true);
    assert.equal(ok.body.reading.amount_paise, 2500);
    const file = await w6.o.get(`/utility-bills/${ok.body.bill.public_id}/file`);
    assert.equal(file.status, 200);
    assert.equal(file.headers['content-type'], 'image/png');
    assert.equal(file.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(file.body, PNG);
    const other = call(f.tokenFor(await f.createAccount({ name: 'Other Mr6' })));
    assert.equal((await other.get(`/utility-bills/${ok.body.bill.public_id}/file`)).status, 404);
    const [[row]] = await f.fx.query('SELECT `created_by_user_id`, `note` FROM `meter_reading` WHERE `owner_account_id` = ?', [w6.owner.accountId]);
    assert.equal(row.created_by_user_id, w6.staff.userId);
    assert.equal(row.note, 'Read by Ravi');
  });

  it('a utility that is not charged by submeter takes no readings, and a setting for every room needs a meter first', async () => {
    const w7 = await buildWorld('Mr7');
    const off = find(await util(w7.o, w7.pg.propertyId, [{ utility_type: 'water', charge_method: 'fixed', fixed_paise: 100, fixed_basis: 'per_bed' }]), 'water').public_id;
    assert.equal((await w7.o.post(`/utility-accounts/${off}/readings`, { period_ym: '2026-03', prev_reading: 0, curr_reading: 9 })).status, 409);
    const tmpl = find(await util(w7.o, w7.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'submeter', rate_paise: 100, meter_scope: 'room', split_rule: 'equal' }]), 'electricity').public_id;
    const res = await w7.o.post(`/utility-accounts/${tmpl}/readings`, { period_ym: '2026-03', prev_reading: 0, curr_reading: 9 });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /add the meter of a room first/);
  });
});

describe('sharing a bill among tenants', () => {
  let w;
  let t1;
  let t2;
  let t3;
  let account;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Sh');
    account = find(await util(w.o, w.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'govt', arrival: 'manual', split_rule: 'equal' }]), 'electricity').public_id;
    t1 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    t2 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    t3 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
  });
  after(f.cleanup);
  const bill = async (amount, extra = {}, api = w.o) => {
    const res = await api.post('/utility-bills', { utility_account_id: account, period_ym: '2026-03', amount_paise: amount, ...extra });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.bill;
  };

  it('a bill of the board is typed in, to review, with what the owner entered; a file is optional and a PDF is allowed', async () => {
    const b = await bill(100000, { due_date: '2026-03-25', units: 321, consumer_no: 'TS 99' });
    assert.deepEqual({ s: b.status, src: b.source, due: b.due_date, units: b.units, c: b.consumer_no, f: b.has_file, ty: b.utility_account.utility_type }, { s: 'to_review', src: 'manual', due: '2026-03-25', units: 321, c: 'TS 99', f: false, ty: 'electricity' });
    const withDoc = await multipart(w.staffToken, 'post', '/utility-bills', { utility_account_id: account, period_ym: '2026-03', amount_paise: '55000', due_date: '2026-03-28' }, { doc: [PDF, 'bill.pdf'] });
    assert.equal(withDoc.status, 201, JSON.stringify(withDoc.body));
    assert.equal(withDoc.body.bill.has_file, true);
    const file = await w.o.get(`/utility-bills/${withDoc.body.bill.public_id}/file`);
    assert.equal(file.headers['content-type'], 'application/pdf');
    const exe = await multipart(w.ownerToken, 'post', '/utility-bills', { utility_account_id: account, period_ym: '2026-03', amount_paise: '1000' }, { doc: [Buffer.from('MZ this is not a bill at all.....'), 'bill.pdf'] });
    assert.equal(exe.status, 400);
    for (const [body, pattern] of [
      [{ amount_paise: 0 }, /amount_paise/], [{ amount_paise: 12.5 }, /amount_paise/], [{ amount_paise: 100, due_date: '2026-13-40' }, /due_date/],
      [{ amount_paise: 100, period_ym: '2027-01' }, /has not started/], [{ amount_paise: 100, units: -1 }, /units/], [{ amount_paise: 100, state: 'x' }, /field not allowed: state/],
    ]) {
      const res = await w.o.post('/utility-bills', { utility_account_id: account, period_ym: '2026-03', ...body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    const sub = find(await util(w.o, w.apt.propertyId, [{ utility_type: 'water', charge_method: 'fixed', fixed_paise: 100, fixed_basis: 'per_unit' }]), 'water').public_id;
    assert.equal((await w.o.post('/utility-bills', { utility_account_id: sub, period_ym: '2026-03', amount_paise: 100 })).status, 409, 'bills of the board are typed in for a Govt bill utility');
    assert.equal((await w.o.post('/utility-bills', { utility_account_id: 'nope', period_ym: '2026-03', amount_paise: 100 })).status, 400);
  });

  it('shares an equal bill in whole paise, half up, with the remainder on the first share so the total is exact; nothing is charged until distribute', async () => {
    const b = await bill(100000);
    const preview = (await w.o.get(`/utility-bills/${b.public_id}/shares`)).body;
    assert.deepEqual(preview.shares.map((s) => s.amount_paise), [33334, 33333, 33333]);
    assert.equal(preview.total_paise, 100000);
    assert.equal(preview.shares[0].tenancy_id, t1.public_id);
    assert.equal(await f.count('SELECT COUNT(*) FROM `rent_charge` WHERE `owner_account_id` = ? AND `kind` = ?', [w.owner.accountId, 'utility']), 0);
    const split = await w.o.get(`/utility-accounts/${account}/split-preview?amount_paise=100000&period_ym=2026-03`);
    assert.deepEqual(split.body.shares.map((s) => s.amount_paise), [33334, 33333, 33333]);
    assert.equal((await w.o.get(`/utility-accounts/${account}/split-preview?amount_paise=abc`)).status, 400);
  });

  it('distribute makes one utility charge per tenancy, links them, marks the bill, and the charges show in dues, the dashboard and the tenant ledger', async () => {
    const b = await bill(100000, { due_date: '2026-03-31', units: 250 });
    const dashBefore = (await w.o.get('/dashboard')).body;
    assert.equal(dashBefore.pending_utility_bills >= 1, true);
    const res = await w.s.post(`/utility-bills/${b.public_id}/distribute`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.bill.status, 'distributed');
    assert.deepEqual(res.body.charged.map((c) => c.amount_paise), [33334, 33333, 33333]);
    assert.equal(res.body.total_charged_paise, 100000);
    const links = await f.fx.query('SELECT l.amount_paise, c.kind, c.description, c.due_date, c.amount_paise AS charge, c.base_paise, c.gst_paise FROM utility_charge_link l JOIN rent_charge c ON c.id = l.rent_charge_id WHERE l.owner_account_id = ?', [w.owner.accountId]);
    assert.equal(links[0].length, 3);
    assert.ok(links[0].every((l) => l.kind === 'utility' && l.charge === l.amount_paise && l.gst_paise === 0 && l.due_date === '2026-03-31'));
    assert.match(links[0][0].description, /^Electricity 2026-03, 250 units$/);
    const charges = await chargesOf(w.o, t1.public_id);
    const u = charges.find((c) => c.kind === 'utility');
    assert.deepEqual({ a: u.amount_paise, s: u.status, ut: u.utility.utility_type, p: u.utility.period_ym, units: u.utility.units, file: u.utility.has_file }, { a: 33334, s: 'pending', ut: 'electricity', p: '2026-03', units: 250, file: false });
    const dues = (await w.o.get('/dues')).body;
    const mine = dues.dues.find((d) => d.tenancy.public_id === t1.public_id || (d.tenancy_id === t1.public_id));
    assert.ok(JSON.stringify(dues).includes('utility'), 'the dues list carries the utility charge');
    assert.ok(mine);
    const dashAfter = (await w.o.get('/dashboard')).body;
    assert.equal(dashAfter.pending_utility_bills, dashBefore.pending_utility_bills - 1);
    assert.ok(dashAfter.pending_paise + dashAfter.overdue_paise > dashBefore.pending_paise + dashBefore.overdue_paise, 'the money owed went up by the charges');
    const rows = await logs(w.owner.accountId, 'utility_bill.distributed');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor_role, 'staff');
    assert.deepEqual(rows[0].changes.charged_paise, { from: null, to: 100000 });
    assert.equal((await w.o.post(`/utility-bills/${b.public_id}/distribute`, {})).status, 409, 'a second add is refused');
    assert.equal((await w.o.patch(`/utility-bills/${b.public_id}`, { units: 1 })).status, 409, 'an added bill can not be edited');
  });

  it('an edited share replaces the computed one; a tenancy that is not in the bill, a negative or a repeated share is refused', async () => {
    const b = await bill(90000);
    const bad = [
      [{ shares: [{ tenancy_id: 'nope', amount_paise: 1 }] }, 400, /tenancy_id is invalid/],
      [{ shares: [{ tenancy_id: '00000000-0000-4000-8000-000000000000', amount_paise: 1 }] }, 400, /not one of the tenancies/],
      [{ shares: [{ tenancy_id: t1.public_id, amount_paise: -5 }] }, 400, /amount_paise/],
      [{ shares: [{ tenancy_id: t1.public_id, amount_paise: 5 }, { tenancy_id: t1.public_id, amount_paise: 6 }] }, 400, /listed twice/],
      [{ shares: [{ tenancy_id: t1.public_id, amount_paise: 5, note: 'x' }] }, 400, /field not allowed/],
      [{ shares: 'x' }, 400, /must be a list/],
      [{ shares: [{ tenancy_id: t1.public_id, amount_paise: 0 }, { tenancy_id: t2.public_id, amount_paise: 0 }, { tenancy_id: t3.public_id, amount_paise: 0 }] }, 409, /every share is 0/],
    ];
    for (const [body, status, pattern] of bad) {
      const res = await w.o.post(`/utility-bills/${b.public_id}/distribute`, body);
      assert.equal(res.status, status, JSON.stringify(body));
      assert.match(res.body.error, pattern);
    }
    assert.equal((await w.o.get(`/utility-bills/${b.public_id}`)).body.bill.status, 'to_review', 'a refused add changes nothing');
    const res = await w.o.post(`/utility-bills/${b.public_id}/distribute`, { shares: [{ tenancy_id: t2.public_id, amount_paise: 45000 }, { tenancy_id: t3.public_id, amount_paise: 0 }] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.charged.map((c) => [c.tenancy_id, c.amount_paise]).sort(), [[t1.public_id, 30000], [t2.public_id, 45000]].sort());
    assert.equal(res.body.total_charged_paise, 75000, 'the owner may charge less than the bill');
    assert.equal((await chargesOf(w.o, t3.public_id)).filter((c) => c.kind === 'utility').length, 1, 'a 0 share makes no charge (only the earlier bill)');
  });

  it('a vacant bed carries no share: an ended tenancy is left out and the others pay the whole bill', async () => {
    const kept = (await chargesOf(w.o, t3.public_id)).filter((c) => c.kind === 'utility').map((c) => c.amount_paise);
    must(await w.o.post(`/tenancies/${t3.public_id}/end`, { end_date: '2026-03-10' }), 200);
    assert.deepEqual((await chargesOf(w.o, t3.public_id)).filter((c) => c.kind === 'utility').map((c) => c.amount_paise), kept, 'moving out does not cut a utility charge to the days lived');
    assert.ok(kept.length > 0);
    const b = await bill(100001);
    const res = await w.o.post(`/utility-bills/${b.public_id}/distribute`, {});
    // each share rounds half up (50001 and 50001), the 1 paise too many comes off the first share
    assert.deepEqual(res.body.charged.map((c) => c.amount_paise), [50000, 50001]);
    assert.equal(res.body.total_charged_paise, 100001);
  });

  it('by_head shares by people, whole_unit charges the one tenancy, by_reading falls back to equal with a note, an empty place is a 409', async () => {
    const wa = await buildWorld('Sh2');
    const a1 = await makeTenancy(wa.o, (await makeTenant(wa.o)).public_id, { room_id: wa.apt.flatId, start_date: '2026-03-01' });
    const a2 = await makeTenancy(wa.o, (await makeTenant(wa.o)).public_id, { room_id: wa.apt.flat2Id, start_date: '2026-03-01' });
    must(await wa.o.post(`/tenancies/${a1.public_id}/occupants`, { name: 'Spouse' }));
    must(await wa.o.post(`/tenancies/${a1.public_id}/occupants`, { name: 'Child' }));
    const shared = find(await util(wa.o, wa.apt.propertyId, [{ utility_type: 'water', charge_method: 'govt', arrival: 'manual', split_rule: 'by_head' }]), 'water').public_id;
    const mk = (acc, amount) => wa.o.post('/utility-bills', { utility_account_id: acc, period_ym: '2026-03', amount_paise: amount }).then((r) => r.body.bill);
    const byHead = await mk(shared, 40000);
    const sh = (await wa.o.get(`/utility-bills/${byHead.public_id}/shares`)).body;
    assert.deepEqual(sh.shares.map((s) => [s.heads, s.amount_paise]), [[3, 30000], [1, 10000]]);
    await util(wa.o, wa.apt.propertyId, [{ public_id: shared, charge_method: 'govt', arrival: 'manual', split_rule: 'by_reading' }]);
    const rd = await mk(shared, 10000);
    const sr = (await wa.o.get(`/utility-bills/${rd.public_id}/shares`)).body;
    assert.deepEqual(sr.shares.map((s) => s.amount_paise), [5000, 5000]);
    assert.match(sr.note, /shared equally/);
    const meter = find(await util(wa.o, wa.apt.propertyId, [{ utility_type: 'electricity', room_id: wa.apt.flatId, charge_method: 'govt', arrival: 'manual', consumer_no: 'X', split_rule: 'whole_unit' }]), 'electricity', wa.apt.flatId).public_id;
    const whole = await mk(meter, 77777);
    const wr = await wa.o.post(`/utility-bills/${whole.public_id}/distribute`, {});
    assert.deepEqual(wr.body.charged.map((c) => [c.tenancy_id, c.amount_paise]), [[a1.public_id, 77777]]);
    must(await wa.o.post(`/tenancies/${a2.public_id}/end`, { end_date: '2026-03-05' }), 200);
    must(await wa.o.post(`/tenancies/${a1.public_id}/end`, { end_date: '2026-03-06' }), 200);
    const empty = await mk(shared, 500);
    const none = await wa.o.post(`/utility-bills/${empty.public_id}/distribute`, {});
    assert.equal(none.status, 409);
    assert.match(none.body.error, /nobody is living there to charge/);
  });

  it('a share goes against the advance credit at once, like rent', async () => {
    const wc = await buildWorld('Sh3');
    const acc = find(await util(wc.o, wc.pg.propertyId, [{ utility_type: 'water', charge_method: 'govt', arrival: 'manual', split_rule: 'equal' }]), 'water').public_id;
    const t = await makeTenancy(wc.o, (await makeTenant(wc.o)).public_id, { bed_id: wc.pg.bedA, start_date: '2026-03-01' });
    must(await pay(wc.o, t.public_id, { amount_paise: 1000000 }));
    const b = (await wc.o.post('/utility-bills', { utility_account_id: acc, period_ym: '2026-03', amount_paise: 30000 })).body.bill;
    must(await wc.o.post(`/utility-bills/${b.public_id}/distribute`, {}), 200);
    const u = (await chargesOf(wc.o, t.public_id)).find((c) => c.kind === 'utility');
    assert.equal(u.status, 'paid');
    assert.equal(u.paid_paise, 30000);
  });
});

describe('undoing a bill', () => {
  let w;
  let t1;
  let t2;
  let account;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Ud');
    account = find(await util(w.o, w.pg.propertyId, [{ utility_type: 'water', charge_method: 'govt', arrival: 'manual', split_rule: 'equal' }]), 'water').public_id;
    t1 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    t2 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
  });
  after(f.cleanup);
  const added = async (amount) => {
    const b = (await w.o.post('/utility-bills', { utility_account_id: account, period_ym: '2026-03', amount_paise: amount })).body.bill;
    must(await w.o.post(`/utility-bills/${b.public_id}/distribute`, {}), 200);
    return b;
  };

  it('owner only; needs a reason; only an added bill can be undone', async () => {
    const b = await added(20000);
    assert.equal((await w.s.post(`/utility-bills/${b.public_id}/reverse`, { reason: 'wrong month' })).status, 403);
    assert.match((await w.o.post(`/utility-bills/${b.public_id}/reverse`, {})).body.error, /reason is required/);
    assert.match((await w.o.post(`/utility-bills/${b.public_id}/reverse`, { reason: 'x' })).body.error, /reason is required/);
    const waiting = (await w.o.post('/utility-bills', { utility_account_id: account, period_ym: '2026-03', amount_paise: 100 })).body.bill;
    assert.equal((await w.o.post(`/utility-bills/${waiting.public_id}/reverse`, { reason: 'not added' })).status, 409);
    await w.o.post(`/utility-bills/${b.public_id}/reverse`, { reason: 'wrong month' });
  });

  it('takes the unpaid charges back, puts the bill back to review, and it can be added again', async () => {
    const b = await added(20000);
    assert.equal((await chargesOf(w.o, t1.public_id)).filter((c) => c.kind === 'utility').length, 1);
    const res = await w.o.post(`/utility-bills/${b.public_id}/reverse`, { reason: 'wrong consumer number' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual({ s: res.body.bill.status, n: res.body.removed_charges, d: res.body.bill.distributed_at }, { s: 'to_review', n: 2, d: null });
    for (const t of [t1, t2]) assert.equal((await chargesOf(w.o, t.public_id)).filter((c) => c.kind === 'utility').length, 0);
    assert.equal(await f.count('SELECT COUNT(*) FROM `utility_charge_link` WHERE `utility_bill_id` = (SELECT `id` FROM `utility_bill` WHERE `public_id` = ?)', [b.public_id]), 0);
    const again = await w.o.post(`/utility-bills/${b.public_id}/distribute`, {});
    assert.equal(again.status, 200);
    assert.equal(again.body.charged.length, 2);
    const rows = await logs(w.owner.accountId, 'utility_bill.reversed');
    assert.ok(rows.length >= 2);
    assert.match(rows[rows.length - 1].summary, /Reason: wrong consumer number/);
    await w.o.post(`/utility-bills/${b.public_id}/reverse`, { reason: 'cleanup' });
  });

  it('refuses when any charge is already paid, naming the tenant, and changes nothing', async () => {
    const b = await added(40000);
    const before = (await chargesOf(w.o, t1.public_id)).length;
    // t1 pays the whole March rent and its share: the payment goes to the oldest charge first, then to the utility charge
    must(await pay(w.o, t1.public_id, { amount_paise: 900000 + 20000 }));
    const res = await w.o.post(`/utility-bills/${b.public_id}/reverse`, { reason: 'sorry' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /^the charge of Tenant \d+ is already paid \(Rs 200\.00\), so this bill can not be undone$/);
    assert.equal((await w.o.get(`/utility-bills/${b.public_id}`)).body.bill.status, 'distributed');
    assert.equal((await chargesOf(w.o, t1.public_id)).length, before);
    assert.equal((await chargesOf(w.o, t2.public_id)).filter((c) => c.kind === 'utility').length >= 1, true, 'the other tenant keeps theirs too');
  });
});

describe('fixed bills', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Fx');
    await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-03-01' });
    await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
  });
  after(f.cleanup);

  it('makes one bill per fixed account and month from who lives there, and a second run makes nothing', async () => {
    const res = await util(w.o, w.pg.propertyId, [
      { utility_type: 'water', charge_method: 'fixed', fixed_paise: 20000, fixed_basis: 'per_bed' },
      { utility_type: 'gas', charge_method: 'fixed', fixed_paise: 30000, fixed_basis: 'per_unit' },
      { utility_type: 'other', charge_method: 'fixed', fixed_paise: 5000, fixed_basis: 'per_head' },
    ]);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal((await w.s.post(`/properties/${w.pg.propertyId}/utility-bills/generate-fixed`, {})).status, 403);
    const first = await w.o.post(`/properties/${w.pg.propertyId}/utility-bills/generate-fixed`, {});
    assert.deepEqual({ ym: first.body.period_ym, c: first.body.created, s: first.body.skipped }, { ym: '2026-03', c: 3, s: 0 });
    const list = (await w.o.get('/utility-bills')).body.bills;
    const by = (type) => list.find((b) => b.utility_account.utility_type === type);
    assert.deepEqual({ w: by('water').amount_paise, g: by('gas').amount_paise, o: by('other').amount_paise }, { w: 60000, g: 60000, o: 15000 }, 'per bed x3, per unit x2 rooms, per head x3');
    assert.ok(list.every((b) => b.source === 'fixed' && b.status === 'to_review'));
    const second = await w.o.post(`/properties/${w.pg.propertyId}/utility-bills/generate-fixed`, {});
    assert.deepEqual({ c: second.body.created, s: second.body.skipped }, { c: 0, s: 3 });
    assert.equal((await w.o.get('/utility-bills')).body.bills.length, 3);
    assert.match((await w.o.post(`/properties/${w.pg.propertyId}/utility-bills/generate-fixed`, { period_ym: '2027-01' })).body.error, /has not started/);
    const feb = await w.o.post(`/properties/${w.pg.propertyId}/utility-bills/generate-fixed`, { period_ym: '2026-02' });
    assert.equal(feb.body.created, 0, 'nobody had started living there in February');
  });

  it('each person pays the fixed amount of their basis, and the monthly job does the same without a request', async () => {
    const water = (await w.o.get('/utility-bills')).body.bills.find((b) => b.utility_account.utility_type === 'water');
    const shares = (await w.o.get(`/utility-bills/${water.public_id}/shares`)).body;
    assert.deepEqual(shares.shares.map((s) => s.amount_paise), [20000, 20000, 20000]);
    const gas = (await w.o.get('/utility-bills')).body.bills.find((b) => b.utility_account.utility_type === 'gas');
    const gasShares = (await w.o.get(`/utility-bills/${gas.public_id}/shares`)).body.shares.map((s) => s.amount_paise);
    assert.deepEqual(gasShares, [15000, 15000, 30000], 'a room pays once: its two tenants split it, the single room pays it whole');
    const wj = await buildWorld('Fx2');
    await makeTenancy(wj.o, (await makeTenant(wj.o)).public_id, { bed_id: wj.pg.bedA, start_date: '2026-03-01' });
    await util(wj.o, wj.pg.propertyId, [{ utility_type: 'water', charge_method: 'fixed', fixed_paise: 7000, fixed_basis: 'per_bed' }]);
    const ran = await fixedJob.run({ ownerAccountId: wj.owner.accountId });
    assert.equal(ran.rows, 1);
    assert.equal((await fixedJob.run({ ownerAccountId: wj.owner.accountId })).rows, 0, 'a second run makes nothing');
    assert.equal((await wj.o.get('/utility-bills')).body.bills[0].amount_paise, 7000);
  });
});

describe('the bills inbox', () => {
  let w;
  let ob;
  let govt;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Bx');
    ob = call(f.tokenFor(await f.createAccount({ name: 'Other Bx Co' })));
    govt = find(await util(w.o, w.pg.propertyId, [{ utility_type: 'electricity', charge_method: 'govt', arrival: 'upload', consumer_no: 'N1', split_rule: 'equal' }]), 'electricity').public_id;
    await util(w.o, w.apt.propertyId, [{ utility_type: 'water', charge_method: 'govt', arrival: 'manual', split_rule: 'equal' }]);
  });
  after(f.cleanup);

  it('lists by status and property, newest first, with a cursor, and counts what waits', async () => {
    const make = async (amount) => (await w.o.post('/utility-bills', { utility_account_id: govt, period_ym: '2026-03', amount_paise: amount })).body.bill;
    const a = await make(1000);
    const b = await make(2000);
    const c = await make(3000);
    assert.equal(a.source, 'upload', 'the way the owner said the bill arrives');
    const page1 = (await w.o.get('/utility-bills?limit=2')).body;
    assert.deepEqual(page1.bills.map((x) => x.amount_paise), [3000, 2000]);
    const page2 = (await w.o.get(`/utility-bills?limit=2&before=${page1.next_cursor}`)).body;
    assert.deepEqual(page2.bills.map((x) => x.amount_paise), [1000]);
    assert.equal(page2.next_cursor, null);
    assert.equal((await w.o.get('/utility-bills/count')).body.count, 3);
    assert.equal((await w.o.get(`/utility-bills/count?property_id=${w.apt.propertyId}`)).body.count, 0);
    assert.equal((await w.o.get(`/utility-bills?property_id=${w.apt.propertyId}`)).body.bills.length, 0);
    const rej = await w.s.post(`/utility-bills/${c.public_id}/reject`, { reason: 'not our meter' });
    assert.equal(rej.status, 200);
    assert.deepEqual({ s: rej.body.bill.status, r: rej.body.bill.reject_reason }, { s: 'rejected', r: 'not our meter' });
    assert.equal((await w.o.get('/utility-bills?status=rejected')).body.bills.length, 1);
    assert.equal((await w.o.get('/utility-bills/count')).body.count, 2);
    assert.equal((await w.o.post(`/utility-bills/${c.public_id}/reject`, {})).status, 409);
    assert.equal((await w.o.post(`/utility-bills/${c.public_id}/distribute`, {})).status, 409, 'a rejected bill can not be added');
    assert.equal((await w.o.get('/utility-bills?status=bogus')).status, 400);
    assert.equal((await w.o.get('/utility-bills?before=nope')).status, 400);
    assert.equal((await w.o.get(`/utility-bills?before=${b.public_id}x`)).status, 400);
  });

  it('a bill waiting for review can be corrected, with an audit row; another owner sees nothing of it', async () => {
    const [bill] = (await w.o.get('/utility-bills')).body.bills;
    const upd = await w.s.patch(`/utility-bills/${bill.public_id}`, { amount_paise: 2500, due_date: '2026-03-30', units: 90, consumer_no: 'N9' });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.deepEqual({ a: upd.body.bill.amount_paise, d: upd.body.bill.due_date, u: upd.body.bill.units, c: upd.body.bill.consumer_no }, { a: 2500, d: '2026-03-30', u: 90, c: 'N9' });
    assert.equal((await w.o.patch(`/utility-bills/${bill.public_id}`, {})).status, 400);
    assert.equal((await w.o.patch(`/utility-bills/${bill.public_id}`, { status: 'distributed' })).status, 400);
    const rows = await logs(w.owner.accountId, 'utility_bill.update');
    assert.deepEqual(rows[rows.length - 1].changes.amount_paise, { from: bill.amount_paise, to: 2500 });
    assert.equal((await ob.get(`/utility-bills/${bill.public_id}`)).status, 404);
    assert.equal((await ob.get('/utility-bills')).body.bills.length, 0);
    assert.equal((await ob.get('/utility-bills/count')).body.count, 0);
    assert.equal((await ob.post(`/utility-bills/${bill.public_id}/distribute`, {})).status, 404);
  });
});

describe('migration 0013', () => {
  it('can be applied again and again without an error or a change', async () => {
    const mysql = require('mysql2/promise');
    const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'database', 'migrations', '0013_utilities.sql'), 'utf8');
    const conn = await mysql.createConnection({ host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306, user: process.env.DB_USER, password: process.env.DB_PASSWORD || '', database: process.env.DB_NAME, multipleStatements: true });
    try {
      const shape = async () => {
        const [cols] = await conn.query("SELECT table_name AS t, COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name IN ('rent_charge','utility_account','meter_reading','utility_bill','utility_charge_link') GROUP BY table_name ORDER BY table_name");
        const [idx] = await conn.query("SELECT index_name AS i, COUNT(*) AS n FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'rent_charge' GROUP BY index_name ORDER BY index_name");
        return JSON.stringify([cols, idx]);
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
