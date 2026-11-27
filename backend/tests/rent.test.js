'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, must, buildWorld, makeTenant, makeTenancy, internalTenancyId, chargeRows, clock, ist } = require('./helpers/world');
const { prorate, gstOn, increaseBy, allocationSplit, percentHalfUp } = require('../src/utils/rentMath');
const rentGeneration = require('../src/jobs/rent_generation');

after(async () => {
  clock(null);
  await f.closeAll();
});

// The expected values are worked out here with BigInt, separately from the code under test.
const half = (num, den) => Number((2n * BigInt(num) + BigInt(den)) / (2n * BigInt(den)));
const part = (rent, days, dim) => half(BigInt(rent) * BigInt(days), dim);

let unitSeq = 0;
async function newFlat(w, rent = 1000000, capacity = 2) {
  unitSeq += 1;
  const res = must(await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: `U${unitSeq}`, unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: rent, capacity }));
  return res.body.room.public_id;
}

async function lease(w, body, rent = 1000000) {
  const room = await newFlat(w, rent);
  const tenant = await makeTenant(w.o);
  return makeTenancy(w.o, tenant.public_id, { room_id: room }, body);
}

describe('rent maths', () => {
  it('prorate is exact integer maths, half up', () => {
    assert.equal(prorate(900000, 11, 30), 330000);
    assert.equal(prorate(10000, 11, 30), 3667, '3666.67 rounds up');
    assert.equal(prorate(1, 1, 2), 1, '0.5 rounds up');
    assert.equal(prorate(1, 1, 3), 0, '0.33 rounds down');
    assert.equal(prorate(7, 7, 28), 2, '1.75 rounds up');
    assert.equal(prorate(7, 28, 28), 7);
    assert.equal(prorate(6, 7, 28), 2, '1.5 rounds up');
    assert.equal(prorate(5, 7, 28), 1, '1.25 rounds down');
    assert.equal(prorate(123456789012, 28, 28), 123456789012, 'a full month returns the amount');
    assert.equal(prorate(Number.MAX_SAFE_INTEGER, 1, 31), part(Number.MAX_SAFE_INTEGER, 1, 31), 'a huge amount stays exact (BigInt)');
    assert.throws(() => prorate(-1, 1, 30), RangeError);
    assert.throws(() => prorate(1.5, 1, 30), RangeError);
    assert.throws(() => prorate(100, 31, 30), RangeError, 'more days than the month');
    assert.throws(() => prorate(100, 1, 0), RangeError);
  });

  it('GST is computed on the base, half up', () => {
    assert.equal(gstOn(1111, 1800), 200, '199.98 rounds up');
    assert.equal(gstOn(25, 1000), 3, '2.5 rounds up');
    assert.equal(gstOn(24, 1000), 2, '2.4 rounds down');
    assert.equal(gstOn(1000000, 0), 0);
    assert.equal(gstOn(0, 1800), 0);
  });

  it('escalation increase and allocation split are half up with the remainder in the base', () => {
    assert.equal(increaseBy(1000005, 1000), 100001, '100000.5 rounds up');
    assert.deepEqual(allocationSplit(590, 90, 590), { base_paise: 500, gst_paise: 90 });
    assert.deepEqual(allocationSplit(100, 90, 590), { base_paise: 85, gst_paise: 15 }, '15.25 rounds to 15');
    assert.deepEqual(allocationSplit(5, 0, 5), { base_paise: 5, gst_paise: 0 });
    assert.equal(percentHalfUp(1, 8), 13, '12.5 rounds up');
    assert.equal(percentHalfUp(0, 0), 0);
  });

  it('IST dates: today follows IST, months clamp, days count in whole calendar days', () => {
    clock(new Date('2026-03-14T18:29:59Z'));
    assert.equal(ist.todayIST(), '2026-03-14', 'one second before IST midnight');
    clock(new Date('2026-03-14T18:30:00Z'));
    assert.equal(ist.todayIST(), '2026-03-15', 'IST midnight, while UTC is still the 14th');
    clock(null);
    assert.equal(ist.addMonths('2026-01-31', 1), '2026-02-28');
    assert.equal(ist.addMonths('2028-01-31', 1), '2028-02-29');
    assert.equal(ist.addMonths('2026-11-30', 3), '2027-02-28');
    assert.equal(ist.addMonths('2026-03-15', -5), '2025-10-15');
    assert.equal(ist.diffDays('2026-03-01', '2026-03-31'), 30);
    assert.equal(ist.diffDays('2026-12-31', '2027-01-01'), 1);
    assert.equal(ist.daysInMonthOf('2028-02-10'), 29);
    assert.equal(ist.parseDate('2026-02-29'), null);
    assert.deepEqual(ist.listMonthStarts('2025-11-20', '2026-02-02'), ['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01']);
    assert.deepEqual(ist.listMonthStarts('2026-03-01', '2026-02-01'), []);
  });

  it('the test clock can not be set in production', () => {
    const env = require('../src/config/env');
    const real = env.IS_PRODUCTION;
    env.IS_PRODUCTION = true;
    try {
      assert.throws(() => ist.setClockForTests('2026-01-01'), /production/);
    } finally {
      env.IS_PRODUCTION = real;
    }
  });
});

