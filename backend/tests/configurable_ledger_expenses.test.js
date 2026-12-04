'use strict';

// Configurable charge heads, the Master Sheet (paid toggles, Mark All Paid, previous pending carried forward), the Primary Contact (POC) flag
// and ID proof status, and building expenses with Collected - Expenses = Net Property Profit (also on the monthly statement).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world'); // first: it sets the test environment

let w;
let propertyId;
let heads;
const MAR = '2026-03';

const sheet = (api, month = MAR, pid = propertyId) => api.get(`/rent-sheet?property_id=${pid}&month=${month}`);
const head = (code) => heads.find((h) => h.code === code);
const rowOf = (body, tenancyId) => body.rows.find((r) => r.tenancy_id === tenancyId);

before(async () => {
  clock('2026-03-15');
  w = await buildWorld('Cl');
  propertyId = w.apt.propertyId;
  heads = must(await w.o.get(`/properties/${propertyId}/charge-heads`), 200).body.charge_heads;
});
after(async () => { clock(null); await f.cleanup(); await f.closeAll(); });

describe('charge heads are configurable per property', () => {
  it('seeds Rent, Electricity, Water and Maintenance / WiFi on first use, rent first', () => {
    assert.deepEqual(heads.map((h) => h.code), ['rent', 'electricity', 'water', 'maintenance']);
    assert.equal(head('maintenance').label, 'Maintenance / WiFi');
    assert.equal(head('electricity').billing_mode, 'meter_ocr');
    assert.equal(head('water').billing_mode, 'variable_monthly');
    assert.ok(heads.every((h) => h.is_active));
  });

  it('adds a custom head, renames it, switches it off and on, and sets a default amount', async () => {
    const made = must(await w.o.post(`/properties/${propertyId}/charge-heads`, { label: 'Dustbin', billing_mode: 'fixed_monthly', default_amount_paise: 10000 }));
    assert.equal(made.body.charge_head.code, 'dustbin');
    const id = made.body.charge_head.public_id;
    assert.equal(must(await w.o.patch(`/charge-heads/${id}`, { label: 'Garbage' }), 200).body.charge_head.label, 'Garbage');
    assert.equal(must(await w.o.patch(`/charge-heads/${id}`, { is_active: false }), 200).body.charge_head.is_active, false);
    assert.equal(must(await w.o.patch(`/charge-heads/${id}`, { is_active: true, default_amount_paise: 12000 }), 200).body.charge_head.default_amount_paise, 12000);
    // same name twice, a meter head that is not a utility, and a name with markup are refused
    assert.equal((await w.o.post(`/properties/${propertyId}/charge-heads`, { label: 'garbage' })).status, 409);
    assert.equal((await w.o.post(`/properties/${propertyId}/charge-heads`, { label: 'Lift', billing_mode: 'meter_ocr' })).status, 400);
    assert.equal((await w.o.post(`/properties/${propertyId}/charge-heads`, { label: '<b>x</b>' })).status, 400);
    heads = must(await w.o.get(`/properties/${propertyId}/charge-heads`), 200).body.charge_heads;
  });

  it('Rent can be renamed but never switched off or turned into something else', async () => {
    const rent = head('rent').public_id;
    assert.equal((await w.o.patch(`/charge-heads/${rent}`, { is_active: false })).status, 409);
    assert.equal((await w.o.patch(`/charge-heads/${rent}`, { billing_mode: 'variable_monthly' })).status, 409);
    assert.equal((await w.o.patch(`/charge-heads/${rent}`, { default_amount_paise: 5 })).status, 409);
  });

  it('only the owner configures columns, and another account cannot see them', async () => {
    assert.equal((await w.s.get(`/properties/${propertyId}/charge-heads`)).status, 403);
    assert.equal((await w.s.post(`/properties/${propertyId}/charge-heads`, { label: 'X' })).status, 403);
    const other = await f.createAccount({ name: 'Other Co' });
    const oo = call(f.tokenFor(other));
    assert.equal((await oo.get(`/properties/${propertyId}/charge-heads`)).status, 404);
    assert.equal((await oo.patch(`/charge-heads/${head('water').public_id}`, { label: 'Mine' })).status, 404);
    assert.equal((await oo.get(`/rent-sheet?property_id=${propertyId}&month=${MAR}`)).status, 404);
  });
});

