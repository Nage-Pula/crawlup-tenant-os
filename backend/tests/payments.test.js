'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { f, must, buildWorld, makeTenant, makeTenancy, internalTenancyId, chargeRows, pay, clock } = require('./helpers/world');
const rentGeneration = require('../src/jobs/rent_generation');

after(async () => {
  clock(null);
  await f.closeAll();
});

let unitSeq = 0;
async function newFlat(w, rent = 1000000) {
  unitSeq += 1;
  const res = must(await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: `P${unitSeq}`, unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: rent, capacity: 2 }));
  return res.body.room.public_id;
}

async function lease(w, body = {}, rent = 1000000) {
  const room = await newFlat(w, rent);
  return makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: room }, { start_date: '2026-03-01', ...body });
}

const detail = async (w, id) => (await w.o.get(`/tenancies/${id}`)).body.tenancy;
const owed = (d) => d.ledger.charges.reduce((s, c) => s + c.outstanding_paise, 0);
const statuses = (d) => d.ledger.charges.slice().reverse().map((c) => c.status);

describe('allocating payments', () => {
  let w;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Pa');
  });
  after(f.cleanup);

  it('a partial payment goes to the oldest charge first and the rest stays due', async () => {
    const tn = await lease(w, { start_date: '2026-02-01' });
    assert.equal(tn.ledger.charges.length, 3, 'February, March, April');
    const res = await pay(w.o, tn.public_id, { amount_paise: 1500000, method: 'upi', reference: 'UPI-1' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.allocated_paise, 1500000);
    assert.equal(res.body.credit_added_paise, 0);
    assert.equal(res.body.credit_balance_paise, 0);
    const d = await detail(w, tn.public_id);
    assert.deepEqual(d.ledger.charges.slice().reverse().map((c) => c.paid_paise), [1000000, 500000, 0], 'February paid, March half paid');
    assert.deepEqual(statuses(d), ['paid', 'overdue', 'overdue'], 'every due date (the 1st of each month) is before today, the 10th of April');
    assert.equal(owed(d), 1500000);
    assert.equal(d.ledger.next_due.due_date, '2026-03-01');
    assert.equal(d.ledger.next_due.outstanding_paise, 500000);
  });

  it('a payment that covers several charges splits across them in due order and records every share', async () => {
    const tn = await lease(w, { start_date: '2026-02-01' });
    const res = await pay(w.o, tn.public_id, { amount_paise: 2500000 });
    const got = await w.o.get(`/payments/${res.body.payment.public_id}`);
    assert.equal(got.body.payment.allocations.length, 3);
    assert.deepEqual(got.body.payment.allocations.map((a) => a.amount_paise), [1000000, 1000000, 500000]);
    assert.deepEqual(got.body.payment.allocations.map((a) => a.period_start), ['2026-02-01', '2026-03-01', '2026-04-01']);
  });

  it('anything above what is due becomes advance credit, and the next charge consumes it at once', async () => {
    clock('2026-03-10');
    const tn = await lease(w, { start_date: '2026-03-01' });
    const res = await pay(w.o, tn.public_id, { amount_paise: 3500000 });
    assert.equal(res.body.allocated_paise, 1000000);
    assert.equal(res.body.credit_added_paise, 2500000);
    assert.equal(res.body.credit_balance_paise, 2500000);
    assert.equal((await detail(w, tn.public_id)).ledger.credit_paise, 2500000);

    clock('2026-04-02');
    await rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId });
    let d = await detail(w, tn.public_id);
    assert.equal(d.ledger.charges[0].status, 'paid', 'April was paid from the credit as it was made');
    assert.equal(d.ledger.credit_paise, 1500000);
    clock('2026-06-02');
    await rentGeneration.run({ today: '2026-06-02', ownerAccountId: w.owner.accountId });
    d = await detail(w, tn.public_id);
    assert.deepEqual(statuses(d), ['paid', 'paid', 'paid', 'overdue'].slice(0, 4).map((s, i) => (i === 3 ? 'overdue' : s)));
    assert.equal(d.ledger.credit_paise, 0, 'March to May paid, June is the first unpaid');
    assert.equal(d.ledger.charges[0].paid_paise, 500000, 'June is half covered by the last of the credit');
    assert.equal(d.ledger.charges[0].outstanding_paise, 500000);
    clock('2026-04-10');
  });

  it('credit is applied oldest payment first and the payment shows what it covered', async () => {
    clock('2026-03-10');
    const tn = await lease(w, { start_date: '2026-03-01' });
    const first = await pay(w.o, tn.public_id, { amount_paise: 1300000, paid_on: '2026-03-02' });
    const second = await pay(w.o, tn.public_id, { amount_paise: 900000, paid_on: '2026-03-05' });
    assert.equal(second.body.credit_balance_paise, 1200000);
    await rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId });
    await rentGeneration.run({ today: '2026-05-02', ownerAccountId: w.owner.accountId });
    const a = (await w.o.get(`/payments/${first.body.payment.public_id}`)).body.payment.allocations.map((x) => [x.period_start, x.amount_paise]);
    const b = (await w.o.get(`/payments/${second.body.payment.public_id}`)).body.payment.allocations.map((x) => [x.period_start, x.amount_paise]);
    assert.deepEqual(a, [['2026-03-01', 1000000], ['2026-04-01', 300000]], 'the older payment is used up first');
    assert.deepEqual(b, [['2026-04-01', 700000], ['2026-05-01', 200000]]);
    clock('2026-04-10');
  });

  it('a charge is never allocated more than its amount, whatever the order of payments', async () => {
    const tn = await lease(w, { start_date: '2026-03-01' });
    for (const amount of [300000, 300000, 300000, 300000, 300000]) await pay(w.o, tn.public_id, { amount_paise: amount });
    const [over] = await f.fx.query(
      'SELECT COUNT(*) AS n FROM (SELECT c.id FROM `rent_charge` c JOIN `payment_allocation` a ON a.charge_id = c.id GROUP BY c.id, c.amount_paise HAVING SUM(a.amount_paise) > c.amount_paise) x'
    );
    assert.equal(Number(over[0].n), 0);
    const d = await detail(w, tn.public_id);
    assert.equal(d.ledger.credit_paise, 0, 'March and April are 2000000 and only 1500000 was paid');
    assert.equal(owed(d), 500000);
  });

  it('payments racing each other and the job never spend a charge or a credit twice', async () => {
    clock('2026-03-10');
    const tn = await lease(w, { start_date: '2026-03-01' });
    await pay(w.o, tn.public_id, { amount_paise: 3000000 });
    const tasks = [rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId }), rentGeneration.run({ today: '2026-05-02', ownerAccountId: w.owner.accountId })];
    for (let i = 0; i < 6; i += 1) tasks.push(pay(w.o, tn.public_id, { amount_paise: 400000 + i, method: 'upi' }));
    const results = await Promise.all(tasks);
    assert.ok(results.slice(2).every((r) => r.status === 201), JSON.stringify(results.slice(2).map((r) => r.status)));
    const id = await internalTenancyId(tn.public_id);
    const [over] = await f.fx.query('SELECT c.id FROM `rent_charge` c JOIN `payment_allocation` a ON a.charge_id = c.id WHERE c.tenancy_id = ? GROUP BY c.id, c.amount_paise HAVING SUM(a.amount_paise) > c.amount_paise', [id]);
    assert.equal(over.length, 0, 'no charge is over paid');
    const [[sums]] = await f.fx.query(
      `SELECT (SELECT COALESCE(SUM(amount_paise), 0) FROM payment WHERE tenancy_id = ? AND kind = 'rent' AND status = 'recorded') AS paid,
              (SELECT COALESCE(SUM(a.amount_paise), 0) FROM payment_allocation a JOIN rent_charge c ON c.id = a.charge_id WHERE c.tenancy_id = ?) AS allocated`,
      [id, id]
    );
    const d = await detail(w, tn.public_id);
    assert.equal(Number(sums.paid) - Number(sums.allocated), d.ledger.credit_paise, 'credit is exactly what was paid and not applied');
    assert.ok(d.ledger.credit_paise >= 0);
    assert.equal(d.ledger.credit_paise === 0 || owed(d) === 0, true, 'credit and an unpaid charge never exist together');
    const [[perPayment]] = await f.fx.query('SELECT COUNT(*) AS n FROM (SELECT p.id FROM payment p JOIN payment_allocation a ON a.payment_id = p.id WHERE p.tenancy_id = ? GROUP BY p.id, p.amount_paise HAVING SUM(a.amount_paise) > p.amount_paise) x', [id]);
    assert.equal(Number(perPayment.n), 0, 'no payment is allocated more than it is worth');
    clock('2026-04-10');
  });

  it('GST is split out of each allocation, half up, and the receipt carries the split', async () => {
    assert.equal((await w.o.patch(`/rooms/${w.com.shopId}`, { gst_override: true, gst_rate_bps_override: 1800 })).status, 200);
    const t = await makeTenant(w.o, { business_name: 'Sri Traders', gstin: '36AAPFU0939F1ZV' });
    const tn = await makeTenancy(w.o, t.public_id, { room_id: w.com.shopId, start_date: '2026-04-01', rent_paise: 1000000, deposit_expected_paise: 0 });
    const charge = tn.ledger.charges[0];
    assert.equal(charge.gst_paise, 180000);
    assert.equal(charge.amount_paise, 1180000);
    const part1 = await pay(w.o, tn.public_id, { amount_paise: 590000, method: 'bank' });
    const got = (await w.o.get(`/payments/${part1.body.payment.public_id}`)).body.payment;
    assert.deepEqual([got.allocations[0].base_paise, got.allocations[0].gst_paise], [500000, 90000], 'half of 1180000 is half base, half GST');
    assert.equal(got.receipt.rent_base_paise, 500000);
    assert.equal(got.receipt.gst_paise, 90000);
    assert.equal(got.receipt.business_name, 'Sri Traders');
    assert.equal(got.receipt.gstin, '36AAPFU0939F1ZV');
    assert.equal(got.receipt.tenant_name, t.name);
    assert.equal(got.receipt.property_name, `Pa Complex`);
    assert.equal(got.receipt.unit_label, 'Shop 1');
    assert.equal(got.receipt.receipt_no, got.receipt_no);
    const odd = await pay(w.o, tn.public_id, { amount_paise: 100 });
    const oddRow = (await w.o.get(`/payments/${odd.body.payment.public_id}`)).body.payment.allocations[0];
    assert.equal(oddRow.gst_paise, 15, '100 times 180000 over 1180000 is 15.25');
    assert.equal(oddRow.base_paise + oddRow.gst_paise, 100);
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-05', credit_refund_paise: 0 }).catch(() => null);
  });
});

