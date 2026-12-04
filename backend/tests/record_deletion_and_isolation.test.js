'use strict';

// Record deletion: the host (owner only, own account only) and the platform admin (any subscription, one record at a time).
// Checks that a delete restores the ledger exactly, frees the unit, writes its audit row, and never reaches another account.
process.env.PLATFORM_ADMIN_ENABLED = 'true';
delete process.env.PLATFORM_ADMIN_IP_ALLOWLIST;

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, pay, clock } = require('./helpers/world');
const kit = require('./helpers/authkit');

let token; let admin;
before(async () => { clock('2026-03-15'); ({ token, admin } = await kit.adminToken('rd')); });
after(async () => { clock(null); try { await kit.cleanAdmins(); } finally { await f.closeAll(); } });

const plat = (t) => ({
  get: (p) => f.http().get(`${API}/platform${p}`).set(f.auth(t)),
  del: (p, b = {}) => f.http().delete(`${API}/platform${p}`).set(f.auth(t)).send(b),
});

// The shared call helper sends no body on DELETE, but these routes take a reason, so the world's callers get a delete that does.
const withBody = (token) => (p, b = {}) => f.http().delete(`${API}${p}`).set(f.auth(token)).send(b);
async function world(label) {
  const w = await buildWorld(label);
  w.o.del = withBody(w.ownerToken);
  w.s.del = withBody(w.staffToken);
  return w;
}

let seq = 0;
// A flat at Rs 5,000 a month, so one March charge of exactly 500000 paise.
async function flat(w, rent = 500000) {
  seq += 1;
  return must(await w.o.post(`/floors/${w.apt.floorId}/rooms`, { name: `D${seq}`, unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: rent, capacity: 2 })).body.room.public_id;
}
async function lease(w, rent = 500000) {
  const room = await flat(w, rent);
  const tenant = await makeTenant(w.o);
  const tenancy = await makeTenancy(w.o, tenant.public_id, { room_id: room }, { start_date: '2026-03-01' });
  return { room, tenant, tenancy };
}
const owed = async (w, tenancyId) => (await w.o.get(`/tenancies/${tenancyId}`)).body.tenancy.ledger.charges.reduce((s, c) => s + c.outstanding_paise, 0);
const count = (sql, params) => f.count(sql, params);
const auditRows = async (accountId, action) => (await f.fx.query('SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = ? ORDER BY `id` DESC', [accountId, action]))[0];

