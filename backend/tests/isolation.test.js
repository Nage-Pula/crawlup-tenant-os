'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

after(f.closeAll);

describe('tenant isolation: account B can never touch account A', () => {
  let a;
  let tokenB;
  let structureBefore;

  before(async () => {
    const acctA = await f.createAccount({ name: 'Isolation A' });
    const acctB = await f.createAccount({ name: 'Isolation B' });
    a = await f.buildStructure(acctA, 'A');
    tokenB = f.tokenFor(acctB);
    const res = await f.http().get(`/api/v1/properties/${a.propertyId}/structure`).set(f.auth(a.token));
    structureBefore = JSON.stringify(res.body);
  });
  after(f.cleanup);

  function cases() {
    return [
      ['get', `/properties/${a.propertyId}`],
      ['patch', `/properties/${a.propertyId}`, { name: 'hijacked' }],
      ['delete', `/properties/${a.propertyId}`],
      ['get', `/properties/${a.propertyId}/structure`],
      ['get', `/properties/${a.propertyId}/buildings`],
      ['post', `/properties/${a.propertyId}/buildings`, { name: 'Evil building' }],
      ['get', `/properties/${a.propertyId}/meter-groups`],
      ['post', `/properties/${a.propertyId}/meter-groups`, { name: 'Evil meter' }],
      ['patch', `/buildings/${a.buildingId}`, { name: 'hijacked' }],
      ['delete', `/buildings/${a.buildingId}`],
      ['get', `/buildings/${a.buildingId}/floors`],
      ['post', `/buildings/${a.buildingId}/floors`, { label: 'Evil floor' }],
      ['patch', `/floors/${a.floorId}`, { label: 'hijacked' }],
      ['delete', `/floors/${a.floorId}`],
      ['get', `/floors/${a.floorId}/rooms`],
      ['post', `/floors/${a.floorId}/rooms`, { name: '999', sharing_type: 'single', capacity: 1, base_rent_paise: 1 }],
      ['patch', `/meter-groups/${a.meterGroupId}`, { name: 'hijacked' }],
      ['delete', `/meter-groups/${a.meterGroupId}`],
      ['get', `/rooms/${a.roomId}`],
      ['patch', `/rooms/${a.roomId}`, { name: 'hijacked' }],
      ['delete', `/rooms/${a.roomId}`],
      ['get', `/rooms/${a.roomId}/beds`],
      ['post', `/rooms/${a.roomId}/beds`, { label: 'Z' }],
      ['patch', `/beds/${a.bedId}`, { label: 'Q' }],
      ['delete', `/beds/${a.bedId}`],
    ];
  }

  it('every read, change and delete on the other account ids answers 404', async () => {
    for (const [method, path, body] of cases()) {
      let req = f.http()[method](`/api/v1${path}`).set(f.auth(tokenB));
      if (body) req = req.send(body);
      const res = await req;
      assert.equal(res.status, 404, `${method.toUpperCase()} ${path} gave ${res.status}`);
    }
  });

  it('account A data is exactly as before', async () => {
    const res = await f.http().get(`/api/v1/properties/${a.propertyId}/structure`).set(f.auth(a.token));
    assert.equal(res.status, 200);
    assert.equal(JSON.stringify(res.body), structureBefore);
  });

  it('account B sees none of account A in its own lists', async () => {
    const res = await f.http().get('/api/v1/properties').set(f.auth(tokenB));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.properties, []);
  });

  it('a meter group of account A cannot be attached to a room of account B', async () => {
    const acctB2 = await f.createAccount({ name: 'Isolation B2' });
    const b = await f.buildStructure(acctB2, 'B');
    const res = await f.http().post(`/api/v1/floors/${b.floorId}/rooms`).set(f.auth(b.token))
      .send({ name: '777', sharing_type: 'single', capacity: 1, base_rent_paise: 100, meter_group_id: a.meterGroupId });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'meter group not found');
  });
});