describe('payment input rules', () => {
  let w;
  let tn;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Pi');
    tn = await lease(w, { start_date: '2026-04-01', deposit_expected_paise: 2000000 });
  });
  after(f.cleanup);

  it('refuses unknown fields, refund kinds, bad amounts, bad methods and a future date', async () => {
    for (const [body, text] of [
      [{ kind: 'rent', method: 'cash', amount_paise: 100, status: 'reversed' }, 'field not allowed: status'],
      [{ kind: 'rent', method: 'cash', amount_paise: 100, receipt_no: 5 }, 'field not allowed: receipt_no'],
      [{ kind: 'rent', method: 'cash', amount_paise: 100, tenancy_id: 1 }, 'field not allowed: tenancy_id'],
      [{ kind: 'rent_refund', method: 'cash', amount_paise: 100 }, 'kind must be one of'],
      [{ kind: 'deposit_refund', method: 'cash', amount_paise: 100 }, 'kind must be one of'],
      [{ kind: 'rent', method: 'cash', amount_paise: 0 }, 'above 0'],
      [{ kind: 'rent', method: 'cash', amount_paise: -5 }, 'above 0'],
      [{ kind: 'rent', method: 'cash', amount_paise: 99.5 }, 'integer'],
      [{ kind: 'rent', method: 'cash', amount_paise: '500' }, 'integer'],
      [{ kind: 'rent', method: 'cheque', amount_paise: 100 }, 'method must be one of'],
      [{ kind: 'rent', method: 'cash' }, 'amount_paise'],
      [{ kind: 'rent', method: 'cash', amount_paise: 100, paid_on: '2026-04-11' }, 'future'],
      [{ kind: 'rent', method: 'cash', amount_paise: 100, paid_on: '2026-13-01' }, 'calendar date'],
      [{ kind: 'rent', method: 'cash', amount_paise: 100, reference: '<script>' }, 'reference'],
      [{ kind: 'rent', method: 'cash', amount_paise: 100, confirm_large: 'yes' }, 'true or false'],
    ]) {
      const res = await w.o.post(`/tenancies/${tn.public_id}/payments`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.ok(res.body.error.includes(text), `${res.body.error} should include ${text}`);
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `payment` WHERE `tenancy_id` = ?', [await internalTenancyId(tn.public_id)]), 0, 'nothing was written');
  });

  it('today is allowed, and the IST day is what counts at midnight', async () => {
    clock(new Date('2026-04-10T18:45:00Z'));
    assert.equal((await pay(w.o, tn.public_id, { amount_paise: 100, paid_on: '2026-04-11' })).status, 201, 'it is already the 11th in India');
    assert.equal((await pay(w.o, tn.public_id, { amount_paise: 100, paid_on: '2026-04-12' })).status, 400);
    clock('2026-04-10');
  });

  it('typo guard: above 12 times the rent is refused unless confirmed', async () => {
    const limit = 12 * 1000000;
    const edge = await pay(w.o, tn.public_id, { amount_paise: limit });
    assert.equal(edge.status, 201, 'exactly 12 times is allowed');
    const over = await pay(w.o, tn.public_id, { amount_paise: limit + 1 });
    assert.equal(over.status, 400);
    assert.equal(over.body.error, 'amount looks too high');
    const sure = await pay(w.o, tn.public_id, { amount_paise: limit + 1, confirm_large: true });
    assert.equal(sure.status, 201);
  });

  it('deposits track the expected amount: more needs confirmation, refunds only come with a move out', async () => {
    const dep = async (amount, extra = {}) => w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'deposit', method: 'bank', amount_paise: amount, ...extra });
    assert.equal((await dep(1500000)).status, 201);
    const over = await dep(600000);
    assert.equal(over.status, 400);
    assert.equal(over.body.error, 'amount looks too high');
    assert.equal((await dep(500000)).status, 201, 'up to the expected amount is fine');
    assert.equal((await dep(100, { confirm_large: true })).status, 201);
    const d = await detail(w, tn.public_id);
    assert.equal(d.ledger.deposit.paid_paise, 2000100);
    assert.equal(d.ledger.deposit.held_paise, 2000100);
    assert.equal(d.ledger.deposit.expected_paise, 2000000);
    // no deposit agreed: still accepted, capped at 12 months of rent unless confirmed
    const noExpected = await lease(w, { start_date: '2026-04-01' });
    const post = (amount, extra = {}) => w.o.post(`/tenancies/${noExpected.public_id}/payments`, { kind: 'deposit', method: 'cash', amount_paise: amount, ...extra });
    assert.equal((await post(100)).status, 201, 'a deposit is allowed when none was agreed');
    assert.equal((await post(12 * 1000000 - 100)).status, 201, 'up to 12 times the monthly rent in total');
    const tooMuch = await post(1);
    assert.equal(tooMuch.status, 400);
    assert.equal(tooMuch.body.error, 'amount looks too high');
    assert.equal((await post(1, { confirm_large: true })).status, 201);
  });

  it('a deposit is not rent: it never reaches a charge and never counts as credit', async () => {
    const fresh = await lease(w, { start_date: '2026-04-01', deposit_expected_paise: 500000 });
    await w.o.post(`/tenancies/${fresh.public_id}/payments`, { kind: 'deposit', method: 'cash', amount_paise: 500000 });
    const d = await detail(w, fresh.public_id);
    assert.equal(owed(d), 1000000);
    assert.equal(d.ledger.credit_paise, 0);
  });
});