describe('Master Sheet: dynamic columns, partial payments, Mark All Paid', () => {
  let t1; let t2; let tn1; let tn2;
  before(async () => {
    t1 = await makeTenant(w.o);
    t2 = await makeTenant(w.o);
    tn1 = await makeTenancy(w.o, t1.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    tn2 = await makeTenancy(w.o, t2.public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-01' });
  });

  it('shows only the active heads, plus Prev Pending, Total and Balance Due', async () => {
    const body = must(await sheet(w.o), 200).body;
    assert.deepEqual(body.columns.map((c) => c.code), ['rent', 'electricity', 'water', 'maintenance', 'dustbin']);
    const row = rowOf(body, tn1.public_id);
    assert.equal(row.cells[head('rent').public_id].amount_paise, 1800000);
    assert.equal(row.prev_pending_paise, 0);
    assert.equal(row.total_paise, 1800000);
    assert.equal(row.balance_due_paise, 1800000);
    // switch a head off: its column goes, the totals still add up
    await w.o.patch(`/charge-heads/${head('dustbin').public_id}`, { is_active: false });
    const slim = must(await sheet(w.o), 200).body;
    assert.deepEqual(slim.columns.map((c) => c.code), ['rent', 'electricity', 'water', 'maintenance']);
    await w.o.patch(`/charge-heads/${head('dustbin').public_id}`, { is_active: true });
  });

  it('a per-unit default bills the unit every month, a variable head takes a typed amount', async () => {
    const maint = head('maintenance').public_id;
    must(await w.o.put(`/charge-heads/${maint}/unit-default`, { tenancy_id: tn1.public_id, amount_paise: 25000 }), 200);
    must(await w.s.post('/rent-sheet/entry', { tenancy_id: tn1.public_id, month: MAR, head_id: head('water').public_id, amount_paise: 40000 }), 200);
    const body = must(await sheet(w.o), 200).body;
    const row = rowOf(body, tn1.public_id);
    assert.equal(row.cells[maint].amount_paise, 25000);
    assert.equal(row.cells[head('water').public_id].amount_paise, 40000);
    assert.equal(row.total_paise, 1800000 + 25000 + 40000);
    // the other unit has neither
    assert.equal(rowOf(body, tn2.public_id).cells[maint].amount_paise, 0);
    const defaults = must(await w.o.get(`/charge-heads/${maint}/unit-defaults`), 200).body.units;
    assert.equal(defaults.find((u) => u.tenancy_id === tn1.public_id).amount_paise, 25000);
    // rent and meter columns are not typed in on the sheet, an amount can not go below what is paid
    assert.equal((await w.o.post('/rent-sheet/entry', { tenancy_id: tn1.public_id, month: MAR, head_id: head('rent').public_id, amount_paise: 1 })).status, 409);
    assert.equal((await w.o.post('/rent-sheet/entry', { tenancy_id: tn1.public_id, month: MAR, head_id: head('electricity').public_id, amount_paise: 1 })).status, 409);
    assert.equal((await w.o.put(`/charge-heads/${head('rent').public_id}/unit-default`, { tenancy_id: tn1.public_id, amount_paise: 1 })).status, 409);
  });

  it('a normal part payment shows as Part paid, and the Paid pill settles only that column', async () => {
    // Rs 5,000 through the ordinary payment screen goes to the oldest charge: the rent
    must(await w.o.post(`/tenancies/${tn1.public_id}/payments`, { kind: 'rent', method: 'cash', amount_paise: 500000 }));
    let cell = rowOf(must(await sheet(w.o), 200).body, tn1.public_id).cells[head('rent').public_id];
    assert.equal(cell.status, 'partial');
    assert.equal(cell.paid_paise, 500000);
    assert.equal(cell.outstanding_paise, 1300000);

    // Water paid on its own: rent stays part paid
    const paidWater = must(await w.s.post('/rent-sheet/mark-paid', { tenancy_id: tn1.public_id, month: MAR, head_id: head('water').public_id, method: 'upi' }));
    assert.equal(paidWater.body.payment.amount_paise, 40000);
    assert.ok(paidWater.body.payment.receipt_no > 0);
    let row = rowOf(must(await sheet(w.o), 200).body, tn1.public_id);
    assert.equal(row.cells[head('water').public_id].status, 'paid');
    assert.equal(row.cells[head('rent').public_id].status, 'partial');
    assert.equal(row.cells[head('maintenance').public_id].status, 'due');
    assert.equal(row.balance_due_paise, 1300000 + 25000);

    // paying a column that has nothing unpaid is a clear 409, not a zero payment
    assert.equal((await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn1.public_id, month: MAR, head_id: head('water').public_id })).status, 409);

    // Rent pill pays the remaining Rs 13,000 only
    const paidRent = must(await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn1.public_id, month: MAR, head_id: head('rent').public_id }));
    assert.equal(paidRent.body.payment.amount_paise, 1300000);
    row = rowOf(must(await sheet(w.o), 200).body, tn1.public_id);
    assert.equal(row.cells[head('rent').public_id].status, 'paid');
    assert.equal(row.balance_due_paise, 25000);
  });

  it('Mark All Paid settles the whole combined bill with one payment and one receipt', async () => {
    const before = must(await w.o.get(`/payments?tenancy_id=${tn1.public_id}`), 200).body.payments.length;
    const res = must(await w.s.post('/rent-sheet/mark-paid', { tenancy_id: tn1.public_id, month: MAR, head_id: 'all' }));
    assert.equal(res.body.payment.amount_paise, 25000);
    assert.equal(must(await w.o.get(`/payments?tenancy_id=${tn1.public_id}`), 200).body.payments.length, before + 1);
    const row = rowOf(must(await sheet(w.o), 200).body, tn1.public_id);
    assert.equal(row.balance_due_paise, 0);
    assert.ok(Object.values(row.cells).every((c) => c.status === 'paid' || c.status === 'none'));
    // the tenancy's own ledger agrees: nothing due
    const detail = must(await w.o.get(`/tenancies/${tn1.public_id}`), 200).body.tenancy;
    assert.equal(detail.ledger.overdue_paise + detail.ledger.pending_paise, 0);
    assert.equal((await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn1.public_id, month: MAR, head_id: 'all' })).status, 409);
  });

  it('the itemised rows follow the real ledger', async () => {
    const [rows] = await f.fx.query(
      `SELECT h.code, i.amount_paise, i.is_paid, i.paid_at FROM unit_monthly_charge_item i
         JOIN property_charge_head h ON h.id = i.charge_head_id JOIN tenancy t ON t.id = i.tenancy_id
        WHERE t.public_id = ? AND i.month_key = ?`, [tn1.public_id, MAR]);
    const by = Object.fromEntries(rows.map((r) => [r.code, r]));
    assert.equal(Number(by.rent.amount_paise), 1800000);
    assert.equal(Number(by.rent.is_paid), 1);
    assert.ok(by.rent.paid_at);
    assert.equal(Number(by.water.is_paid), 1);
    assert.equal(Number(by.maintenance.is_paid), 1);
  });

  it('the top bar totals billed, collected and pending, and the trend and average are there', async () => {
    const body = must(await sheet(w.o), 200).body;
    const sum = (k) => body.rows.reduce((s, r) => s + Object.values(r.cells).reduce((x, c) => x + c[k], 0), 0);
    assert.equal(body.totals.billed_paise, sum('amount_paise'));
    assert.equal(body.totals.collected_paise, sum('paid_paise'));
    assert.equal(body.totals.pending_paise, body.totals.billed_paise - body.totals.collected_paise);
    assert.equal(body.totals.pending_paise, 1500000, 'the other flat still owes its rent');
    assert.equal(body.trend.months.length, 6);
    assert.equal(body.trend.months[5].month, MAR);
    assert.equal(body.trend.months[5].billed_paise, body.totals.billed_paise);
    assert.ok(body.trend.average_billed_paise > 0);
  });

  it('taking a Paid pill back reverses the sheet payment (owner only), and leaves a payment from elsewhere alone', async () => {
    const pill = must(await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn2.public_id, month: MAR, head_id: head('rent').public_id }));
    assert.equal((await w.s.post('/rent-sheet/mark-unpaid', { tenancy_id: tn2.public_id, month: MAR, head_id: head('rent').public_id })).status, 403);
    const undone = must(await w.o.post('/rent-sheet/mark-unpaid', { tenancy_id: tn2.public_id, month: MAR, head_id: head('rent').public_id }), 200);
    assert.deepEqual(undone.body.reversed_receipts, [pill.body.payment.receipt_no]);
    assert.equal(rowOf(must(await sheet(w.o), 200).body, tn2.public_id).cells[head('rent').public_id].status, 'due');
    // tn1's rent was part paid through the ordinary payment screen: not touched
    const refused = await w.o.post('/rent-sheet/mark-unpaid', { tenancy_id: tn1.public_id, month: MAR, head_id: head('rent').public_id });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /Reverse that receipt/);
  });

  it('a future month cannot be marked paid, a bad month or method is a 400', async () => {
    assert.equal((await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn2.public_id, month: '2026-09', head_id: 'all' })).status, 400);
    assert.equal((await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn2.public_id, month: 'March', head_id: 'all' })).status, 400);
    assert.equal((await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn2.public_id, month: MAR, head_id: 'all', method: 'bitcoin' })).status, 400);
    assert.equal((await w.o.get(`/rent-sheet?property_id=all&month=${MAR}`)).status, 400);
  });
});

