'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');

after(async () => {
  clock(null);
  await f.closeAll();
});

const ID = '00000000-0000-4000-8000-000000000000';

describe('overdue and pending', () => {
  let w;
  let tn;
  before(async () => {
    clock('2026-04-05');
    w = await buildWorld('Du');
    tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-04-01', due_day: 10 });
  });
  after(f.cleanup);

  const row = async () => {
    const res = await w.o.get(`/dues?property_id=${w.pg.propertyId}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return { body: res.body, item: res.body.dues.find((d) => d.tenancy.public_id === tn.public_id) };
  };

  it('a charge due today is pending, and one day later it is overdue', async () => {
    clock('2026-04-10');
    let { item, body } = await row();
    assert.equal(item.pending_paise, 900000);
    assert.equal(item.overdue_paise, 0);
    assert.equal(item.charges[0].status, 'pending');
    assert.equal(body.today, '2026-04-10');
    clock('2026-04-11');
    ({ item } = await row());
    assert.equal(item.overdue_paise, 900000);
    assert.equal(item.pending_paise, 0);
    assert.equal(item.charges[0].status, 'overdue');
  });

  it('the boundary is IST midnight, not UTC midnight', async () => {
    clock(new Date('2026-04-10T18:29:59Z'));
    let { item } = await row();
    assert.equal(item.pending_paise, 900000, '23:59:59 on the 10th in India');
    clock(new Date('2026-04-10T18:30:00Z'));
    ({ item } = await row());
    assert.equal(item.overdue_paise, 900000, 'midnight in India, the 11th, while UTC still says the 10th');
    const dash = (await w.o.get(`/dashboard?property_id=${w.pg.propertyId}`)).body;
    assert.equal(dash.overdue_paise, 900000);
    assert.equal(dash.pending_paise, 0);
  });

  it('shows part paid, paid and zeroed charges with the right status and amounts', async () => {
    clock('2026-04-05');
    let d = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    assert.equal(d.ledger.charges[0].status, 'pending');
    await pay(w.o, tn.public_id, { amount_paise: 300000 });
    d = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    assert.equal(d.ledger.charges[0].status, 'partial', 'part paid and not yet due');
    assert.equal(d.ledger.charges[0].outstanding_paise, 600000);
    clock('2026-04-12');
    d = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    assert.equal(d.ledger.charges[0].status, 'overdue', 'overdue wins over partial once the date has passed');
    await pay(w.o, tn.public_id, { amount_paise: 600000 });
    d = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    assert.equal(d.ledger.charges[0].status, 'paid');
    assert.equal((await row()).item, undefined, 'a paid tenancy is not in dues');
    assert.equal(d.ledger.next_due, null);
  });

  it('GET /tenancies/:id/charges lists every charge with its derived status', async () => {
    const res = await w.o.get(`/tenancies/${tn.public_id}/charges`);
    assert.equal(res.status, 200);
    assert.equal(res.body.charges.length, 1);
    assert.equal(res.body.charges[0].period_start, '2026-04-01');
    assert.equal(res.body.charges[0].due_date, '2026-04-10');
    assert.equal(res.body.charges[0].kind, 'rent');
    assert.equal(res.body.charges[0].paid_paise + res.body.charges[0].outstanding_paise, res.body.charges[0].amount_paise);
  });
});

describe('the dues list', () => {
  let w;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Dl');
  });
  after(f.cleanup);

  it('lists worst first, filters by property, and scope all adds up the single properties', async () => {
    const late = await makeTenancy(w.o, (await makeTenant(w.o, { name: 'Late' })).public_id, { bed_id: w.pg.bedA, start_date: '2026-02-01' });
    const soon = await makeTenancy(w.o, (await makeTenant(w.o, { name: 'Soon' })).public_id, { bed_id: w.pg.bedB, start_date: '2026-04-01', due_day: 20 });
    const flat = await makeTenancy(w.o, (await makeTenant(w.o, { name: 'Flat' })).public_id, { room_id: w.apt.flatId, start_date: '2026-04-01' });
    const settled = await makeTenancy(w.o, (await makeTenant(w.o, { name: 'Settled' })).public_id, { bed_id: w.pg.bedC, start_date: '2026-04-01' });
    await pay(w.o, settled.public_id, { amount_paise: 700000 });

    const all = (await w.o.get('/dues')).body;
    assert.equal(all.property_id, 'all');
    const names = all.dues.map((d) => d.tenancy.tenant.name);
    assert.deepEqual(names.slice(0, 2).sort(), ['Flat', 'Late'].sort(), 'overdue tenancies come first');
    assert.equal(names[2], 'Soon', 'then the ones only pending');
    assert.ok(!names.includes('Settled'));
    assert.equal(all.dues[0].tenancy.tenant.name, 'Late', 'the oldest due date first');
    const lateItem = all.dues.find((d) => d.tenancy.tenant.name === 'Late');
    assert.equal(lateItem.overdue_paise, 3 * 900000);
    assert.equal(lateItem.pending_paise, 0);
    assert.equal(lateItem.total_due_paise, 2700000);
    assert.equal(lateItem.oldest_due_date, '2026-02-01');
    assert.equal(lateItem.charges.length, 3);
    assert.equal(all.overdue_tenancies, 2);
    assert.equal(all.pending_tenancies, 1);
    assert.equal(all.overdue_paise, 2700000 + 1800000);
    assert.equal(all.pending_paise, 900000);

    const pg = (await w.o.get(`/dues?property_id=${w.pg.propertyId}`)).body;
    const apt = (await w.o.get(`/dues?property_id=${w.apt.propertyId}`)).body;
    const com = (await w.o.get(`/dues?property_id=${w.com.propertyId}`)).body;
    assert.equal(pg.dues.length + apt.dues.length + com.dues.length, all.dues.length);
    assert.equal(pg.overdue_paise + apt.overdue_paise + com.overdue_paise, all.overdue_paise);
    assert.equal(pg.pending_paise + apt.pending_paise + com.pending_paise, all.pending_paise);
    assert.deepEqual(com.dues, []);
    assert.ok(late.public_id && soon.public_id && flat.public_id);
  });

  it('refuses a bad scope and honours the limit', async () => {
    assert.equal((await w.o.get(`/dues?property_id=${ID}`)).status, 404);
    assert.equal((await w.o.get('/dues?property_id=nope')).status, 400, 'not an id at all');
    assert.deepEqual((await w.o.get('/dues?property_id=nope')).body, { error: 'property_id is invalid' });
    assert.equal((await w.o.get('/dues?property_id=all&property_id=all')).status, 400);
    assert.equal((await w.o.get('/dues?limit=0')).status, 400);
    const limited = (await w.o.get('/dues?limit=1')).body;
    assert.equal(limited.dues.length, 1);
    assert.equal(limited.truncated, true);
    assert.ok(limited.overdue_paise >= 2700000, 'the totals still cover everything');
  });

  it('charges that were cut to nothing at move out are not dues', async () => {
    const tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flat2Id, start_date: '2026-01-01' });
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-01-31' });
    const item = (await w.o.get('/dues')).body.dues.find((d) => d.tenancy.public_id === tn.public_id);
    assert.equal(item.overdue_paise, 1500000, 'only January is owed');
    assert.equal(item.charges.length, 1);
  });
});

describe('dashboard money', () => {
  let w;
  before(async () => {
    clock('2026-03-05');
    w = await buildWorld('Da');
    const a = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01', deposit_expected_paise: 100000 });
    await pay(w.o, a.public_id, { amount_paise: 900000, paid_on: '2026-03-05' });
    clock('2026-04-10');
    await require('../src/jobs/rent_generation').run({ today: '2026-04-10', ownerAccountId: w.owner.accountId });
    await pay(w.o, a.public_id, { amount_paise: 400000, paid_on: '2026-04-08' });
    await w.o.post(`/tenancies/${a.public_id}/payments`, { kind: 'deposit', method: 'bank', amount_paise: 100000 });
    const b = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedB, start_date: '2026-04-01', due_day: 20 });
    await pay(w.o, b.public_id, { amount_paise: 1500000, paid_on: '2026-04-09' });
    const c = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedC, start_date: '2026-04-01', due_day: 25 });
    const reversed = (await pay(w.o, c.public_id, { amount_paise: 50000, paid_on: '2026-04-09' })).body.payment;
    await w.o.post(`/payments/${reversed.public_id}/reverse`, { reason: 'mistake' });
    await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flatId, start_date: '2026-04-01' });
  });
  after(f.cleanup);

  it('reports collected, pending, overdue, rate and credit on a cash basis for one property', async () => {
    const res = await w.o.get(`/dashboard?property_id=${w.pg.propertyId}`);
    assert.equal(res.status, 200);
    const d = res.body;
    assert.equal(d.collected_paise, 400000 + 1500000, 'April payments only: not March, not the deposit, not the reversed one');
    assert.equal(d.overdue_paise, 500000, 'what is left of April for the first tenant');
    assert.equal(d.pending_paise, 700000, 'the third bed, due on the 25th');
    assert.equal(d.collection_rate_percent, 61, '1900000 over 3100000 is 61.29 percent');
    assert.equal(d.advance_credit_paise, 600000, 'the second tenant paid 600000 more than April');
    assert.equal(d.overdue_count, 1);
    assert.equal(d.pending_count, 1);
    assert.ok(d.occupancy.beds, 'occupancy is still there');
    assert.equal(d.property_id, w.pg.propertyId);
    assert.ok(!('by_property' in d));
  });

  it('trend_6m has six IST months, oldest first, with cash collected and what was due', async () => {
    const d = (await w.o.get(`/dashboard?property_id=${w.pg.propertyId}`)).body;
    assert.deepEqual(d.trend_6m.map((m) => m.month), ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04']);
    assert.deepEqual(d.trend_6m.map((m) => m.collected_paise), [0, 0, 0, 0, 900000, 1900000]);
    assert.deepEqual(d.trend_6m.map((m) => m.due_paise), [0, 0, 0, 0, 900000, 900000 + 900000 + 700000]);
  });

  it('scope all equals the sum of the single properties, and by_property lists each with its own figures', async () => {
    const all = (await w.o.get('/dashboard')).body;
    const ids = [w.pg.propertyId, w.apt.propertyId, w.com.propertyId];
    const singles = [];
    for (const id of ids) singles.push((await w.o.get(`/dashboard?property_id=${id}`)).body);
    for (const key of ['collected_paise', 'pending_paise', 'overdue_paise', 'advance_credit_paise', 'overdue_count', 'pending_count']) {
      assert.equal(all[key], singles.reduce((s, x) => s + x[key], 0), key);
    }
    assert.equal(all.overdue_paise, 500000 + 1800000);
    assert.equal(all.collected_paise, 1900000);
    for (let i = 0; i < 6; i += 1) {
      assert.equal(all.trend_6m[i].collected_paise, singles.reduce((s, x) => s + x.trend_6m[i].collected_paise, 0));
      assert.equal(all.trend_6m[i].due_paise, singles.reduce((s, x) => s + x.trend_6m[i].due_paise, 0));
    }
    assert.equal(all.collection_rate_percent, Math.round(100 * 1900000 / (1900000 + all.pending_paise + all.overdue_paise)));
    assert.equal(all.by_property.length, 3);
    for (const row of all.by_property) {
      const single = singles[ids.indexOf(row.property_id)];
      for (const key of ['collected_paise', 'pending_paise', 'overdue_paise', 'collection_rate_percent', 'advance_credit_paise', 'overdue_count', 'pending_count']) {
        assert.equal(row[key], single[key], `${row.name} ${key}`);
      }
      assert.deepEqual(row.trend_6m, single.trend_6m);
      assert.deepEqual(row.occupancy, single.occupancy);
    }
  });

  it('an empty property and a property of nobody else show zeros, and the old occupancy stays', async () => {
    const com = (await w.o.get(`/dashboard?property_id=${w.com.propertyId}`)).body;
    assert.equal(com.collected_paise, 0);
    assert.equal(com.collection_rate_percent, 0);
    assert.deepEqual(com.occupancy.shops_offices, { total: 2, occupied: 0, vacant: 2, percent: 0 });
    const flats = (await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body.occupancy.flats;
    assert.deepEqual(flats, { total: 2, occupied: 1, vacant: 1, percent: 50 });
  });

  it('the current month moves with the IST date: on the 1st of May April stops being this month', async () => {
    clock('2026-05-01');
    const d = (await w.o.get(`/dashboard?property_id=${w.pg.propertyId}`)).body;
    assert.equal(d.collected_paise, 0);
    assert.deepEqual(d.trend_6m.map((m) => m.month), ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05']);
    assert.equal(d.trend_6m[4].collected_paise, 1900000);
    clock(new Date('2026-04-30T18:29:00Z'));
    assert.equal((await w.o.get(`/dashboard?property_id=${w.pg.propertyId}`)).body.collected_paise, 1900000, 'still April in India');
    clock('2026-04-10');
  });

  it('staff can read the dashboard figures too', async () => {
    const res = await w.s.get('/dashboard');
    assert.equal(res.status, 200);
    assert.equal(typeof res.body.collected_paise, 'number');
    assert.ok(must(res, 200));
  });
});