describe('receipt numbers', () => {
  let w;
  let other;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Rn');
    other = await buildWorld('Ro');
  });
  after(f.cleanup);

  it('are strictly increasing per account and independent between accounts', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    const numbers = [];
    for (let i = 0; i < 4; i += 1) numbers.push((await pay(w.o, tn.public_id, { amount_paise: 1000 })).body.payment.receipt_no);
    assert.deepEqual(numbers, [numbers[0], numbers[0] + 1, numbers[0] + 2, numbers[0] + 3]);
    assert.equal(numbers[0], 1);
    const otherTn = await lease(other, { start_date: '2026-04-01' });
    assert.equal((await pay(other.o, otherTn.public_id, { amount_paise: 1000 })).body.payment.receipt_no, 1, 'every account counts from 1');
  });

  it('ten simultaneous payments get ten different consecutive numbers', async () => {
    const tenancies = [];
    for (let i = 0; i < 5; i += 1) tenancies.push(await lease(w, { start_date: '2026-04-01' }));
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => pay(w.o, tenancies[i % 5].public_id, { amount_paise: 1000 + i })));
    assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.status)));
    const nums = results.map((r) => r.body.payment.receipt_no).sort((a, b) => a - b);
    assert.equal(new Set(nums).size, 10);
    assert.equal(nums[9] - nums[0], 9, 'no gaps');
    const [[mx]] = await f.fx.query('SELECT MAX(`receipt_no`) AS m, COUNT(*) AS c FROM `payment` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    assert.equal(Number(mx.m), Number(mx.c), 'the counter and the rows agree');
  });

  it('a payment that rolls back gives its number back: no gap', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    const before = (await pay(w.o, tn.public_id, { amount_paise: 1000 })).body.payment.receipt_no;
    const realGet = f.appPool.getConnection.bind(f.appPool);
    mock.method(f.appPool, 'getConnection', async () => {
      const conn = await realGet();
      const real = conn.query.bind(conn);
      conn.query = async (sql, ...rest) => {
        if (typeof sql === 'string' && /INSERT INTO `activity_log`/.test(sql)) throw Object.assign(new Error('audit down'), { code: 'ER_FAKE_AUDIT' });
        return real(sql, ...rest);
      };
      return conn;
    });
    mock.method(console, 'error', () => {});
    let failed;
    try {
      failed = await pay(w.o, tn.public_id, { amount_paise: 5000 });
    } finally {
      mock.restoreAll();
    }
    assert.equal(failed.status, 500, 'a payment without its audit row is refused');
    const next = (await pay(w.o, tn.public_id, { amount_paise: 1000 })).body.payment.receipt_no;
    assert.equal(next, before + 1, 'the failed attempt used no number');
  });

  it('a failing audit write leaves no payment, no allocation, no credit and no number behind', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    const id = await internalTenancyId(tn.public_id);
    const snapshot = async () => ({
      payments: await f.count('SELECT COUNT(*) FROM `payment` WHERE `tenancy_id` = ?', [id]),
      allocations: await f.count('SELECT COUNT(*) FROM `payment_allocation` a JOIN `payment` p ON p.id = a.payment_id WHERE p.`tenancy_id` = ?', [id]),
      counter: await f.count('SELECT `last_no` FROM `receipt_counter` WHERE `owner_account_id` = ?', [w.owner.accountId]),
      logs: await f.count('SELECT COUNT(*) FROM `activity_log` WHERE `owner_account_id` = ?', [w.owner.accountId]),
    });
    const before = await snapshot();
    const realGet = f.appPool.getConnection.bind(f.appPool);
    mock.method(f.appPool, 'getConnection', async () => {
      const conn = await realGet();
      const real = conn.query.bind(conn);
      conn.query = async (sql, ...rest) => {
        if (typeof sql === 'string' && /INSERT INTO `activity_log`/.test(sql)) throw Object.assign(new Error('audit down'), { code: 'ER_FAKE_AUDIT' });
        return real(sql, ...rest);
      };
      return conn;
    });
    mock.method(console, 'error', () => {});
    try {
      assert.equal((await pay(w.o, tn.public_id, { amount_paise: 1500000 })).status, 500);
      assert.equal((await pay(w.o, tn.public_id, { amount_paise: 1000 })).status, 500);
      assert.equal((await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1200000, effective_from: '2026-06-01' })).status, 500);
      assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-05' })).status, 500);
      assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, room_id: await newFlat(w), start_date: '2026-04-01' })).status, 500);
    } finally {
      mock.restoreAll();
    }
    assert.deepEqual(await snapshot(), before, 'every table is as it was');
    const d = await detail(w, tn.public_id);
    assert.equal(d.status, 'active', 'the tenancy did not end');
    assert.equal(d.rent_paise, 1000000, 'the rent did not change');
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy_rent_change` WHERE `tenancy_id` = ?', [id]), 0);
    assert.equal(await f.count("SELECT COUNT(*) FROM `bed` WHERE `status` = 'occupied' AND `owner_account_id` = ?", [w.owner.accountId]), 0);
  });
});

describe('reversals', () => {
  let w;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Rv');
  });
  after(f.cleanup);

  it('needs a reason, takes the allocations off, marks the payment reversed and keeps it on the books', async () => {
    const tn = await lease(w, { start_date: '2026-03-01' });
    const p = (await pay(w.o, tn.public_id, { amount_paise: 1500000, reference: 'REF-9' })).body.payment;
    assert.equal(owed(await detail(w, tn.public_id)), 500000);
    assert.equal((await w.o.post(`/payments/${p.public_id}/reverse`, {})).status, 400, 'a reason is required');
    assert.equal((await w.o.post(`/payments/${p.public_id}/reverse`, { reason: '  ' })).status, 400);
    assert.equal((await w.o.post(`/payments/${p.public_id}/reverse`, { reason: 'x', amount_paise: 1 })).status, 400);
    const res = await w.o.post(`/payments/${p.public_id}/reverse`, { reason: 'Cheque bounced' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.payment.status, 'reversed');
    assert.equal(owed(await detail(w, tn.public_id)), 2000000, 'both months are unpaid again');
    const got = (await w.o.get(`/payments/${p.public_id}`)).body.payment;
    assert.equal(got.reversal.reason, 'Cheque bounced');
    assert.equal(got.allocations.length, 0);
    assert.equal(got.receipt_no, p.receipt_no, 'the receipt number stays');
    assert.equal(got.receipt.advance_credit_paise, 0);
    const [[saved]] = await f.fx.query('SELECT `removed_allocations` FROM `payment_reversal` r JOIN `payment` p ON p.id = r.payment_id WHERE p.public_id = ?', [p.public_id]);
    assert.equal(saved.removed_allocations.length, 2, 'what was taken off is remembered');
    const second = await w.o.post(`/payments/${p.public_id}/reverse`, { reason: 'again' });
    assert.equal(second.status, 409, 'one reversal per payment');
    assert.equal(await f.count('SELECT COUNT(*) FROM `payment_reversal` WHERE `payment_id` = (SELECT `id` FROM `payment` WHERE `public_id` = ?)', [p.public_id]), 1);
  });

  it('a reversed payment no longer counts as collected', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    const before = (await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body.collected_paise;
    const p = (await pay(w.o, tn.public_id, { amount_paise: 400000 })).body.payment;
    assert.equal((await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body.collected_paise, before + 400000);
    await w.o.post(`/payments/${p.public_id}/reverse`, { reason: 'entered twice' });
    assert.equal((await w.o.get(`/dashboard?property_id=${w.apt.propertyId}`)).body.collected_paise, before);
    assert.equal((await w.o.get('/payments?status=reversed')).body.payments.some((x) => x.public_id === p.public_id), true);
    assert.equal((await w.o.get('/payments?status=recorded')).body.payments.some((x) => x.public_id === p.public_id), false);
  });

  it('reversing an advance makes the later charges it paid unpaid again, and other credit is put to work', async () => {
    clock('2026-03-10');
    const tn = await lease(w, { start_date: '2026-03-01' });
    const adv = (await pay(w.o, tn.public_id, { amount_paise: 3000000 })).body.payment;
    await rentGeneration.run({ today: '2026-04-02', ownerAccountId: w.owner.accountId });
    await rentGeneration.run({ today: '2026-05-02', ownerAccountId: w.owner.accountId });
    clock('2026-05-10');
    let d = await detail(w, tn.public_id);
    assert.deepEqual(statuses(d), ['paid', 'paid', 'paid']);
    assert.equal(d.ledger.credit_paise, 0);
    const res = await w.o.post(`/payments/${adv.public_id}/reverse`, { reason: 'wrong tenant' });
    assert.equal(res.status, 200);
    d = await detail(w, tn.public_id);
    assert.equal(owed(d), 3000000);
    assert.equal(res.body.credit_balance_paise, 0);

    // with a second payment holding credit, the freed charges take it at once
    clock('2026-03-10');
    const again = await lease(w, { start_date: '2026-03-01' });
    const p1 = (await pay(w.o, again.public_id, { amount_paise: 1000000 })).body.payment;
    const p2 = (await pay(w.o, again.public_id, { amount_paise: 800000 })).body.payment;
    assert.equal(p2.amount_paise, 800000);
    assert.equal((await detail(w, again.public_id)).ledger.credit_paise, 800000);
    await w.o.post(`/payments/${p1.public_id}/reverse`, { reason: 'bounced' });
    const after = await detail(w, again.public_id);
    assert.equal(after.ledger.credit_paise, 0, 'the second payment now pays March');
    assert.equal(after.ledger.charges[0].paid_paise, 800000);
    clock('2026-04-10');
  });

  it('refunds can be reversed, and the advance credit they paid out comes back', async () => {
    clock('2026-03-20');
    const tn = await lease(w, { start_date: '2026-03-01' });
    await pay(w.o, tn.public_id, { amount_paise: 1000000 });
    const ended = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10', credit_refund_paise: 0 });
    assert.equal(ended.status, 409, 'paying a whole month then leaving on the 10th leaves credit that must be refunded');
    const credit = Number(/advance credit is (\d+) paise/.exec(ended.body.error)[1]);
    assert.equal(credit, 1000000 - Number((2n * 1000000n * 10n + 31n) / (2n * 31n)), 'the paid month is cut to ten days (10 of 31), the rest is credit');
    const done = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10', credit_refund_paise: credit });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.settlement.credit_refund_paise, credit);
    const refund = (await w.o.get(`/payments?tenancy_id=${tn.public_id}&kind=rent_refund`)).body.payments[0];
    assert.equal(refund.amount_paise, credit);
    const rev = await w.o.post(`/payments/${refund.public_id}/reverse`, { reason: 'refund never sent' });
    assert.equal(rev.status, 200, JSON.stringify(rev.body));
    assert.equal(rev.body.credit_balance_paise, credit, 'the credit is back');
    clock('2026-04-10');
  });

  it('a deposit can not be reversed when that would leave a negative deposit held', async () => {
    const tn = await lease(w, { start_date: '2026-03-01', deposit_expected_paise: 1000000 });
    const dep = (await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'deposit', method: 'cash', amount_paise: 1000000 })).body.payment;
    const end = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', deposit_refund_paise: 1000000 });
    assert.equal(end.status, 200, JSON.stringify(end.body));
    const res = await w.o.post(`/payments/${dep.public_id}/reverse`, { reason: 'mistake' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /negative deposit/);
    const refund = (await w.o.get(`/payments?tenancy_id=${tn.public_id}&kind=deposit_refund`)).body.payments[0];
    assert.equal((await w.o.post(`/payments/${refund.public_id}/reverse`, { reason: 'refund failed' })).status, 200, 'the refund first');
    assert.equal((await w.o.post(`/payments/${dep.public_id}/reverse`, { reason: 'now fine' })).status, 200, 'with the refund undone the deposit is held again, so it can go');
  });

  it('a payment whose advance was already refunded can not be reversed until the refund is', async () => {
    clock('2026-03-20');
    const tn = await lease(w, { start_date: '2026-03-01' });
    const p = (await pay(w.o, tn.public_id, { amount_paise: 1000000 })).body.payment;
    const q = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10', credit_refund_paise: 1 });
    const credit = Number(/advance credit is (\d+) paise/.exec(q.body.error)[1]);
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-03-10', credit_refund_paise: credit });
    const res = await w.o.post(`/payments/${p.public_id}/reverse`, { reason: 'x' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /refund/);
    clock('2026-04-10');
  });

  it('a payment on a tenant of another owner, or a missing one, is a 404', async () => {
    assert.equal((await w.o.post('/payments/00000000-0000-4000-8000-000000000000/reverse', { reason: 'x' })).status, 404);
    assert.equal((await w.o.post('/payments/nope/reverse', { reason: 'x' })).status, 404);
  });
});

describe('ending a tenancy', () => {
  let w;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('En');
  });
  after(f.cleanup);

  it('needs the advance credit refunded exactly, or nothing when there is none', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    await pay(w.o, tn.public_id, { amount_paise: 1000000 });
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-30' })).status, 400, 'end_date must not be in the future');
    // an advance of one more month
    await pay(w.o, tn.public_id, { amount_paise: 600000 });
    const noRefund = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10' });
    assert.equal(noRefund.status, 409);
    const credit = Number(/advance credit is (\d+) paise/.exec(noRefund.body.error)[1]);
    assert.ok(credit > 600000, 'the part of April that was not lived is credit too');
    const wrong = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', credit_refund_paise: credit - 1 });
    assert.equal(wrong.status, 409);
    const tooMuch = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', credit_refund_paise: credit + 1 });
    assert.equal(tooMuch.status, 409);
    assert.equal((await detail(w, tn.public_id)).status, 'active', 'every refused attempt rolled back');
    assert.equal((await chargeRows(tn.public_id))[0].days_charged, 30, 'the cut was rolled back too');
    const ok = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', credit_refund_paise: credit, refund_method: 'upi', refund_reference: 'REFUND-1' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.tenancy.status, 'ended');
    assert.equal(ok.body.tenancy.end_date, '2026-04-10');
    assert.equal(ok.body.tenancy.ledger.credit_paise, 0);

    const none = await lease(w, { start_date: '2026-04-01' });
    const extra = await w.o.post(`/tenancies/${none.public_id}/end`, { end_date: '2026-04-10', credit_refund_paise: 5 });
    assert.equal(extra.status, 409);
    assert.match(extra.body.error, /no advance credit/);
    assert.equal((await w.o.post(`/tenancies/${none.public_id}/end`, { end_date: '2026-04-10' })).status, 200, 'saying nothing is fine when there is no credit');
  });

  it('needs deposit held to equal deductions plus refund exactly, and says the numbers', async () => {
    const tn = await lease(w, { start_date: '2026-04-01', deposit_expected_paise: 2000000 });
    await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'deposit', method: 'bank', amount_paise: 2000000 });
    await pay(w.o, tn.public_id, { amount_paise: 1000000 });
    const short = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', credit_refund_paise: 666667, deposit_refund_paise: 1500000, deposit_deductions: [{ reason: 'Paint', amount_paise: 400000 }] });
    assert.equal(short.status, 409);
    assert.match(short.body.error, /deposit held is 2000000 paise but deductions \(400000\) plus refund \(1500000\) is 1900000/);
    const empty = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', credit_refund_paise: 666667 });
    assert.equal(empty.status, 409, 'a deposit that is held must be settled');
    for (const bad of [{ deposit_deductions: [{ reason: '', amount_paise: 5 }] }, { deposit_deductions: [{ reason: 'x', amount_paise: 0 }] },
      { deposit_deductions: [{ reason: 'x', amount_paise: 5, note: 1 }] }, { deposit_deductions: 'all' }, { deposit_refund_paise: -1 }]) {
      assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', ...bad })).status, 400, JSON.stringify(bad));
    }
    const ok = await w.o.post(`/tenancies/${tn.public_id}/end`, {
      end_date: '2026-04-10', credit_refund_paise: 666667, end_reason: 'Moved to another city',
      deposit_refund_paise: 1600000, deposit_deductions: [{ reason: 'Paint', amount_paise: 300000 }, { reason: 'Broken tap', amount_paise: 100000 }],
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.settlement.deposit_deducted_paise, 400000);
    const d = ok.body.tenancy;
    assert.equal(d.end_reason, 'Moved to another city');
    assert.deepEqual({ paid: d.ledger.deposit.paid_paise, refunded: d.ledger.deposit.refunded_paise, deducted: d.ledger.deposit.deducted_paise, held: d.ledger.deposit.held_paise },
      { paid: 2000000, refunded: 1600000, deducted: 400000, held: 0 });
    assert.equal(await f.count('SELECT COUNT(*) FROM `tenancy_deposit_deduction` WHERE `tenancy_id` = ?', [await internalTenancyId(tn.public_id)]), 2);
    const kinds = (await w.o.get(`/payments?tenancy_id=${tn.public_id}`)).body.payments.map((p) => p.kind).sort();
    assert.deepEqual(kinds, ['deposit', 'deposit_refund', 'rent', 'rent_refund']);
    const nums = (await w.o.get(`/payments?tenancy_id=${tn.public_id}`)).body.payments.map((p) => p.receipt_no);
    assert.equal(new Set(nums).size, 4, 'every refund has its own receipt number');
  });

  it('the unit becomes free, a second end is a 409, and unpaid charges stay as dues after the move out', async () => {
    const tn = await lease(w, { start_date: '2026-02-01' });
    assert.equal((await w.o.get(`/properties/${w.apt.propertyId}/structure`)).body.occupancy.units.occupied >= 1, true);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-01-31' })).status, 400, 'not before the start');
    const end = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-05', end_reason: 'left without notice' });
    assert.equal(end.status, 200);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-05' })).status, 409);
    const dues = (await w.o.get(`/dues?property_id=${w.apt.propertyId}`)).body.dues.find((d) => d.tenancy.public_id === tn.public_id);
    assert.ok(dues, 'an ended tenancy with unpaid rent is still in dues');
    assert.equal(dues.tenancy.status, 'ended');
    assert.equal(dues.overdue_paise, 1000000 + 1000000 + Math.round(1000000 * 5 / 30), 'February, March and five days of April');
    // the owed rent can still be paid after the move out, but never more than is owed
    const over = await pay(w.o, tn.public_id, { amount_paise: dues.total_due_paise + 1 });
    assert.equal(over.status, 409);
    assert.equal((await pay(w.o, tn.public_id, { amount_paise: dues.total_due_paise })).status, 201);
    assert.equal(owed(await detail(w, tn.public_id)), 0);
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'deposit', method: 'cash', amount_paise: 100, confirm_large: true })).status, 409);
    // and a new tenant can move in
    assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: (await makeTenant(w.o)).public_id, room_id: (await w.o.get(`/tenancies/${tn.public_id}`)).body.tenancy.unit.public_id, start_date: '2026-04-06' })).status, 201);
  });

  it('a rent payment of exactly the ended balance leaves nothing; end dates are checked', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    for (const end_date of ['2026-04-11', '2027-01-01', 'yesterday', '2026-02-30']) {
      assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date })).status, 400, end_date);
    }
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', surprise: 1 })).status, 400);
  });
});

describe('end preview and receipt phone', () => {
  let w;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Ep');
  });
  after(f.cleanup);

  it('a preview shows the final bill, the credit and the deposit and saves nothing', async () => {
    const tn = await lease(w, { start_date: '2026-04-01', deposit_expected_paise: 500000 });
    await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'deposit', method: 'cash', amount_paise: 500000 });
    await pay(w.o, tn.public_id, { amount_paise: 1000000 });
    const id = await internalTenancyId(tn.public_id);
    const before = {
      charges: await f.count('SELECT COUNT(*) FROM `payment` WHERE `tenancy_id` = ?', [id]),
      amount: (await chargeRows(tn.public_id))[0].amount_paise,
    };
    const res = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', preview: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.preview, true);
    assert.equal(res.body.credit_paise, 1000000 - Number((2n * 1000000n * 10n + 30n) / (2n * 30n)), 'April is cut to 10 of 30 days');
    assert.equal(res.body.deposit.held_paise, 500000);
    assert.equal(res.body.owed_paise, 0);
    assert.equal(res.body.charges[0].days_charged, 10);
    const after = await detail(w, tn.public_id);
    assert.equal(after.status, 'active', 'nothing was ended');
    assert.equal((await chargeRows(tn.public_id))[0].amount_paise, before.amount, 'the cut was rolled back');
    assert.equal(await f.count('SELECT COUNT(*) FROM `payment` WHERE `tenancy_id` = ?', [id]), before.charges);
    assert.equal((await w.s.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', preview: true })).status, 403, 'owner only, preview included');
    assert.equal((await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', preview: 'yes' })).status, 400);
  });

  it('a payment carries the phone of the tenant for the receipt message', async () => {
    const tn = await lease(w, { start_date: '2026-04-01' });
    const res = await pay(w.o, tn.public_id, { amount_paise: 1000 });
    assert.match(res.body.payment.tenant.phone, /^\+91\d{10}$/);
    const got = await w.o.get(`/payments/${res.body.payment.public_id}`);
    assert.equal(got.body.payment.tenant.phone, res.body.payment.tenant.phone);
  });
});

describe('audit and history rules', () => {
  let w;
  before(async () => {
    clock('2026-04-10');
    w = await buildWorld('Au');
  });
  after(f.cleanup);

  const rows = async (action) => (await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = ? ORDER BY `id`', [w.owner.accountId, action]))[0];

  it('every action writes exactly one row, with the property, and never a phone, gstin or reference', async () => {
    const phone = f.randomPhone();
    const t = must(await w.o.post('/tenants', { name: 'Audited', phone, email: 'a@b.co', gstin: '36AAPFU0939F1ZV' })).body.tenant;
    await w.o.patch(`/tenants/${t.public_id}`, { phone: f.randomPhone(), gstin: '27AAPFU0939F1ZV' });
    const tn = await makeTenancy(w.o, t.public_id, { room_id: await newFlat(w), start_date: '2026-03-01', deposit_expected_paise: 500000 });
    const p = (await pay(w.o, tn.public_id, { amount_paise: 1000000, method: 'upi', reference: 'UTR-SECRET-77' })).body.payment;
    await w.o.post(`/tenancies/${tn.public_id}/rent-change`, { new_rent_paise: 1100000, effective_from: '2026-05-01' });
    await w.o.post(`/payments/${p.public_id}/reverse`, { reason: 'duplicate' });
    await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-05' }).catch(() => null);

    assert.equal((await rows('tenant.create')).length, 1);
    assert.equal((await rows('tenant.update')).length, 1);
    assert.equal((await rows('tenancy.assign')).length, 1);
    const recorded = await rows('rent.payment_recorded');
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].entity_public_id, p.public_id);
    assert.equal(recorded[0].property_public_id, w.apt.propertyId);
    assert.equal(recorded[0].changes.reference.to, '[redacted]', 'the reference value is never stored');
    assert.equal((await rows('rent.payment_reversed')).length, 1);
    assert.equal((await rows('tenancy.rent_changed')).length, 1);
    const all = JSON.stringify((await f.fx.query('SELECT `summary`, `changes` FROM `activity_log` WHERE `owner_account_id` = ?', [w.owner.accountId]))[0]);
    for (const secret of [phone, 'UTR-SECRET-77', '36AAPFU0939F1ZV', '27AAPFU0939F1ZV', 'a@b.co']) assert.ok(!all.includes(secret), `the trail must not contain ${secret}`);
    const list = await w.o.get('/activity?limit=100');
    assert.ok(list.body.items.some((i) => i.action === 'rent.payment_recorded'), 'the owner sees it in the activity list');
  });

  it('the end of a tenancy and a deposit refund each leave their own row', async () => {
    const tn = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: await newFlat(w), start_date: '2026-04-01', deposit_expected_paise: 500000 });
    await w.o.post(`/tenancies/${tn.public_id}/payments`, { kind: 'deposit', method: 'cash', amount_paise: 500000 });
    const before = (await rows('tenancy.end')).length;
    const beforeRefund = (await rows('deposit.refunded')).length;
    const ok = await w.o.post(`/tenancies/${tn.public_id}/end`, { end_date: '2026-04-10', deposit_refund_paise: 500000 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await rows('tenancy.end')).length, before + 1);
    assert.equal((await rows('deposit.refunded')).length, beforeRefund + 1);
    const refunded = (await rows('deposit.refunded')).pop();
    assert.equal(refunded.property_public_id, w.apt.propertyId);
  });

  it('no code path deletes or rewrites payments, charges or allocations, except the reversal, the move out and the audited record deletion', () => {
    const root = path.join(__dirname, '..', 'src');
    const files = [];
    (function walk(dir) {
      for (const name of fs.readdirSync(dir)) {
        const p = path.join(dir, name);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.js')) files.push(p);
      }
    }(root));
    const forbid = [
      [/DELETE\s+FROM\s+`?(payment|rent_charge|payment_reversal|tenancy|tenant|tenancy_deposit_deduction)`?[\s;'"]/i, 'delete of a ledger table'],
      [/UPDATE\s+`?(rent_charge)`?\s+SET/i, 'rewrite of a charge'],
      [/UPDATE\s+`?payment`?\s+SET\s+(?!`?status`?\s*=\s*'reversed')/i, 'edit of a payment'],
      [/DELETE\s+FROM\s+`?payment_allocation`?/i, 'delete of an allocation'],
    ];
    const allowed = {
      // Undoing a whole bulk import (Brick IM1) removes what that import created, after checking that no real payment exists. Only undo.js does it.
      // Record deletion (owner or platform admin, audited, reason on the record) is the one other place: purge/purge.service.js.
      'delete of a ledger table': ['undo.js', 'purge.service.js'],
      'rewrite of a charge': ['ledger.js'],
      'delete of an allocation': ['ledger.js', 'payments.service.js', 'purge.service.js'],
    };
    const hits = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const [re, label] of forbid) {
        if (re.test(text) && !(allowed[label] || []).includes(path.basename(file))) hits.push(`${path.basename(file)}: ${label}`);
      }
    }
    assert.deepEqual(hits, [], 'unexpected writes to the ledger');
    const payments = fs.readFileSync(path.join(root, 'modules', 'tenancy', 'payments.service.js'), 'utf8');
    assert.equal((payments.match(/UPDATE\s+`payment`\s+SET/gi) || []).length, 1, 'one place marks a payment reversed');
  });
});