describe('previous pending is carried forward', () => {
  let tn;
  before(async () => {
    const extra = must(await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: '303', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1000000, capacity: 2 }));
    const t = await makeTenant(w.o);
    tn = await makeTenancy(w.o, t.public_id, { room_id: extra.body.room.public_id, start_date: '2026-02-01' });
  });

  it('February unpaid shows as Prev Pending in March, and a column pill leaves it standing', async () => {
    const row = rowOf(must(await sheet(w.o), 200).body, tn.public_id);
    assert.equal(row.prev_pending_paise, 1000000);
    assert.equal(row.cells[head('rent').public_id].amount_paise, 1000000);
    assert.equal(row.total_paise, 2000000);
    assert.equal(row.balance_due_paise, 2000000);

    must(await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn.public_id, month: MAR, head_id: head('rent').public_id }));
    const after = rowOf(must(await sheet(w.o), 200).body, tn.public_id);
    // the pill is for March rent: the payment is allocated to March only, February is still owed
    assert.equal(after.cells[head('rent').public_id].status, 'paid');
    assert.equal(after.prev_pending_paise, 1000000);
    assert.equal(after.balance_due_paise, 1000000);
    // February's own sheet shows it as due, not carried
    const feb = rowOf(must(await sheet(w.o, '2026-02'), 200).body, tn.public_id);
    assert.equal(feb.cells[head('rent').public_id].status, 'due');
    assert.equal(feb.prev_pending_paise, 0);
  });

  it('Mark All Paid on March also settles February, oldest first, with one receipt', async () => {
    const res = must(await w.o.post('/rent-sheet/mark-paid', { tenancy_id: tn.public_id, month: MAR, head_id: 'all' }));
    assert.equal(res.body.payment.amount_paise, 1000000);
    assert.equal(res.body.paid[0].period_start, '2026-02-01');
    const row = rowOf(must(await sheet(w.o), 200).body, tn.public_id);
    assert.equal(row.prev_pending_paise, 0);
    assert.equal(row.balance_due_paise, 0);
  });
});