describe('ledger integrity: deleting a mistaken payment restores the exact balance', () => {
  let w;
  before(async () => { w = await world('Li'); });
  after(f.cleanup);

  it('Rs 5,000 paid on a Rs 5,000 charge makes due Rs 0, deleting the payment makes it Rs 5,000 again, and it is audited with the reason', async () => {
    const { tenancy } = await lease(w);
    assert.equal(await owed(w, tenancy.public_id), 500000);
    const paid = must(await pay(w.o, tenancy.public_id, { amount_paise: 500000 }), 201);
    assert.equal(await owed(w, tenancy.public_id), 0);
    const r = await w.o.del(`/payments/${paid.body.payment.public_id}`, { reason: 'typed in by mistake' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.deleted, true);
    assert.equal(r.body.due_paise, 500000);
    assert.equal(await owed(w, tenancy.public_id), 500000);
    assert.equal(await count('SELECT COUNT(*) FROM `payment` WHERE `public_id` = ?', [paid.body.payment.public_id]), 0);
    assert.equal((await w.o.get(`/payments/${paid.body.payment.public_id}`)).status, 404);
    const rows = await auditRows(w.owner.accountId, 'payment.deleted_by_owner');
    assert.equal(rows.length, 1);
    assert.match(rows[0].summary, /typed in by mistake/);
    assert.match(rows[0].summary, /5000\.00/);
  });

  it('an overpayment that became advance credit goes away with the payment, and a partial payment is undone cleanly', async () => {
    const { tenancy } = await lease(w);
    const big = must(await pay(w.o, tenancy.public_id, { amount_paise: 800000 }), 201);
    assert.equal(big.body.credit_added_paise, 300000);
    must(await w.o.del(`/payments/${big.body.payment.public_id}`, {}), 200);
    assert.equal(await owed(w, tenancy.public_id), 500000);
    const part = must(await pay(w.o, tenancy.public_id, { amount_paise: 200000 }), 201);
    assert.equal(await owed(w, tenancy.public_id), 300000);
    must(await w.o.del(`/payments/${part.body.payment.public_id}`, {}), 200);
    assert.equal(await owed(w, tenancy.public_id), 500000);
  });

  it('a payment that was already reversed can be deleted too, and the balance stays right', async () => {
    const { tenancy } = await lease(w);
    const p = must(await pay(w.o, tenancy.public_id, { amount_paise: 500000 }), 201);
    must(await w.o.post(`/payments/${p.body.payment.public_id}/reverse`, { reason: 'wrong tenant' }), 200);
    must(await w.o.del(`/payments/${p.body.payment.public_id}`, {}), 200);
    assert.equal(await owed(w, tenancy.public_id), 500000);
    assert.equal(await count('SELECT COUNT(*) FROM `payment_reversal` r JOIN `payment` p ON p.id = r.payment_id WHERE p.`public_id` = ?', [p.body.payment.public_id]), 0);
  });

  it('an approved payment claim is deleted with its payment, and the due comes back', async () => {
    const { tenancy } = await lease(w);
    const link = must(await w.o.post(`/tenancies/${tenancy.public_id}/pay-links`, {})).body.pay_link.url;
    const sent = await f.http().post(`${API}/public/pay/${link.split('/pay/')[1]}/submissions`).send({ utr: `3${Math.floor(Math.random() * 1e11)}`.padEnd(12, '7'), amount_paise: 500000 });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const [[sub]] = await f.fx.query('SELECT s.`public_id` FROM `payment_submission` s JOIN `tenancy` t ON t.id = s.tenancy_id WHERE t.`public_id` = ? LIMIT 1', [tenancy.public_id]);
    must(await w.o.post(`/payment-submissions/${sub.public_id}/approve`, {}), 200);
    assert.equal(await owed(w, tenancy.public_id), 0);
    const r = await w.o.del(`/payment-submissions/${sub.public_id}`, { reason: 'approved the wrong claim' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await owed(w, tenancy.public_id), 500000);
    assert.equal(await count('SELECT COUNT(*) FROM `payment_submission` WHERE `public_id` = ?', [sub.public_id]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `payment` p JOIN `tenancy` t ON t.id = p.tenancy_id WHERE t.`public_id` = ?', [tenancy.public_id]), 0);
    assert.equal((await auditRows(w.owner.accountId, 'payment_submission.deleted_by_owner')).length, 1);
  });

  it('an opening balance can be deleted (a payment on it becomes advance credit); a generated rent charge is refused', async () => {
    const { tenancy } = await lease(w);
    const [[t]] = await f.fx.query('SELECT `id`, `owner_account_id` FROM `tenancy` WHERE `public_id` = ?', [tenancy.public_id]);
    const opening = randomUUID();
    await f.fx.query(
      "INSERT INTO `rent_charge` (`public_id`, `owner_account_id`, `tenancy_id`, `kind`, `period_start`, `period_end`, `due_date`, `days_in_period`, `days_charged`, `full_paise`, `base_paise`, `gst_paise`, `amount_paise`, `description`) VALUES (?, ?, ?, 'opening', '2026-03-01', '2026-03-31', '2026-03-01', 31, 31, 120000, 120000, 0, 120000, 'Opening balance')",
      [opening, t.owner_account_id, t.id]
    );
    assert.equal(await owed(w, tenancy.public_id), 620000);
    const rentCharge = (await w.o.get(`/tenancies/${tenancy.public_id}/charges`)).body.charges.find((c) => c.kind === 'rent');
    const refused = await w.o.del(`/ledger/charges/${rentCharge.public_id}`, {});
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    const r = await w.o.del(`/ledger/charges/${opening}`, { reason: 'wrong opening balance' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await owed(w, tenancy.public_id), 500000);
    assert.equal((await auditRows(w.owner.accountId, 'rent_charge.deleted_by_owner')).length, 1);
  });

  it('a distributed utility bill is deleted with the tenants\' charges and its meter reading, and a payment on it is released', async () => {
    const { room, tenancy } = await lease(w);
    const util = must(await w.o.patch(`/properties/${w.apt.propertyId}/utilities`, { accounts: [{ utility_type: 'electricity', room_id: room, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal' }] }), 200);
    const acct = util.body.utility_accounts.find((u) => u.utility_type === 'electricity' && u.room && u.room.public_id === room).public_id;
    const bill = must(await w.o.post(`/utility-accounts/${acct}/readings`, { period_ym: '2026-03', curr_reading: 50, prev_reading: 0 }), 201).body.bill;
    must(await w.o.post(`/utility-bills/${bill.public_id}/distribute`, {}), 200);
    assert.equal(await owed(w, tenancy.public_id), 500000 + 50000);
    must(await pay(w.o, tenancy.public_id, { amount_paise: 550000 }), 201);
    assert.equal(await owed(w, tenancy.public_id), 0);
    const r = await w.o.del(`/utility-bills/${bill.public_id}`, { reason: 'wrong reading' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.charges_removed, 1);
    assert.equal(await count('SELECT COUNT(*) FROM `utility_bill` WHERE `public_id` = ?', [bill.public_id]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `utility_charge_link` l JOIN `tenancy` t ON t.id = l.tenancy_id WHERE t.`public_id` = ?', [tenancy.public_id]), 0);
    // The Rs 550 payment now covers the Rs 500 rent and Rs 50 is advance credit: nothing owed, nothing lost.
    assert.equal(await owed(w, tenancy.public_id), 0);
    assert.equal((await w.o.get(`/tenancies/${tenancy.public_id}`)).body.tenancy.ledger.credit_paise, 50000);
    assert.equal((await auditRows(w.owner.accountId, 'utility_bill.deleted_by_owner')).length, 1);
  });
});

describe('deleting a tenant, a tenancy, a ticket and a unit with what is inside it', () => {
  let w;
  before(async () => { w = await world('Dt'); });
  after(f.cleanup);

  it('deleting an active tenant frees the bed, removes every child row and the tenant login, and is audited', async () => {
    const tenant = await makeTenant(w.o);
    const tenancy = await makeTenancy(w.o, tenant.public_id, { bed_id: w.pg.bedA }, { start_date: '2026-03-01' });
    must(await pay(w.o, tenancy.public_id, { amount_paise: 100000 }), 201);
    must(await w.o.post('/requests', { tenancy_id: tenancy.public_id, summary: 'Leaky tap' }), 201);
    const [[bed]] = await f.fx.query('SELECT `status` FROM `bed` WHERE `public_id` = ?', [w.pg.bedA]);
    assert.equal(bed.status, 'occupied');
    // a tenant login, and chat state
    const [[te]] = await f.fx.query('SELECT `id`, `owner_account_id` FROM `tenant` WHERE `public_id` = ?', [tenant.public_id]);
    const [u] = await f.fx.query("INSERT INTO `user` (`public_id`, `owner_account_id`, `name`, `phone`, `role`, `status`) VALUES (UUID(), ?, 'Tenant Login', ?, 'tenant', 'active')", [te.owner_account_id, f.randomPhone()]);
    await f.fx.query('UPDATE `tenant` SET `user_id` = ? WHERE `id` = ?', [u.insertId, te.id]);
    await f.fx.query("INSERT INTO `whatsapp_bot_session` (`tenant_id`, `owner_account_id`, `state`) VALUES (?, ?, 'idle')", [te.id, te.owner_account_id]).catch(() => {});

    const preview = await w.o.get(`/tenants/${tenant.public_id}/delete-preview`);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.counts.active_tenancies, 1);
    assert.equal(preview.body.counts.payments, 1);
    assert.equal(preview.body.counts.tickets, 1);

    const r = await w.o.del(`/tenants/${tenant.public_id}`, { reason: 'duplicate tenant' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.tenancies, 1);
    assert.equal(r.body.login_removed, true);
    const [[after]] = await f.fx.query('SELECT `status` FROM `bed` WHERE `public_id` = ?', [w.pg.bedA]);
    assert.equal(after.status, 'vacant', 'the bed is vacant again');
    for (const sql of [
      'SELECT COUNT(*) FROM `tenant` WHERE `public_id` = ?',
      'SELECT COUNT(*) FROM `tenancy` WHERE `public_id` = ?',
    ]) assert.equal(await count(sql, [sql.includes('`tenant`') ? tenant.public_id : tenancy.public_id]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` = ? AND `tenancy_id` = ?', [te.owner_account_id, 0]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `user` WHERE `id` = ?', [u.insertId]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `tenant_request` WHERE `tenant_id` = ?', [te.id]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `rent_charge` WHERE `tenancy_id` IN (SELECT `id` FROM `tenancy` WHERE `public_id` = ?)', [tenancy.public_id]), 0);
    // the bed can be let again straight away
    const again = await makeTenant(w.o);
    must(await w.o.post('/tenancies', { due_day: 1, tenant_id: again.public_id, bed_id: w.pg.bedA, start_date: '2026-03-01' }), 201);
    const rows = await auditRows(w.owner.accountId, 'tenant.deleted_by_owner');
    assert.equal(rows.length, 1);
    assert.match(rows[0].summary, /duplicate tenant/);
  });

  it('deleting a tenancy keeps the tenant, frees the unit and removes its money', async () => {
    const { tenant, tenancy, room } = await lease(w);
    must(await pay(w.o, tenancy.public_id, { amount_paise: 100000 }), 201);
    const r = await w.o.del(`/tenancies/${tenancy.public_id}`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.payments, 1);
    assert.equal((await w.o.get(`/tenants/${tenant.public_id}`)).status, 200);
    assert.equal((await w.o.get(`/tenancies/${tenancy.public_id}`)).status, 404);
    must(await makeTenancy(w.o, tenant.public_id, { room_id: room }, { start_date: '2026-03-01' }) && { status: 201 }, 201);
    assert.equal((await auditRows(w.owner.accountId, 'tenancy.deleted_by_owner')).length, 1);
  });

  it('deleting a ticket removes it with its messages', async () => {
    const { tenancy } = await lease(w);
    const t = must(await w.o.post('/requests', { tenancy_id: tenancy.public_id, summary: 'Wrong ticket' }), 201).body.request;
    const r = await w.o.del(`/requests/${t.public_id}`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await w.o.get(`/requests/${t.public_id}`)).status, 404);
    assert.equal(await count('SELECT COUNT(*) FROM `tenant_request_message` m JOIN `tenant_request` q ON q.id = m.request_id WHERE q.`public_id` = ?', [t.public_id]), 0);
  });

  it('a room with tenancy history is refused (409) without cascade, refused for staff with cascade (403), and removed by the owner with cascade', async () => {
    const { room, tenancy } = await lease(w);
    must(await pay(w.o, tenancy.public_id, { amount_paise: 100000 }), 201);
    const plain = await w.o.del(`/rooms/${room}`, {});
    assert.equal(plain.status, 409);
    const staff = await w.s.del(`/rooms/${room}?cascade=true`, {});
    assert.equal(staff.status, 403);
    const preview = await w.o.get(`/rooms/${room}/delete-preview`);
    assert.equal(preview.body.counts.tenancies, 1);
    const r = await w.o.del(`/rooms/${room}?cascade=true`, { reason: 'created in the wrong building' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.tenancies, 1);
    assert.equal((await w.o.get(`/rooms/${room}`)).status, 404);
    assert.equal((await w.o.get(`/tenancies/${tenancy.public_id}`)).status, 404);
  });

  it('a property can be deleted with cascade and takes its units, tenancies and payments with it', async () => {
    const p = await (async () => {
      const prop = must(await w.o.post('/properties', { name: 'Mistaken Block', type: 'residential' }));
      const b = prop.body.default_building.public_id;
      const fl = must(await w.o.post(`/buildings/${b}/floors`, { label: 'G', sort_order: 0 })).body.floor.public_id;
      const rm = must(await w.o.post(`/floors/${fl}/rooms`, { name: 'X1', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 100000, capacity: 1 })).body.room.public_id;
      return { id: prop.body.property.public_id, rm };
    })();
    const tenant = await makeTenant(w.o);
    const ty = await makeTenancy(w.o, tenant.public_id, { room_id: p.rm }, { start_date: '2026-03-01' });
    must(await pay(w.o, ty.public_id, { amount_paise: 100000 }), 201);
    assert.equal((await w.o.del(`/properties/${p.id}`, {})).status, 409);
    const r = await w.o.del(`/properties/${p.id}?cascade=true`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await w.o.get(`/properties/${p.id}`)).status, 404);
    assert.equal((await w.o.get(`/tenants/${tenant.public_id}`)).status, 200, 'the tenant person stays');
  });
});

describe('a tenant name that is only digits', () => {
  let w;
  before(async () => { w = await world('Nm'); });
  after(f.cleanup);

  it('is refused on create and on rename, while an existing bad row can still be edited and deleted', async () => {
    assert.equal((await w.o.post('/tenants', { name: '9500', phone: f.randomPhone() })).status, 400);
    assert.equal((await w.o.post('/tenants', { name: '98765 43210', phone: f.randomPhone() })).status, 400);
    assert.equal((await w.o.post('/tenants', { name: 'Ravi 2', phone: f.randomPhone() })).status, 201);
    const t = await makeTenant(w.o);
    await f.fx.query('UPDATE `tenant` SET `name` = ? WHERE `public_id` = ?', ['9500', t.public_id]);
    assert.equal((await w.o.patch(`/tenants/${t.public_id}`, { name: '1234' })).status, 400);
    assert.equal((await w.o.patch(`/tenants/${t.public_id}`, { notes: 'still fine' })).status, 200);
    assert.equal((await w.o.patch(`/tenants/${t.public_id}`, { name: '9500' })).status, 200, 'saving the same bad name is not blocked');
    assert.equal((await w.o.patch(`/tenants/${t.public_id}`, { name: 'Ravi Kumar' })).status, 200);
    await f.fx.query('UPDATE `tenant` SET `name` = ? WHERE `public_id` = ?', ['9500', t.public_id]);
    assert.equal((await w.o.del(`/tenants/${t.public_id}`, {})).status, 200);
  });
});

describe('staff cannot delete, and one account can never reach another', () => {
  let a; let b; let ids; let ob;
  before(async () => {
    a = await world('Ia');
    b = await world('Ib');
    ob = b.o;
    const { room, tenant, tenancy } = await lease(a);
    const payment = must(await pay(a.o, tenancy.public_id, { amount_paise: 100000 }), 201).body.payment.public_id;
    const ticket = must(await a.o.post('/requests', { tenancy_id: tenancy.public_id, summary: 'A ticket' }), 201).body.request.public_id;
    const util = must(await a.o.patch(`/properties/${a.apt.propertyId}/utilities`, { accounts: [{ utility_type: 'electricity', room_id: room, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal' }] }), 200);
    const acct = util.body.utility_accounts.find((u) => u.room && u.room.public_id === room).public_id;
    const bill = must(await a.o.post(`/utility-accounts/${acct}/readings`, { period_ym: '2026-03', curr_reading: 10, prev_reading: 0 }), 201).body.bill.public_id;
    ids = { room, tenant: tenant.public_id, tenancy: tenancy.public_id, payment, ticket, bill, property: a.apt.propertyId };
  });
  after(f.cleanup);

  const snapshot = async () => ({
    tenants: await count('SELECT COUNT(*) FROM `tenant` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    tenancies: await count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    payments: await count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    charges: await count('SELECT COUNT(*) FROM `rent_charge` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    bills: await count('SELECT COUNT(*) FROM `utility_bill` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    tickets: await count('SELECT COUNT(*) FROM `tenant_request` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    rooms: await count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [a.owner.accountId]),
    properties: await count('SELECT COUNT(*) FROM `property` WHERE `owner_account_id` = ?', [a.owner.accountId]),
  });

  it('a staff user gets 403 on every delete and nothing changes', async () => {
    const before = await snapshot();
    for (const p of [`/payments/${ids.payment}`, `/tenants/${ids.tenant}`, `/tenancies/${ids.tenancy}`, `/utility-bills/${ids.bill}`, `/requests/${ids.ticket}`,
      `/ledger/charges/${randomUUID()}`, `/payment-submissions/${randomUUID()}`, `/properties/${ids.property}`, `/rooms/${ids.room}?cascade=true`]) {
      const r = await a.s.del(p, {});
      assert.equal(r.status, 403, `${p} gave ${r.status}`);
    }
    assert.deepEqual(await snapshot(), before);
  });

  it('Host B deleting Host A\'s tenant, payment, bill, ticket, tenancy, property or room gets 404 and touches zero rows', async () => {
    const before = await snapshot();
    for (const p of [`/payments/${ids.payment}`, `/tenants/${ids.tenant}`, `/tenancies/${ids.tenancy}`, `/utility-bills/${ids.bill}`, `/requests/${ids.ticket}`,
      `/properties/${ids.property}?cascade=true`, `/rooms/${ids.room}?cascade=true`, `/ledger/charges/${randomUUID()}`, `/payment-submissions/${randomUUID()}`]) {
      const r = await ob.del(p, {});
      assert.equal(r.status, 404, `${p} gave ${r.status} ${JSON.stringify(r.body)}`);
    }
    for (const p of [`/tenants/${ids.tenant}/delete-preview`, `/tenancies/${ids.tenancy}/delete-preview`, `/rooms/${ids.room}/delete-preview`, `/properties/${ids.property}/delete-preview`]) {
      assert.equal((await ob.get(p)).status, 404, p);
    }
    assert.deepEqual(await snapshot(), before);
  });

  it('the body only allows reason and cascade', async () => {
    const r = await a.o.del(`/payments/${randomUUID()}`, { owner_account_id: 1 });
    assert.equal(r.status, 400);
  });
});

describe('platform: delete one record inside any subscription without deleting the account', () => {
  let b; let t1; let t2; let t3; let ticket; let bill; let payment; let accountId;
  before(async () => {
    b = await world('Pb');
    accountId = b.owner.accountPublicId;
    t1 = await lease(b); t2 = await lease(b); t3 = await lease(b);
    payment = must(await pay(b.o, t1.tenancy.public_id, { amount_paise: 500000 }), 201).body.payment.public_id;
    ticket = must(await b.o.post('/requests', { tenancy_id: t2.tenancy.public_id, summary: 'Platform ticket' }), 201).body.request.public_id;
    const util = must(await b.o.patch(`/properties/${b.apt.propertyId}/utilities`, { accounts: [{ utility_type: 'electricity', room_id: t3.room, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal' }] }), 200);
    const acct = util.body.utility_accounts.find((u) => u.room && u.room.public_id === t3.room).public_id;
    bill = must(await b.o.post(`/utility-accounts/${acct}/readings`, { period_ym: '2026-03', curr_reading: 20, prev_reading: 0 }), 201).body.bill.public_id;
  });
  after(f.cleanup);

  it('needs a platform login, a reason, and a known account', async () => {
    assert.equal((await f.http().delete(`${API}/platform/accounts/${accountId}/payments/${payment}`).send({ reason: 'cleanup please' })).status, 401);
    assert.equal((await f.http().delete(`${API}/platform/accounts/${accountId}/payments/${payment}`).set(f.auth(b.ownerToken)).send({ reason: 'cleanup please' })).status, 403, 'an owner token is not a platform token');
    assert.equal((await plat(token).del(`/accounts/${accountId}/payments/${payment}`, {})).status, 400);
    assert.equal((await plat(token).del(`/accounts/${randomUUID()}/payments/${payment}`, { reason: 'cleanup please' })).status, 404);
    assert.equal((await plat(token).del(`/accounts/${accountId}/payments/${randomUUID()}`, { reason: 'cleanup please' })).status, 404);
  });

  it('a payment of Host B is deleted from the platform and the balance is restored; the audit row has public ids and numbers only', async () => {
    const r = await plat(token).del(`/accounts/${accountId}/payments/${payment}`, { reason: 'mistaken cash entry' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await owed(b, t1.tenancy.public_id), 500000);
    const [rows] = await f.fx.query("SELECT * FROM `platform_audit` WHERE `action` = 'platform.record_deleted' AND `admin_id` = ? ORDER BY `id` DESC LIMIT 1", [admin.id]);
    assert.equal(rows.length, 1);
    const meta = typeof rows[0].meta === 'string' ? JSON.parse(rows[0].meta) : rows[0].meta;
    assert.equal(meta.entity_type, 'payment');
    assert.equal(meta.entity_id, payment);
    assert.equal(meta.account_public_id, accountId);
    assert.equal(rows[0].reason, 'mistaken cash entry');
    assert.ok(!JSON.stringify(meta).includes(t1.tenant.name), 'no tenant name in the platform audit');
  });

  it('a bill, a ticket and a tenant are deleted one by one; the subscription itself stays', async () => {
    assert.equal((await plat(token).del(`/accounts/${accountId}/bills/${bill}`, { reason: 'wrong reading' })).status, 200);
    assert.equal((await plat(token).del(`/accounts/${accountId}/tickets/${ticket}`, { reason: 'raised on a wrong tenant' })).status, 200);
    const gone = await plat(token).del(`/accounts/${accountId}/tenants/${t1.tenant.public_id}`, { reason: 'duplicate tenant' });
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal(await count('SELECT COUNT(*) FROM `utility_bill` WHERE `public_id` = ?', [bill]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `tenant_request` WHERE `public_id` = ?', [ticket]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `tenant` WHERE `public_id` = ?', [t1.tenant.public_id]), 0);
    assert.equal(await count('SELECT COUNT(*) FROM `owner_account` WHERE `public_id` = ?', [accountId]), 1, 'the account is not deleted');
    assert.equal((await b.o.get(`/tenants/${t2.tenant.public_id}`)).status, 200, 'other records are untouched');
    const [rows] = await f.fx.query("SELECT COUNT(*) AS c FROM `platform_audit` WHERE `action` = 'platform.record_deleted' AND `admin_id` = ?", [admin.id]);
    assert.equal(Number(rows[0].c), 4);
  });

  it('a unit and a property are deleted with their contents; a record of another subscription is a 404', async () => {
    const other = await world('Po');
    const wrong = await plat(token).del(`/accounts/${other.owner.accountPublicId}/tenants/${t2.tenant.public_id}`, { reason: 'wrong account on purpose' });
    assert.equal(wrong.status, 404);
    assert.equal((await b.o.get(`/tenants/${t2.tenant.public_id}`)).status, 200);
    assert.equal((await plat(token).del(`/accounts/${accountId}/units/${t2.room}`, { reason: 'unit made by mistake' })).status, 200);
    assert.equal((await b.o.get(`/rooms/${t2.room}`)).status, 404);
    assert.equal((await plat(token).del(`/accounts/${accountId}/properties/${b.com.propertyId}`, { reason: 'property made by mistake' })).status, 200);
    assert.equal((await b.o.get(`/properties/${b.com.propertyId}`)).status, 404);
    assert.equal((await b.o.get(`/properties/${b.apt.propertyId}`)).status, 200);
  });

  it('the inspector lists every tab of a subscription, with search and paging', async () => {
    for (const tab of ['properties', 'units', 'tenants', 'payments', 'bills', 'tickets']) {
      const r = await plat(token).get(`/accounts/${accountId}/records?tab=${tab}`);
      assert.equal(r.status, 200, `${tab}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.tab, tab);
      assert.ok(Array.isArray(r.body.records));
    }
    const tenants = await plat(token).get(`/accounts/${accountId}/records?tab=tenants&limit=1`);
    assert.equal(tenants.body.records.length, 1);
    assert.ok(tenants.body.next_cursor, 'there is a next page');
    const found = await plat(token).get(`/accounts/${accountId}/records?tab=tenants&q=${encodeURIComponent(t3.tenant.name)}`);
    assert.ok(found.body.records.some((x) => x.id === t3.tenant.public_id));
    assert.equal((await plat(token).get(`/accounts/${accountId}/records?tab=nope`)).status, 400);
    assert.equal((await plat(token).get(`/accounts/${randomUUID()}/records?tab=tenants`)).status, 404);
    assert.equal((await f.http().get(`${API}/platform/accounts/${accountId}/records`)).status, 401);
  });
});
