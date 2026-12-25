'use strict';

const { randomUUID } = require('node:crypto');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
// The helper sets the test environment (the test database, the test secret), so it must load before the app does.
const { f, API, call, must, buildWorld, makeTenant, makeTenancy, clock } = require('./helpers/world');
const app = require('../src/app');
const fullRegistry = require('./route_registry');
// The platform routes have their own principal and their own tests (platform.test.js); the owner, staff and tenant matrices skip them.
const registry = fullRegistry.filter((r) => !r.roles.includes('platform_admin'));

after(async () => {
  clock(null);
  await f.closeAll();
});

// Every route Express really has, as "METHOD /full/path". Router mount paths are read from the layer expression.
function enumerateRoutes() {
  const found = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          const path = `${prefix}${layer.route.path}`.replace(/\/+$/, '') || '/';
          found.push(`${method.toUpperCase()} ${path}`);
        }
      } else if (layer.name === 'router' && layer.handle && layer.handle.stack) {
        const m = /^\^\\\/(.*?)\\\/\?\(\?=/.exec(layer.regexp.source);
        const mount = m ? `/${m[1].replace(/\\\//g, '/')}` : '';
        walk(layer.handle.stack, prefix + mount);
      }
    }
  };
  walk(app._router.stack, '');
  return found;
}

const key = (r) => `${r.method} ${r.path}`;
const PARAM = /:(\w+)/g;
const paramsOf = (path) => [...path.matchAll(PARAM)].map((m) => m[1]);

describe('the route registry', () => {
  it('lists every route Express has, and nothing else', () => {
    const real = enumerateRoutes();
    assert.ok(real.length >= 60, `only ${real.length} routes found: the walk is broken`);
    const registered = fullRegistry.map(key);
    assert.equal(new Set(registered).size, registered.length, 'a route is listed twice');
    const missing = real.filter((r) => !registered.includes(r));
    const stale = registered.filter((r) => !real.includes(r));
    assert.deepEqual(missing, [], 'routes with no entry in tests/route_registry.js (add them with their roles)');
    assert.deepEqual(stale, [], 'registry entries with no route');
  });

  it('every entry names valid roles, and every route with a path id has a valid sample body where it needs one', () => {
    for (const r of registry) {
      assert.ok(Array.isArray(r.roles) && r.roles.length > 0, key(r));
      for (const role of r.roles) assert.ok(['owner', 'staff', 'tenant', 'public'].includes(role), `${key(r)}: ${role}`);
      if (r.roles.includes('public')) assert.equal(r.roles.length, 1, `${key(r)}: public excludes the others`);
      const noBody = /\/(archive|restore)$/.test(r.path);
      if (['POST', 'PATCH'].includes(r.method) && paramsOf(r.path).length > 0 && !noBody) assert.equal(typeof r.body, 'function', `${key(r)} needs a sample body`);
    }
  });
});

