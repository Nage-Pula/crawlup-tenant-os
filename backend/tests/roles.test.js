'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

after(f.closeAll);

const ID = '00000000-0000-4000-8000-000000000000';
const ROUTES = [
  ['post', '/properties'], ['get', '/properties'], ['get', `/properties/${ID}/structure`], ['get', `/properties/${ID}`],
  ['patch', `/properties/${ID}`], ['delete', `/properties/${ID}`],
  ['post', `/properties/${ID}/buildings`], ['get', `/properties/${ID}/buildings`],
  ['post', `/properties/${ID}/meter-groups`], ['get', `/properties/${ID}/meter-groups`],
  ['patch', `/buildings/${ID}`], ['delete', `/buildings/${ID}`],
  ['post', `/buildings/${ID}/floors`], ['get', `/buildings/${ID}/floors`],
  ['patch', `/floors/${ID}`], ['delete', `/floors/${ID}`],
  ['post', `/floors/${ID}/rooms`], ['get', `/floors/${ID}/rooms`],
  ['patch', `/meter-groups/${ID}`], ['delete', `/meter-groups/${ID}`],
  ['get', `/rooms/${ID}`], ['patch', `/rooms/${ID}`], ['delete', `/rooms/${ID}`],
  ['post', `/rooms/${ID}/beds`], ['get', `/rooms/${ID}/beds`],
  ['patch', `/beds/${ID}`], ['delete', `/beds/${ID}`],
  ['get', `/properties/${ID}/config`], ['patch', `/properties/${ID}/config`], ['get', '/dashboard'],
  ['patch', '/account/me'],
];

describe('role checks', () => {
  let tenant;
  let staff;
  before(async () => {
    const owner = await f.createAccount({ name: 'Roles Co' });
    tenant = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'tenant', userName: 'A Tenant' });
    staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'A Staff' });
    for (const u of [tenant, staff]) {
      u.accountId = owner.accountId;
      u.accountPublicId = owner.accountPublicId;
    }
  });
  after(f.cleanup);

  it('a tenant token gets 403 on every property route', async () => {
    const h = f.auth(f.tokenFor(tenant));
    for (const [method, path] of ROUTES) {
      const res = await f.http()[method](`/api/v1${path}`).set(h).send({});
      assert.equal(res.status, 403, `${method.toUpperCase()} ${path} gave ${res.status}`);
    }
  });

  it('a staff token is allowed in', async () => {
    const res = await f.http().get('/api/v1/properties').set(f.auth(f.tokenFor(staff)));
    assert.equal(res.status, 200);
  });

  it('no token and a bad token give 401 on every property route', async () => {
    for (const [method, path] of ROUTES) {
      const none = await f.http()[method](`/api/v1${path}`).send({});
      assert.equal(none.status, 401, `${method.toUpperCase()} ${path} without token gave ${none.status}`);
    }
    const bad = await f.http().get('/api/v1/properties').set(f.auth('not.a.token'));
    assert.equal(bad.status, 401);
  });
});