describe('Primary Contact (POC) and ID proof status', () => {
  it('a tenant starts not POC with ID pending, and both can be set on create and edit', async () => {
    const plain = await makeTenant(w.o);
    assert.equal(plain.is_primary_contact, false);
    assert.equal(plain.id_proof_status, 'pending');
    const guardian = must(await w.o.post('/tenants', { name: 'Guardian Parent', phone: f.randomPhone(), is_primary_contact: true, id_proof_status: 'uploaded' })).body.tenant;
    assert.equal(guardian.is_primary_contact, true);
    assert.equal(guardian.id_proof_status, 'uploaded');
    const verified = must(await w.s.patch(`/tenants/${guardian.public_id}`, { id_proof_status: 'verified' }), 200).body.tenant;
    assert.equal(verified.id_proof_status, 'verified');
    assert.equal((await w.o.patch(`/tenants/${guardian.public_id}`, { id_proof_status: 'approved' })).status, 400);
    assert.equal((await w.o.patch(`/tenants/${guardian.public_id}`, { is_primary_contact: 'yes' })).status, 400);
    const listed = must(await w.o.get('/tenants'), 200).body.tenants.find((t) => t.public_id === guardian.public_id);
    assert.equal(listed.is_primary_contact, true);
    assert.equal(listed.id_proof_status, 'verified');
  });

  it('the Master Sheet row carries the POC flag and the ID state', async () => {
    const t = must(await w.o.post('/tenants', { name: 'Poc Tenant', phone: f.randomPhone(), is_primary_contact: true })).body.tenant;
    const extra = must(await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: '304', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 500000, capacity: 2 }));
    const tn = await makeTenancy(w.o, t.public_id, { room_id: extra.body.room.public_id, start_date: '2026-03-01' });
    const row = rowOf(must(await sheet(w.o), 200).body, tn.public_id);
    assert.deepEqual({ poc: row.tenant.is_primary_contact, id: row.tenant.id_proof_status }, { poc: true, id: 'pending' });
  });

  it('the onboarding form can ask for both, and a person can only say pending or ready, never verified', async () => {
    const cat = must(await w.o.get('/onboarding-forms/catalog'), 200).body;
    const poc = cat.fields.find((x) => x.key === 'primary_contact');
    const idStatus = cat.fields.find((x) => x.key === 'id_proof_status');
    assert.ok(poc && idStatus);
    assert.deepEqual(idStatus.options.map((o) => o.value), ['pending', 'uploaded']);
  });
});