describe('the role matrix', () => {
  let a;
  let tokens;
  before(async () => {
    clock('2026-03-15');
    a = await buildWorld('Rm');
    const tenant = await f.addUser(a.owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'Tenant User' });
    tenant.accountId = a.owner.accountId;
    tenant.accountPublicId = a.owner.accountPublicId;
    tokens = { owner: a.ownerToken, staff: a.staffToken, tenant: f.tokenFor(tenant) };
  });
  after(f.cleanup);

  const fill = (path) => path.replace(PARAM, () => randomUUID());
  const send = (route, token) => {
    const req = f.http()[route.method.toLowerCase()](fill(route.path));
    if (token) req.set(f.auth(token));
    return ['GET', 'DELETE'].includes(route.method) ? req : req.send({});
  };

  it('answers 401 without a login, 403 for a role that is not listed, and lets the listed roles through', async () => {
    for (const route of registry) {
      const anon = await send(route, null);
      if (route.roles.includes('public')) {
        if (!route.refuses403) assert.notEqual(anon.status, 403, `${key(route)} anonymous`);
        assert.ok(anon.status < 500, `${key(route)} anonymous gave ${anon.status}`);
        continue;
      }
      assert.equal(anon.status, 401, `${key(route)} anonymous gave ${anon.status}`);
      for (const role of ['tenant', 'staff', 'owner']) {
        const res = await send(route, tokens[role]);
        if (route.roles.includes(role)) {
          assert.ok(res.status !== 401 && res.status !== 403, `${key(route)} as ${role} should be allowed but gave ${res.status}`);
          assert.ok(res.status < 500, `${key(route)} as ${role} gave ${res.status}`);
        } else {
          assert.equal(res.status, 403, `${key(route)} as ${role} should be 403 but gave ${res.status}`);
        }
      }
    }
  });

  it('a bad token, a token for nobody and an old style token are 401 on every route that needs a login', async () => {
    const jwt = require('jsonwebtoken');
    const legacy = jwt.sign({ sub: a.owner.userPublicId, uid: a.owner.userId, aid: a.owner.accountId, apub: a.owner.accountPublicId, role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    const nobody = jwt.sign({ sub: randomUUID(), apub: randomUUID(), role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    const numeric = jwt.sign({ sub: 5, apub: 7, role: 'owner' }, process.env.JWT_SECRET, { expiresIn: '7d' });
    for (const route of registry.filter((r) => !r.roles.includes('public'))) {
      for (const [name, token] of [['garbage', 'not.a.token'], ['legacy', legacy], ['unknown', nobody], ['numeric', numeric]]) {
        const res = await send(route, token);
        assert.equal(res.status, 401, `${key(route)} with a ${name} token gave ${res.status}`);
        assert.deepEqual(res.body, { error: 'unauthorized' }, `${key(route)} ${name}`);
      }
    }
  });
});

describe('ids in paths, bodies and queries', () => {
  let a;
  let b;
  let ids;
  let oa;
  let ob;
  before(async () => {
    clock('2026-03-15');
    a = await buildWorld('Ia');
    b = await f.createAccount({ name: 'Second Owner Co' });
    oa = a.o;
    ob = call(f.tokenFor(b));
    const tenant = await makeTenant(oa);
    const tenancy = await makeTenancy(oa, tenant.public_id, { room_id: a.apt.flatId, start_date: '2026-03-01' });
    const meter = must(await oa.post(`/properties/${a.pg.propertyId}/meter-groups`, { name: 'Meter A' })).body.meter_group.public_id;
    const occupant = must(await oa.post(`/tenancies/${tenancy.public_id}/occupants`, { name: 'Roommate' })).body.tenancy.occupants[0].public_id;
    const extra = must(await oa.post(`/tenancies/${tenancy.public_id}/extras`, { name: 'Parking', amount_paise: 1000 })).body.tenancy.extras[0].public_id;
    const payment = must(await oa.post(`/tenancies/${tenancy.public_id}/payments`, { kind: 'rent', amount_paise: 1000, method: 'cash' })).body.payment.public_id;
    const linkUrl = must(await oa.post(`/tenancies/${tenancy.public_id}/pay-links`, {})).body.pay_link.url;
    const sent = await f.http().post(`${API}/public/pay/${linkUrl.split('/pay/')[1]}/submissions`).send({ utr: '210987654321', amount_paise: 5000 });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const [[sub]] = await f.fx.query('SELECT `public_id` FROM `payment_submission` WHERE `owner_account_id` = ? LIMIT 1', [a.owner.accountId]);
    const recurring = must(await oa.post(`/properties/${a.pg.propertyId}/recurring-charges`, { name: 'Food', amount_paise: 250000, basis: 'per_bed' })).body.recurring_charge.public_id;
    // Utilities (Brick E1): one meter with a bill waiting, and one account for bills of the board
    const util = must(await oa.patch(`/properties/${a.pg.propertyId}/utilities`, { accounts: [
      { utility_type: 'electricity', room_id: a.pg.roomId, charge_method: 'submeter', rate_paise: 1000, meter_scope: 'room', split_rule: 'equal' },
      { utility_type: 'water', charge_method: 'govt', arrival: 'manual', split_rule: 'equal' },
    ] }), 200);
    const meterAccount = util.body.utility_accounts.find((u) => u.utility_type === 'electricity').public_id;
    const govt = util.body.utility_accounts.find((u) => u.utility_type === 'water').public_id;
    const utilityBill = must(await oa.post(`/utility-accounts/${meterAccount}/readings`, { period_ym: '2026-03', curr_reading: 50, prev_reading: 0 })).body.bill.public_id;
    const vacancy = must(await oa.post('/vacancies', { tenancy_id: tenancy.public_id, planned_date: '2026-03-25' })).body.vacancy.public_id;
    const formId = must(await oa.post('/onboarding-forms', { property_id: a.pg.propertyId })).body.form.public_id;
    const templateId = must(await oa.post('/whatsapp/templates', { name: 'Reg template', body: 'Hi {{tenant_name}}' })).body.template.public_id;
    const itemId = must(await oa.post('/whatsapp/bot-items', { title: 'Reg item', body: 'Info' })).body.item.public_id;
    // Charge heads, building expenses (the configurable ledger brick)
    const chargeHead = must(await oa.get(`/properties/${a.pg.propertyId}/charge-heads`), 200).body.charge_heads.find((h) => h.code === 'water').public_id;
    const category = must(await oa.get('/expense-categories'), 200).body.categories[0].public_id;
    const recurringBill = must(await oa.post('/recurring-bills', { property_id: a.pg.propertyId, category_id: category, label: 'Meter 1' })).body.recurring_bill.public_id;
    const expense = must(await oa.post('/expenses', { property_id: a.pg.propertyId, category_id: category, month: '2026-03', amount_paise: 5000 })).body.expense.public_id;
    // A connected number needs Meta to create through the API, so it goes in directly.
    const connectionId = randomUUID();
    await f.fx.query("INSERT INTO `whatsapp_connected_account` (`public_id`, `account_id`, `business_name`, `waba_id`, `phone_number_id`, `status`) VALUES (?, ?, 'Reg', '100000', ?, 'pending')", [connectionId, a.owner.accountId, String(Date.now())]);
    const keyId = must(await oa.post('/whatsapp/api-keys', { label: 'Reg key' })).body.key.public_id;
    ids = {
      connectionId, keyId,
      chargeHeadId: chargeHead, categoryId: category, recurringBillId: recurringBill, expenseId: expense,
      formId, templateId, itemId, vacancyId: vacancy, utilityAccountId: meterAccount, govtAccountId: govt, utilityBillId: utilityBill,
      submissionId: sub.public_id, staffId: a.staff.userPublicId, recurringChargeId: recurring,
      propertyId: a.pg.propertyId, buildingId: a.pg.buildingId, floorId: a.pg.floorId, meterGroupId: meter, roomId: a.pg.roomId, bedId: a.pg.bedA,
      tenantId: tenant.public_id, tenancyId: tenancy.public_id, occupantId: occupant, extraId: extra, paymentId: payment, flat2Id: a.apt.flat2Id,
    };
  });
  after(f.cleanup);

  // the call helper adds /api/v1 itself
  const withParams = (path, values) => path.replace(API, '').replace(PARAM, (_, name) => values[name]);
  const run = (api, route, path, body) => {
    const m = route.method.toLowerCase();
    return m === 'get' ? api.get(path) : m === 'delete' ? api.del(path) : api[m](path, body);
  };
  // The two public routes take a token, not an id: they have their own tests (payment_submission.test.js).
  const idRoutes = registry.filter((r) => paramsOf(r.path).length > 0 && !r.roles.includes('public'));

  it('the second owner gets 404 on every :id route with the first owner\'s ids, and nothing changes', async () => {
    const owned = async () => (await f.count('SELECT COUNT(*) FROM `property` WHERE `owner_account_id` = ?', [a.owner.accountId]))
      + (await f.count('SELECT COUNT(*) FROM `tenancy` WHERE `owner_account_id` = ?', [a.owner.accountId]))
      + (await f.count('SELECT COUNT(*) FROM `payment` WHERE `owner_account_id` = ?', [a.owner.accountId]))
      + (await f.count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [a.owner.accountId]));
    const before = await owned();
    assert.ok(idRoutes.length >= 40);
    for (const route of idRoutes.filter((r) => r.roles.includes('owner'))) {
      const body = route.body ? route.body(ids) : {};
      const res = await run(ob, route, withParams(route.path, ids), body);
      assert.equal(res.status, 404, `${key(route)} gave ${res.status} ${JSON.stringify(res.body)}`);
      assert.match(res.body.error, /^[a-z ]+ not found$/, key(route));
    }
    assert.equal(await owned(), before, 'nothing of the first owner changed');
    assert.equal((await oa.get(`/properties/${ids.propertyId}`)).status, 200, 'the first owner still has everything');
  });

  it('a malformed id in a path gets the very same 404 as an id nobody owns, in every position of every route', async () => {
    for (const route of idRoutes.filter((r) => r.roles.includes('owner'))) {
      for (const name of paramsOf(route.path)) {
        const body = route.body ? route.body(ids) : {};
        const unknown = await run(oa, route, withParams(route.path, { ...ids, [name]: randomUUID() }), body);
        for (const bad of ['nope', '0', '12345', ' ', '1;DROP', `${ids[name]}x`]) {
          const res = await run(oa, route, withParams(route.path, { ...ids, [name]: encodeURIComponent(bad) }), body);
          assert.equal(res.status, 404, `${key(route)} ${name}=${bad} gave ${res.status}`);
          assert.deepEqual(res.body, unknown.body, `${key(route)} ${name}=${bad} must read like an unknown id`);
        }
        assert.equal(unknown.status, 404, `${key(route)} ${name} unknown`);
      }
    }
  });

  it('the id check sits on the router itself: a malformed id is a 404 even before the login check, a well formed one is 401', async () => {
    for (const route of idRoutes) {
      const bad = withParams(route.path, Object.fromEntries(paramsOf(route.path).map((n) => [n, 'nope'])));
      const none = await f.http()[route.method.toLowerCase()](`${API}${bad}`).send({});
      // The properties router puts its login check ahead of everything, so there the login answer (401) comes first. Elsewhere the id check does.
      const loginFirst = /^\/api\/v1\/(properties|buildings|floors|rooms|beds|meter-groups)/.test(route.path);
      if (loginFirst) assert.ok([401, 404].includes(none.status), `${key(route)} gave ${none.status}`);
      else {
        assert.equal(none.status, 404, `${key(route)} with no token and a malformed id gave ${none.status}`);
        assert.match(none.body.error, /^[a-z ]+ not found$/, key(route));
      }
      const good = withParams(route.path, Object.fromEntries(paramsOf(route.path).map((n) => [n, randomUUID()])));
      assert.equal((await f.http()[route.method.toLowerCase()](`${API}${good}`).send({})).status, 401, `${key(route)} well formed ids need a login`);
    }
  });

  it('body ids: a bad id is 400 "<field> is invalid", someone else\'s id is 404, a forbidden id field is still "field not allowed"', async () => {
    for (const route of registry.filter((r) => r.bodyIds)) {
      const path = withParams(route.path, ids);
      const base = route.body(ids);
      for (const field of route.bodyIds) {
        for (const bad of ['nope', 12345, '', {}, [], true]) {
          const res = await run(oa, route, path, { ...base, [field]: bad });
          assert.equal(res.status, 400, `${key(route)} ${field}=${JSON.stringify(bad)} gave ${res.status}`);
          assert.deepEqual(res.body, { error: `${field} is invalid` });
        }
        const foreign = await run(oa, route, path, { ...base, [field]: randomUUID() });
        assert.equal(foreign.status, 404, `${key(route)} ${field} unknown gave ${foreign.status}`);
      }
    }
    const forbidden = await oa.post(`/floors/${ids.floorId}/rooms`, { name: 'x', sharing_type: 'single', capacity: 1, base_rent_paise: 1, owner_account_id: 1 });
    assert.deepEqual(forbidden.body, { error: 'field not allowed: owner_account_id' });
    const login = await f.http().post(`${API}/auth/login-password`).send({ phone: '9999999999', password: 'x', ownerAccountPublicId: 'nope' });
    assert.equal(login.status, 400);
    assert.deepEqual(login.body, { error: 'ownerAccountPublicId is invalid' });
  });

  it('query ids: a bad id is 400 "<field> is invalid", a foreign one is 404, property_id may be all', async () => {
    for (const route of registry.filter((r) => r.queryIds)) {
      for (const field of route.queryIds) {
        for (const bad of ['nope', '0', '', ' ', '1;DROP']) {
          const res = await oa.get(`${route.path.replace(API, '')}?${field}=${encodeURIComponent(bad)}`);
          assert.equal(res.status, 400, `${key(route)} ${field}=${bad} gave ${res.status}`);
          assert.deepEqual(res.body, { error: `${field} is invalid` });
        }
        const repeated = await oa.get(`${route.path.replace(API, '')}?${field}=${randomUUID()}&${field}=${randomUUID()}`);
        assert.equal(repeated.status, 400, `${key(route)} repeated ${field}`);
        const foreignId = field === 'property_id' ? ids.propertyId : field === 'tenant_id' ? ids.tenantId : ids.tenancyId;
        const foreign = await ob.get(`${route.path.replace(API, '')}?${field}=${foreignId}`);
        assert.equal(foreign.status, 404, `${key(route)} ${field} of another account gave ${foreign.status}`);
        const unknown = await oa.get(`${route.path.replace(API, '')}?${field}=${randomUUID()}`);
        assert.equal(unknown.status, 404, `${key(route)} unknown ${field}`);
      }
      if (route.queryIds.includes('property_id') && route.path !== `${API}/activity`) {
        assert.equal((await oa.get(`${route.path.replace(API, '')}?property_id=all`)).status, 200, `${key(route)} property_id=all`);
      }
    }
  });
});

describe('lists: limit and cursor', () => {
  let a;
  let b;
  before(async () => {
    clock('2026-03-15');
    a = await buildWorld('Pg');
    b = await buildWorld('Pb');
    // 105 tenants, enough to see the cap of 100
    const rows = [];
    for (let i = 0; i < 105; i += 1) rows.push(`(UUID(), ${a.owner.accountId}, 'Bulk ${i}', '+9170000${String(10000 + i)}')`);
    await f.fx.query(`INSERT INTO \`tenant\` (\`public_id\`, \`owner_account_id\`, \`name\`, \`phone\`) VALUES ${rows.join(',')}`);
    await f.fx.query('UPDATE `tenant` SET `public_id` = LOWER(UUID()) WHERE `owner_account_id` = ?', [a.owner.accountId]);
  });
  after(f.cleanup);

  const lists = registry.filter((r) => r.list).map((r) => r.path.replace(API, ''));
  const itemsOf = (body) => body.tenants || body.tenancies || body.payments || body.dues || body.submissions || body.bills || body.items;

  it('rejects a limit that is not a whole number of 1 or more, with a 400', async () => {
    for (const path of lists) {
      for (const bad of ['abc', '0', '-1', '1.5', '1e3', ' ', '%00']) {
        const res = await a.o.get(`${path}?limit=${encodeURIComponent(bad)}`);
        assert.equal(res.status, 400, `${path} limit=${JSON.stringify(bad)} gave ${res.status}`);
      }
      assert.equal((await a.o.get(`${path}?limit=2&limit=3`)).status, 400, `${path} repeated limit`);
    }
  });

  it('caps a large limit at 100, and the default is never above 100', async () => {
    const big = await a.o.get('/tenants?limit=500');
    assert.equal(big.status, 200);
    assert.equal(big.body.tenants.length, 100);
    assert.ok(big.body.next_cursor, 'there is more to page through');
    const huge = await a.o.get('/tenants?limit=999999999');
    assert.equal(huge.status, 200);
    assert.equal(huge.body.tenants.length, 100);
    for (const path of lists) {
      const res = await a.o.get(path);
      assert.equal(res.status, 200, path);
      assert.ok(itemsOf(res.body).length <= 100, `${path} default page is above 100`);
    }
    const second = await a.o.get(`/tenants?limit=100&before=${big.body.next_cursor}`);
    assert.equal(second.body.tenants.length, 5, 'the rest');
    assert.equal(second.body.next_cursor, null);
  });

  it('rejects a malformed or foreign cursor with a 400', async () => {
    const mine = await a.o.get('/tenants?limit=1');
    for (const path of lists.filter((p) => ['/tenants', '/tenancies', '/payments', '/activity'].includes(p))) {
      for (const bad of ['nope', '0', '12345', ' ', randomUUID()]) {
        const res = await a.o.get(`${path}?before=${encodeURIComponent(bad)}`);
        assert.equal(res.status, 400, `${path} before=${bad} gave ${res.status}`);
      }
    }
    assert.equal((await b.o.get(`/tenants?before=${mine.body.tenants[0].public_id}`)).status, 400, 'a cursor of another account');
    assert.equal((await a.o.get('/tenants?before=a&before=b')).status, 400);
  });
});
