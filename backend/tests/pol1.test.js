'use strict';

// Brick POL1: opening balance retry, the Activity filters, plan limits.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { f, API, call, must, buildWorld, makeTenant, clock } = require('./helpers/world');
const { ACTIONS } = require('../src/modules/audit/actions');
const categories = require('../src/modules/audit/categories');

after(async () => { clock(null); await f.closeAll(); });
const count = (sql, params) => f.count(sql, params);

describe('opening balance: idempotent and retryable', () => {
  let w; let other; let ob;
  before(async () => { clock('2026-03-15'); w = await buildWorld('Po1'); other = await f.createAccount({ name: 'Other Po1 Co' }); ob = call(f.tokenFor(other)); });
  after(f.cleanup);

  it('a tenancy created with an opening balance puts one deposit entry and one opening charge in the ledger, and no payment', async () => {
    const t = await makeTenant(w.o);
    const res = must(await w.o.post('/tenancies', { tenant_id: t.public_id, bed_id: w.pg.bedA, start_date: '2026-03-01', due_day: 5, opening_deposit_paise: 500000, opening_due_paise: 100000 }));
    const ten = res.body.tenancy;
    assert.deepEqual(ten.opening, { deposit_paise: 500000, due_paise: 100000, applied: true, pending: false });
    assert.equal(ten.ledger.deposit.held_paise, 500000);
    assert.equal(ten.ledger.charges.filter((c) => c.kind === 'opening').length, 1);
    assert.equal(await count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` = ?', [w.owner.accountId]), 0);
    const again = await w.o.post(`/tenancies/${ten.public_id}/opening-balance/retry`, {});
    assert.equal(again.status, 200);
    assert.deepEqual([again.body.created, again.body.already], [0, true], 'a retry of an applied opening is a no-op');
  });

  it('a tenancy whose opening step failed shows it pending, and a retry completes the ledger once, even for two retries at the same time', async () => {
    const t = await makeTenant(w.o);
    const ten = must(await w.o.post('/tenancies', { tenant_id: t.public_id, bed_id: w.pg.bedB, start_date: '2026-03-01', due_day: 5 })).body.tenancy;
    assert.equal(ten.opening, null);
    assert.equal((await w.o.post(`/tenancies/${ten.public_id}/opening-balance/retry`, {})).status, 409, 'nothing to apply');
    // simulate the failure: the amounts are known, the ledger step never ran
    await f.fx.query('UPDATE `tenancy` SET `opening_deposit_paise` = 300000, `opening_due_paise` = 70000, `opening_applied_at` = NULL WHERE `public_id` = ?', [ten.public_id]);
    const pending = (await w.o.get(`/tenancies/${ten.public_id}`)).body.tenancy;
    assert.deepEqual(pending.opening, { deposit_paise: 300000, due_paise: 70000, applied: false, pending: true });
    const [a, b] = await Promise.all([w.o.post(`/tenancies/${ten.public_id}/opening-balance/retry`, {}), w.s.post(`/tenancies/${ten.public_id}/opening-balance/retry`, {})]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.equal(a.body.created + b.body.created, 2, 'one deposit entry and one opening charge in all');
    const done = (await w.o.get(`/tenancies/${ten.public_id}`)).body.tenancy;
    assert.equal(done.opening.pending, false);
    assert.equal(done.ledger.deposit.held_paise, 300000);
    assert.equal(done.ledger.charges.filter((c) => c.kind === 'opening').length, 1);
    assert.equal(await count('SELECT COUNT(*) FROM `opening_entry` o JOIN `tenancy` t ON t.id = o.tenancy_id WHERE t.public_id = ?', [ten.public_id]), 1);
    const [log] = await f.fx.query("SELECT * FROM `activity_log` WHERE `owner_account_id` = ? AND `action` = 'tenancy.opening_applied'", [w.owner.accountId]);
    assert.equal(log.length, 1, 'audited once');
    assert.equal((await ob.post(`/tenancies/${ten.public_id}/opening-balance/retry`, {})).status, 404, 'another account');
    assert.equal((await w.o.post(`/tenancies/${randomUUID()}/opening-balance/retry`, {})).status, 404);
  });
});

describe('activity filters', () => {
  let w; let ob;
  const log = (accountId, action, summary, at, entity = 'tenant') => f.fx.query(
    'INSERT INTO `activity_log` (`public_id`, `owner_account_id`, `actor_role`, `action`, `entity_type`, `summary`, `created_at`) VALUES (UUID(), ?, \'owner\', ?, ?, ?, ?)', [accountId, action, entity, summary, at]);
  before(async () => {
    clock('2026-03-15'); w = await buildWorld('Pa1'); ob = call(f.tokenFor(await f.createAccount({ name: 'Other Pa1 Co' })));
    await f.fx.query('DELETE FROM `activity_log` WHERE `owner_account_id` = ?', [w.owner.accountId]);
    await log(w.owner.accountId, ACTIONS.TENANT_CREATE, 'Added tenant Zed Alpha', '2026-03-14 18:29:59.000');            // 23:59:59 IST on the 14th
    await log(w.owner.accountId, ACTIONS.RENT_PAYMENT_RECORDED, 'Recorded rent Rs 5000 from Zed Alpha', '2026-03-14 18:30:00.000', 'payment'); // 00:00 IST on the 15th
    await log(w.owner.accountId, ACTIONS.ROOM_CREATE, 'Added room 777', '2026-03-15 10:00:00.000', 'room');
    await log(w.owner.accountId, ACTIONS.TENANCY_RENT_CHANGED, 'Rent changed to 9000', '2026-03-15 18:29:59.999', 'tenancy');   // last moment of the 15th IST
    await log(w.owner.accountId, ACTIONS.AUTH_LOGIN_PASSWORD, 'Signed in', '2026-03-15 18:30:00.000', 'user');                   // first moment of the 16th IST
    await log(other = null, ACTIONS.TENANT_CREATE, 'x', '2026-03-15 10:00:00.000').catch(() => {});
  });
  let other;
  after(f.cleanup);

  const get = async (qs) => (await w.o.get(`/activity?${qs}`));
  const summaries = (res) => res.body.items.map((i) => i.summary);

  it('every action has a category, and each category filters to its own actions', async () => {
    for (const a of Object.values(ACTIONS)) assert.ok(categories.categoryOf(a), `${a} has no category`);
    assert.deepEqual((await get('category=payments')).body.items.map((i) => i.action), ['rent.payment_recorded']);
    assert.deepEqual(summaries(await get('category=property')), ['Added room 777']);
    assert.deepEqual(summaries(await get('category=rent')), ['Rent changed to 9000']);
    assert.deepEqual(summaries(await get('category=auth')), ['Signed in']);
    assert.equal((await get('category=tenancy')).body.items.length, 1);
    assert.equal((await get('category=')).body.items.length, 5, 'empty means All');
    assert.equal((await get('category=bogus')).status, 400);
  });

  it('from and to are IST days: 23:59:59 IST is the day before, 00:00 IST starts the day', async () => {
    assert.deepEqual(summaries(await get('from=2026-03-15&to=2026-03-15')).sort(), ['Added room 777', 'Recorded rent Rs 5000 from Zed Alpha', 'Rent changed to 9000'].sort());
    assert.deepEqual(summaries(await get('to=2026-03-14')), ['Added tenant Zed Alpha']);
    assert.deepEqual(summaries(await get('from=2026-03-16')), ['Signed in']);
    assert.equal((await get('from=2026-13-40')).status, 400);
  });

  it('q searches the summary and the actor, a property filter scopes, paging walks everything once', async () => {
    assert.equal((await get('q=Zed')).body.items.length, 2);
    assert.equal((await get(`q=${'x'.repeat(61)}`)).status, 400);
    assert.equal((await get('q=100%25')).body.items.length, 0, 'percent is not a wildcard');
    assert.equal((await get(`property_id=${w.pg.propertyId}`)).status, 200);
    assert.equal((await get(`property_id=${randomUUID()}`)).status, 404);
    const seen = []; let before = '';
    for (let i = 0; i < 6; i += 1) {
      const page = await get(`limit=2${before}`);
      seen.push(...summaries(page));
      if (!page.body.next_cursor) break;
      before = `&before=${page.body.next_cursor}`;
    }
    assert.equal(seen.length, 5);
    assert.equal(new Set(seen).size, 5);
    assert.equal((await get('limit=500')).body.items.length, 5);
  });

  it('is owner only and isolated: another account sees nothing of it, and category and q never cross accounts', async () => {
    assert.equal((await w.s.get('/activity')).status, 403);
    assert.deepEqual((await ob.get('/activity?q=Zed')).body.items, []);
    assert.deepEqual((await ob.get('/activity?category=payments')).body.items, []);
  });
});

describe('plan limits', () => {
  let w; let ob; let acct;
  const setPlan = (plan, limits = null) => f.fx.query('UPDATE `owner_account` SET `plan` = ?, `limits_json` = ? WHERE `id` = ?', [plan, limits ? JSON.stringify(limits) : null, acct.accountId]);
  const flat = (name) => w.o.post(`/floors/${w.apt.floorId}/rooms`, { name, unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1000000, capacity: 2 });
  before(async () => { clock('2026-03-15'); w = await buildWorld('Pl'); acct = w.owner; ob = call(f.tokenFor(await f.createAccount({ name: 'Other Pl Co' }))); });
  after(f.cleanup);

  it('counts beds and whole units, and reports usage to everyone signed in', async () => {
    const u = await w.s.get('/account/usage');
    assert.equal(u.status, 200);
    assert.deepEqual(u.body, { plan: 'trial', limit: null, used: 7 }, 'a trial has no limit; 3 beds + 2 flats + 2 commercial units');
    await setPlan('pro');
    assert.deepEqual((await w.o.get('/account/usage')).body, { plan: 'pro', limit: 100, used: 7 });
    await setPlan('free');
    assert.deepEqual((await w.o.get('/account/usage')).body, { plan: 'free', limit: 10, used: 7 });
    assert.deepEqual((await ob.get('/account/usage')).body.used, 0, 'isolated');
  });

  it('refuses a room, a flat, a bed and a property that cross the limit, with the structured error, and allows what fits', async () => {
    await setPlan('free');
    const big = await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: 'Big 4', sharing_type: 'four', capacity: 4, base_rent_paise: 800000 });
    assert.equal(big.status, 403);
    assert.deepEqual(big.body, { error: 'your free plan allows 10 units and 7 are in use', code: 'PLAN_LIMIT_REACHED', used: 7, limit: 10, plan: 'free' });
    must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: 'Trip 3', sharing_type: 'triple', capacity: 3, base_rent_paise: 800000 }));   // 10 used
    const over = await flat('F-over');
    assert.equal(over.status, 403);
    assert.deepEqual([over.body.code, over.body.used, over.body.limit], ['PLAN_LIMIT_REACHED', 10, 10]);
    assert.equal((await w.o.post('/properties', { name: 'One More', type: 'pg' })).status, 403);
    assert.equal(await count('SELECT COUNT(*) FROM `property` WHERE `owner_account_id` = ? AND `name` = ?', [acct.accountId, 'One More']), 0);
    // a room with room for 2 more beds but no beds yet, then a bed past the limit
    await setPlan('free', { max_units: 11 });
    const hall = must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: 'Hall', sharing_type: 'double', capacity: 2, base_rent_paise: 800000, autoCreateBeds: false }));
    must(await w.o.post(`/rooms/${hall.body.room.public_id}/beds`, { label: 'A' }));
    const bed = await w.o.post(`/rooms/${hall.body.room.public_id}/beds`, { label: 'B' });
    assert.equal(bed.status, 403);
    assert.equal(bed.body.code, 'PLAN_LIMIT_REACHED');
  });

  it('limits_json overrides the plan default, Enterprise and Trial are unlimited, and a limit of the platform admin shows in the usage', async () => {
    await setPlan('free', { max_units: 50 });
    assert.deepEqual((await w.o.get('/account/usage')).body.limit, 50);
    must(await flat('F-ok-1'));
    await setPlan('enterprise');
    assert.deepEqual((await w.o.get('/account/usage')).body, { plan: 'enterprise', limit: null, used: (await w.o.get('/account/usage')).body.used });
    for (let i = 0; i < 3; i += 1) must(await flat(`F-ent-${i}`));
    await setPlan('enterprise', { max_units: 2 });
    assert.equal((await flat('F-blocked')).status, 403, 'an Enterprise override still applies');
    await setPlan('trial');
    must(await flat('F-trial'));
  });

  it('never blocks reads, payments or receipts, even over the limit, but a new tenancy waits until the account is back under', async () => {
    await setPlan('trial');
    const t = await makeTenant(w.o);
    const ten = must(await w.o.post('/tenancies', { tenant_id: t.public_id, room_id: w.apt.flat2Id, start_date: '2026-03-01', due_day: 1 })).body.tenancy;
    await setPlan('free', { max_units: 3 });   // far below what is in use
    assert.equal((await w.o.get('/tenants')).status, 200);
    assert.equal((await w.o.get(`/tenancies/${ten.public_id}`)).status, 200);
    assert.equal((await w.o.get('/dues')).status, 200);
    const pay = await w.o.post(`/tenancies/${ten.public_id}/payments`, { kind: 'rent', amount_paise: 100000, method: 'cash', paid_on: '2026-03-10' });
    assert.equal(pay.status, 201, 'payments are never blocked');
    assert.equal((await w.o.get(`/payments/${pay.body.payment.public_id}`)).status, 200);
    const t2 = await makeTenant(w.o);
    const blocked = await w.o.post('/tenancies', { tenant_id: t2.public_id, room_id: w.apt.flatId, start_date: '2026-03-01', due_day: 1 });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'PLAN_LIMIT_REACHED');
    assert.equal((await w.o.post('/tenants', { name: 'Still fine', phone: f.randomPhone() })).status, 201, 'adding a person is not a unit');
    await setPlan('trial');
    must(await w.o.post('/tenancies', { tenant_id: t2.public_id, room_id: w.apt.flatId, start_date: '2026-03-01', due_day: 1 }));
  });
});