describe('building expenses and net property profit', () => {
  let cat; let bill;
  before(async () => {
    // a clean month: payments of April only (the clock stays on March, so use the statement month of March)
    cat = must(await w.o.get('/expense-categories'), 200).body.categories;
  });

  it('seeds categories and lets the owner add one, and saves a recurring meter account', async () => {
    assert.ok(cat.find((c) => c.name === 'Electricity') && cat.find((c) => c.name === 'Staff salary'));
    const own = must(await w.o.post('/expense-categories', { name: 'Lift AMC' })).body.category;
    assert.equal(own.name, 'Lift AMC');
    assert.equal((await w.o.post('/expense-categories', { name: 'Lift AMC' })).status, 409);
    bill = must(await w.o.post('/recurring-bills', {
      property_id: propertyId, category_id: cat.find((c) => c.name === 'Electricity').public_id, label: 'USC 4421, 2nd floor', account_ref: 'USC-4421', floor_label: '2nd', supplier: 'TGSPDCL', default_amount_paise: 800000,
    })).body.recurring_bill;
    assert.equal(bill.account_ref, 'USC-4421');
    assert.equal(must(await w.o.get(`/recurring-bills?property_id=${propertyId}`), 200).body.recurring_bills.length, 1);
  });

  it('logging a saved bill takes the amount, category and supplier from it', async () => {
    const res = must(await w.o.post('/expenses', { property_id: propertyId, recurring_bill_id: bill.public_id, month: MAR })).body.expense;
    assert.equal(res.amount_paise, 800000);
    assert.equal(res.category.name, 'Electricity');
    assert.equal(res.vendor, 'TGSPDCL');
    assert.equal(res.recurring_bill.label, 'USC 4421, 2nd floor');
    must(await w.o.post('/expenses', { property_id: propertyId, category_id: cat.find((c) => c.name === 'Staff salary').public_id, month: MAR, amount_paise: 1200000, note: 'Watchman' }));
    assert.equal((await w.o.post('/expenses', { property_id: propertyId, category_id: cat[0].public_id, month: MAR, amount_paise: 0 })).status, 400);
    assert.equal((await w.o.post('/expenses', { property_id: propertyId, category_id: cat[0].public_id, month: 'soon', amount_paise: 5 })).status, 400);
  });

  it('Total Collected - Building Expenses = Net Property Profit, with the category breakdown and the average', async () => {
    const s = must(await w.o.get(`/expenses/summary?property_id=${propertyId}&month=${MAR}`), 200).body;
    const [[row]] = await f.fx.query(
      "SELECT CAST(COALESCE(SUM(CASE WHEN kind = 'rent' THEN amount_paise WHEN kind = 'rent_refund' THEN -amount_paise ELSE 0 END), 0) AS SIGNED) AS v FROM payment WHERE owner_account_id = ? AND property_id = (SELECT id FROM property WHERE public_id = ?) AND status = 'recorded' AND paid_on BETWEEN '2026-03-01' AND '2026-03-31'",
      [w.owner.accountId, propertyId]);
    assert.ok(s.total_collected_paise > 0);
    assert.equal(s.total_collected_paise, Number(row.v));
    assert.equal(s.building_expenses_paise, 2000000);
    assert.equal(s.net_property_profit_paise, s.total_collected_paise - 2000000);
    assert.deepEqual(s.by_category.map((c) => [c.category, c.amount_paise]), [['Staff salary', 1200000], ['Electricity', 800000]]);
    assert.equal(s.trend.length, 6);
    assert.equal(s.monthly_average.months_counted, 1);
    assert.equal(s.monthly_average.net_profit_paise, s.net_property_profit_paise);
  });

  it('a reversed payment lowers Collected, and the profit follows', async () => {
    const before = must(await w.o.get(`/expenses/summary?property_id=${propertyId}&month=${MAR}`), 200).body;
    const list = must(await w.o.get(`/payments?property_id=${propertyId}&limit=100`), 200).body.payments.filter((p) => p.status === 'recorded');
    const victim = list[0];
    must(await w.o.post(`/payments/${victim.public_id}/reverse`, { reason: 'Entered twice by mistake' }), 200);
    const after = must(await w.o.get(`/expenses/summary?property_id=${propertyId}&month=${MAR}`), 200).body;
    assert.equal(after.total_collected_paise, before.total_collected_paise - victim.amount_paise);
    assert.equal(after.net_property_profit_paise, after.total_collected_paise - after.building_expenses_paise);
  });

  it('edits and deletes an expense, and the owner alone sees any of it', async () => {
    const [e] = must(await w.o.get(`/expenses?property_id=${propertyId}&month=${MAR}`), 200).body.expenses;
    assert.equal(must(await w.o.patch(`/expenses/${e.public_id}`, { amount_paise: 900000 }), 200).body.expense.amount_paise, 900000);
    for (const [method, path] of [['get', '/expenses'], ['get', '/expenses/summary'], ['get', '/expense-categories'], ['get', '/recurring-bills']]) {
      assert.equal((await w.s[method](path)).status, 403, `${path} must refuse staff`);
    }
    assert.equal((await w.s.del(`/expenses/${e.public_id}`)).status, 403);
    must(await w.o.del(`/expenses/${e.public_id}`), 200);
    const other = await f.createAccount({ name: 'Third Co' });
    const oo = call(f.tokenFor(other));
    assert.equal((await oo.patch(`/expenses/${e.public_id}`, { note: 'x' })).status, 404);
    assert.equal((await oo.get(`/expenses/summary?property_id=${propertyId}`)).status, 404);
  });

  it('the monthly statement takes the building expenses off and lists them by category', async () => {
    const st = must(await w.o.get(`/reports/monthly-statement?month=${MAR}&propertyId=${propertyId}`), 200).body;
    const t = st.totals;
    assert.equal(t.maintenance_expenses_paise, 800000, 'the newest expense (the salary) was deleted above, the electricity bill is left');
    assert.equal(t.net_property_profit_paise, t.rent_collected_paise + t.utility_recovered_paise - t.maintenance_expenses_paise);
    assert.deepEqual(st.expense_breakdown, [{ category: 'Electricity', amount_paise: 800000 }]);
    assert.equal(st.monthly_average.expenses_paise, 800000);
    const pdf = await f.http().get(`${API}/reports/monthly-statement?month=${MAR}&format=pdf`).set(f.auth(w.ownerToken)).buffer().parse((res, cb) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.body.slice(0, 4).toString(), '%PDF');
  });
});