describe('charges at move in and move out', () => {
  let w;
  before(async () => {
    w = await buildWorld('Rc');
  });
  after(f.cleanup);

  for (const [label, today, start, dim] of [
    ['a 30 day month', '2026-11-25', '2026-11-20', 30],
    ['a 31 day month', '2026-03-25', '2026-03-10', 31],
    ['a 28 day month', '2027-02-25', '2027-02-10', 28],
    ['a 29 day month', '2028-02-25', '2028-02-10', 29],
  ]) {
    it(`moving in part way through ${label} charges the days left, half up`, async () => {
      clock(today);
      const rent = 1000007;
      const tn = await lease(w, { start_date: start }, rent);
      const rows = await chargeRows(tn.public_id);
      assert.equal(rows.length, 1);
      const days = dim - Number(start.slice(8)) + 1;
      assert.equal(rows[0].days_charged, days);
      assert.equal(rows[0].days_in_period, dim);
      assert.equal(Number(rows[0].base_paise), part(rent, days, dim));
      assert.equal(Number(rows[0].amount_paise), part(rent, days, dim), 'no GST');
      assert.equal(Number(rows[0].full_paise), rent);
      assert.equal(rows[0].period_start, `${start.slice(0, 7)}-01`);
    });
  }

  it('moving in on the 1st charges the whole month', async () => {
    clock('2026-03-25');
    const tn = await lease(w, { start_date: '2026-03-01' }, 900000);
    const [row] = await chargeRows(tn.public_id);
    assert.equal(row.days_charged, 31);
    assert.equal(Number(row.amount_paise), 900000);
  });

  it('the example from the brief: rent 9000 rupees, move in 20 November, 11 of 30 days is 3300 rupees', async () => {
    clock('2026-11-25');
    const tn = await lease(w, { start_date: '2026-11-20' }, 900000);
    assert.equal(tn.ledger.charges[0].amount_paise, 330000);
    assert.equal(tn.ledger.charges[0].days_charged, 11);
  });

  it('with proration off the first month is charged in full', async () => {
    clock('2026-11-25');
    const tn = await lease(w, { start_date: '2026-11-20', proration_enabled: false }, 900000);
    assert.equal(tn.ledger.charges[0].amount_paise, 900000);
    assert.equal(tn.ledger.charges[0].days_charged, 30);
  });

  it('moving out part way cuts the last month to the days lived; same month in and out is one cut', async () => {
    clock('2026-03-25');
    const tn = await lease(w, { start_date: '2026-01-01' }, 900000);
    assert.equal((await chargeRows(tn.public_id)).length, 3, 'January, February and March');
    const end = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10' });
    assert.equal(end.status, 200, JSON.stringify(end.body));
    const rows = await chargeRows(tn.public_id);
    assert.equal(Number(rows[2].amount_paise), part(900000, 10, 31), 'ten days of March');
    assert.equal(rows[2].days_charged, 10);
    assert.equal(Number(rows[0].amount_paise), 900000, 'earlier months untouched');
    assert.equal(end.body.settlement.charges_restated, 1);

    const same = await lease(w, { start_date: '2026-03-10' }, 900000);
    const first = (await chargeRows(same.public_id))[0];
    assert.equal(first.days_charged, 22);
    assert.equal((await w.o.post(`/tenancies/${same.public_id}/end`, { end_date: '2026-03-20' })).status, 200);
    const cut = (await chargeRows(same.public_id))[0];
    assert.equal(cut.days_charged, 11, 'the 10th to the 20th inclusive');
    assert.equal(Number(cut.amount_paise), part(900000, 11, 31));
  });

  it('moving out with proration off keeps the full month, and a later month is cut to nothing', async () => {
    clock('2026-03-25');
    const tn = await lease(w, { start_date: '2026-01-01', proration_enabled: false }, 900000);
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-02-10' });
    const rows = await chargeRows(tn.public_id);
    assert.equal(Number(rows[1].amount_paise), 900000, 'February stays whole when proration is off');
    assert.equal(Number(rows[2].amount_paise), 0, 'March is after the move out');
    assert.equal(rows[2].days_charged, 0);
    assert.equal(rows.length, 3, 'the row stays, as history');
  });

  it('GST is worked out on the prorated base, half up', async () => {
    clock('2026-03-25');
    const shop = w.com.shopId;
    assert.equal((await w.o.patch(`/rooms/${shop}`, { gst_override: true, gst_rate_bps: 1800, gst_rate_bps_override: 1800 })).status, 400, 'unknown field');
    assert.equal((await w.o.patch(`/rooms/${shop}`, { gst_override: true, gst_rate_bps_override: 1800 })).status, 200);
    const tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: shop, start_date: '2026-03-10', rent_paise: 8500007 });
    const base = part(8500007, 22, 31);
    const gst = half(BigInt(base) * 1800n, 10000);
    const [row] = await chargeRows(tn.public_id);
    assert.equal(Number(row.base_paise), base);
    assert.equal(Number(row.gst_paise), gst);
    assert.equal(Number(row.amount_paise), base + gst);
    assert.equal(tn.ledger.charges[0].amount_paise, base + gst);
  });

  it('extras prorate only when their flag is on, and are charged with the same GST rule', async () => {
    clock('2026-03-25');
    const tn = await lease(w, {
      start_date: '2026-03-10',
      extras: [{ name: 'Maintenance', amount_paise: 100000 }, { name: 'Parking', amount_paise: 50000, prorate: false }],
    }, 900000);
    const rows = await chargeRows(tn.public_id);
    assert.equal(rows.length, 3);
    const byName = Object.fromEntries(rows.map((r) => [r.description, r]));
    assert.equal(Number(byName.Maintenance.amount_paise), part(100000, 22, 31));
    assert.equal(Number(byName.Parking.amount_paise), 50000, 'no proration for this extra');
    assert.equal(byName.Maintenance.kind, 'extra');
    assert.equal(Number(byName.Rent.amount_paise), part(900000, 22, 31));
    // with proration off for the tenancy no extra prorates, whatever its own flag says
    const off = await lease(w, { start_date: '2026-03-10', proration_enabled: false, extras: [{ name: 'Maintenance', amount_paise: 100000 }] }, 900000);
    const offRows = await chargeRows(off.public_id);
    assert.deepEqual(offRows.map((r) => Number(r.amount_paise)).sort(), [100000, 900000]);
  });

  it('an extra added later bills from its start month, stopping it keeps the past charges', async () => {
    clock('2026-03-25');
    const tn = await lease(w, { start_date: '2026-01-01' }, 900000);
    const added = await w.o.post(`/tenancies/${tn.public_id}/extras`, { name: 'WiFi', amount_paise: 30000, start_date: '2026-03-01' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    let wifi = (await chargeRows(tn.public_id, "AND `kind` = 'extra'"));
    assert.equal(wifi.length, 1, 'only March, not January or February');
    assert.equal(wifi[0].period_start, '2026-03-01');
    const extraId = added.body.tenancy.extras[0].public_id;
    const changed = await w.o.patch(`/tenancies/${tn.public_id}/extras/${extraId}`, { amount_paise: 40000 });
    assert.equal(changed.status, 200);
    assert.equal(Number((await chargeRows(tn.public_id, "AND `kind` = 'extra'"))[0].amount_paise), 30000, 'the charge already made is not rewritten');
    const stopped = await w.o.del(`/tenancies/${tn.public_id}/extras/${extraId}`);
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.tenancy.extras[0].active, false);
    assert.equal(stopped.body.tenancy.extras[0].end_date, '2026-03-25');
    clock('2026-05-05');
    await rentGeneration.run({ today: '2026-05-05', ownerAccountId: w.owner.accountId });
    wifi = await chargeRows(tn.public_id, "AND `kind` = 'extra'");
    assert.equal(wifi.length, 1, 'no WiFi charge after it was stopped');
    assert.equal((await chargeRows(tn.public_id, "AND `kind` = 'rent'")).length, 5, 'rent goes on: January to May');
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/extras`, { name: 'Early', amount_paise: 100, start_date: '2025-12-01' })).status, 400, 'not before the tenancy');
    assert.equal((await w.o.patch(`/tenancies/${tn.public_id}/extras/${extraId}`, { active: true })).status, 400, 'an extra can not be switched on again');
  });
});

describe('catch up, the job and idempotence', () => {
  let w;
  before(async () => {
    w = await buildWorld('Rj');
  });
  after(f.cleanup);

  it('a back dated tenancy gets every month up to now, and creating it twice in effect makes nothing twice', async () => {
    clock('2026-03-15');
    const tn = await lease(w, { start_date: '2026-01-15' }, 900000);
    const rows = await chargeRows(tn.public_id);
    assert.deepEqual(rows.map((r) => r.period_start), ['2026-01-01', '2026-02-01', '2026-03-01']);
    assert.equal(Number(rows[0].amount_paise), part(900000, 17, 31), 'January from the 15th');
    assert.equal(Number(rows[1].amount_paise), 900000);
    assert.equal(Number(rows[2].amount_paise), 900000, 'later months are never prorated');
    const first = await rentGeneration.run({ today: '2026-03-15', ownerAccountId: w.owner.accountId });
    assert.equal(first.rows, 0, 'nothing is missing');
  });

  it('the job creates the new month once, a second run creates nothing, and it catches up missed months', async () => {
    clock('2026-03-15');
    const tn = await lease(w, { start_date: '2026-03-01', due_day: 5 }, 900000);
    clock('2026-04-02');
    const run1 = await rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId });
    assert.ok(run1.rows >= 1);
    let rows = await chargeRows(tn.public_id);
    assert.deepEqual(rows.map((r) => r.period_start), ['2026-03-01', '2026-04-01']);
    assert.equal(rows[1].due_date, '2026-04-05', 'due on the due day');
    const run2 = await rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId });
    assert.equal(run2.rows, 0);
    assert.equal((await chargeRows(tn.public_id)).length, 2);
    const jump = await rentGeneration.run({ today: '2026-07-20', ownerAccountId: w.owner.accountId });
    assert.ok(jump.rows >= 3, 'May, June and July for this tenancy');
    rows = await chargeRows(tn.public_id);
    assert.deepEqual(rows.map((r) => r.period_start), ['2026-03-01', '2026-04-01', '2026-05-01', '2026-06-01', '2026-07-01']);
    assert.equal(Number(rows[4].amount_paise), 900000, 'the catch up amount equals a normal month');
  });

  it('the first charge is never due before the move in date, and a due day of 28 works in February', async () => {
    clock('2026-03-25');
    const tn = await lease(w, { start_date: '2026-03-20', due_day: 5 }, 900000);
    assert.equal((await chargeRows(tn.public_id))[0].due_date, '2026-03-20');
    const far = await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, room_id: await newFlat(w), start_date: '2028-01-01' });
    assert.equal(far.status, 400, 'a start date more than a year ahead is refused');
    clock('2027-02-10');
    const real = await lease(w, { start_date: '2027-02-01', due_day: 28 }, 900000);
    assert.equal((await chargeRows(real.public_id))[0].due_date, '2027-02-28');
  });

  it('the job stops for an ended tenancy and ignores one that has not started', async () => {
    clock('2026-03-15');
    const ended = await lease(w, { start_date: '2026-03-01' }, 900000);
    await w.o.post(`/tenancies/${ended.public_id}/end`, { end_date: '2026-03-10' });
    const future = await lease(w, { start_date: '2026-06-01' }, 900000);
    assert.equal((await chargeRows(future.public_id)).length, 0, 'a tenancy that starts later has no charge yet');
    await rentGeneration.run({ today: '2026-05-10', ownerAccountId: w.owner.accountId });
    assert.equal((await chargeRows(ended.public_id)).length, 1, 'no charge after the move out');
    assert.equal((await chargeRows(future.public_id)).length, 0, 'not before its month');
    await rentGeneration.run({ today: '2026-06-02', ownerAccountId: w.owner.accountId });
    assert.equal((await chargeRows(future.public_id)).length, 1, 'its first month');
  });

  it('concurrent job runs and request generation never double a charge', async () => {
    clock('2026-03-15');
    const tn = await lease(w, { start_date: '2026-03-01' }, 900000);
    await Promise.all([rentGeneration.run({ today: '2026-09-01', ownerAccountId: w.owner.accountId }), rentGeneration.run({ today: '2026-09-01', ownerAccountId: w.owner.accountId }), rentGeneration.run({ today: '2026-09-01', ownerAccountId: w.owner.accountId })]);
    const rows = await chargeRows(tn.public_id);
    assert.equal(rows.length, 7, 'March to September, once each');
    assert.equal(new Set(rows.map((r) => r.period_start)).size, 7);
  });

  it('a failing tenancy does not stop the others and the job reports a failure', async () => {
    clock('2026-03-15');
    const ok = await lease(w, { start_date: '2026-03-01' }, 900000);
    const orig = require('../src/modules/tenancy/ledger').generateCharges;
    const ledger = require('../src/modules/tenancy/ledger');
    let calls = 0;
    ledger.generateCharges = async (...args) => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('boom'), { code: 'ER_FAKE' });
      return orig(...args);
    };
    try {
      await assert.rejects(() => rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId }), /some tenancies failed/);
    } finally {
      ledger.generateCharges = orig;
    }
    assert.ok(calls > 1, 'it carried on after the first failure');
    assert.ok((await chargeRows(ok.public_id)).length >= 1);
  });
});

describe('rent escalation and rent change', () => {
  let w;
  before(async () => {
    w = await buildWorld('Re');
  });
  after(f.cleanup);

  it('raises the rent on the first period on or after the escalation date, half up, and audits it once', async () => {
    clock('2026-04-05');
    const tn = await lease(w, { start_date: '2025-03-01', escalation_enabled: true, escalation_pct_bps: 1000, escalation_cycle_months: 12 }, 1000005);
    const rows = await chargeRows(tn.public_id, "AND `kind` = 'rent'");
    assert.equal(rows.length, 14, 'March 2025 to April 2026');
    const amounts = rows.map((r) => Number(r.amount_paise));
    assert.ok(amounts.slice(0, 12).every((a) => a === (a === amounts[0] ? a : -1)), 'a year at the old rent (the first is a full month: it starts on the 1st)');
    assert.equal(amounts[0], 1000005);
    assert.equal(amounts[12], 1000005 + 100001, 'March 2026: 10 percent of 1000005 is 100000.5, rounded up');
    assert.equal(amounts[13], 1100006);
    const detail = (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy;
    assert.equal(detail.rent_paise, 1100006);
    assert.equal(detail.next_escalation_on, '2027-03-01');
    const logs = (await f.fx.query("SELECT `summary`, `changes` FROM `activity_log` WHERE `action` = 'tenancy.rent_escalated' AND `entity_public_id` = ?", [tn.public_id]))[0];
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].changes.rent_paise, { from: 1000005, to: 1100006 });
  });

  it('an escalation date in the middle of a month waits for the next period start', async () => {
    clock('2026-04-20');
    const tn = await lease(w, { start_date: '2025-03-15', escalation_enabled: true, escalation_pct_bps: 500, escalation_cycle_months: 12 }, 1000000);
    const rows = await chargeRows(tn.public_id, "AND `kind` = 'rent'");
    const byPeriod = Object.fromEntries(rows.map((r) => [r.period_start, Number(r.amount_paise)]));
    assert.equal(byPeriod['2026-03-01'], 1000000, 'the date is 15 March 2026, March starts before it');
    assert.equal(byPeriod['2026-04-01'], 1050000, 'April starts after it');
  });

  it('several missed cycles are all applied in order, and a second run changes nothing', async () => {
    clock('2024-06-10');
    const tn = await lease(w, { start_date: '2024-06-01', escalation_enabled: true, escalation_pct_bps: 1000, escalation_cycle_months: 6 }, 1000000);
    await rentGeneration.run({ today: '2025-07-02', ownerAccountId: w.owner.accountId });
    const rows = await chargeRows(tn.public_id);
    const amounts = rows.map((r) => Number(r.amount_paise));
    assert.equal(amounts[5], 1000000);
    assert.equal(amounts[6], 1100000, 'December 2024');
    assert.equal(amounts[12], 1210000, 'June 2025');
    const again = await rentGeneration.run({ today: '2025-07-02', ownerAccountId: w.owner.accountId });
    assert.equal(again.rows, 0);
    assert.equal(await f.count("SELECT COUNT(*) FROM `activity_log` WHERE `action` = 'tenancy.rent_escalated' AND `entity_public_id` = ?", [tn.public_id]), 2);
  });

  it('a rent change applies from the first period on or after effective_from and never rewrites a charge', async () => {
    clock('2026-04-20');
    const tn = await lease(w, { start_date: '2026-01-01' }, 1000000);
    const res = await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1200000, effective_from: '2026-06-10' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.effective_period, '2026-07-01', 'a mid month date means the next period start');
    assert.equal(res.body.applied, false, 'scheduled for later');
    assert.equal(res.body.tenancy.rent_paise, 1000000, 'still the rent of the next charge');
    await rentGeneration.run({ today: '2026-05-02', ownerAccountId: w.owner.accountId });
    await rentGeneration.run({ today: '2026-06-02', ownerAccountId: w.owner.accountId });
    await rentGeneration.run({ today: '2026-07-02', ownerAccountId: w.owner.accountId });
    const amounts = (await chargeRows(tn.public_id)).map((r) => Number(r.amount_paise));
    assert.deepEqual(amounts, [1000000, 1000000, 1000000, 1000000, 1000000, 1000000, 1200000], 'July is the first at the new rent');
    assert.equal((await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy.rent_paise, 1200000);
    assert.equal(await f.count("SELECT COUNT(*) FROM `activity_log` WHERE `action` = 'tenancy.rent_changed' AND `entity_public_id` = ?", [tn.public_id]), 1);
  });

  it('a rent change dated on a period start, or in the past, applies at the next charge', async () => {
    clock('2026-04-20');
    const tn = await lease(w, { start_date: '2026-01-01' }, 1000000);
    const onFirst = await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1100000, effective_from: '2026-05-01' });
    assert.equal(onFirst.body.effective_period, '2026-05-01');
    assert.equal(onFirst.body.applied, true, 'May is the next period to be charged');
    assert.equal(onFirst.body.tenancy.rent_paise, 1100000);
    const past = await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1300000, effective_from: '2026-02-01' });
    assert.equal(past.body.applied, true);
    await rentGeneration.run({ today: '2026-05-02', ownerAccountId: w.owner.accountId });
    const amounts = (await chargeRows(tn.public_id)).map((r) => Number(r.amount_paise));
    assert.deepEqual(amounts.slice(0, 4), [1000000, 1000000, 1000000, 1000000], 'January to April untouched');
    assert.equal(amounts[4], 1300000, 'the last change posted is the rent for May');
  });

  it('rent change input is checked, and an ended tenancy refuses it', async () => {
    clock('2026-04-20');
    const tn = await lease(w, { start_date: '2026-04-01' }, 1000000);
    for (const body of [{ new_rent_paise: 0, effective_from: '2026-05-01' }, { new_rent_paise: 1.5, effective_from: '2026-05-01' }, { new_rent_paise: 100, effective_from: 'soon' },
      { new_rent_paise: 100 }, { effective_from: '2026-05-01' }, { new_rent_paise: 100, effective_from: '2026-05-01', extra: 1 }]) {
      assert.equal((await w.o.post(`/tenancies/${tn.public_id}/rent-change`, body)).status, 400, JSON.stringify(body));
    }
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10' });
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1100000, effective_from: '2026-05-01' })).status, 409);
  });

  it('PATCH only changes the due day and notes, and a new due day applies to charges made later', async () => {
    clock('2026-04-20');
    const tn = await lease(w, { start_date: '2026-04-01', due_day: 10 }, 1000000);
    for (const body of [{ rent_paise: 1 }, { deposit_expected_paise: 5 }, { start_date: '2026-01-01' }, { status: 'ended' }, { gst_enabled: true }]) {
      const res = await w.o.patch(`/tenancies/${tn.public_id}`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.match(res.body.error, /field not allowed/);
    }
    const ok = await w.o.patch(`/tenancies/${tn.public_id}`, { due_day: 3, notes: 'prefers early' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.tenancy.due_day, 3);
    assert.equal((await chargeRows(tn.public_id))[0].due_date, '2026-04-10', 'the charge already made keeps its date');
    await rentGeneration.run({ today: '2026-05-02', ownerAccountId: w.owner.accountId });
    assert.equal((await chargeRows(tn.public_id))[1].due_date, '2026-05-03');
    assert.equal((await w.o.patch(`/tenancies/${tn.public_id}`, { due_day: 31 })).status, 400);
  });

  it('every rent charge row is the sum of its base and GST', async () => {
    const [bad] = await f.fx.query('SELECT COUNT(*) AS n FROM `rent_charge` WHERE `amount_paise` <> `base_paise` + `gst_paise`');
    assert.equal(Number(bad[0].n), 0);
    assert.ok(await internalTenancyId((await chargeRows((await lease(w, { start_date: '2026-04-01' })).public_id)).length ? (await w.o.get('/tenancies')).body.tenancies[0].public_id : ''));
  });
});
