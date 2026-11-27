'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

after(f.closeAll);

const FORBIDDEN = [
  'id', 'public_id', 'owner_account_id', 'property_id', 'building_id', 'floor_id', 'room_id',
  'is_default', 'created_at', 'updated_at', 'not_a_field',
];

describe('mass assignment is rejected on every write', () => {
  let a;
  let accountIdA;
  let other;
  let h;
  let entities;

  before(async () => {
    const acctA = await f.createAccount({ name: 'Mass A' });
    accountIdA = acctA.accountId;
    const acctB = await f.createAccount({ name: 'Mass B' });
    a = await f.buildStructure(acctA, 'A');
    other = await f.buildStructure(acctB, 'B');
    h = f.auth(a.token);
    entities = [
      { name: 'property',    table: 'property',    id: a.propertyId,   path: `/properties/${a.propertyId}`,        good: { description: 'updated text' } },
      { name: 'building',    table: 'building',    id: a.buildingId,   path: `/buildings/${a.buildingId}`,         good: { name: 'Renamed building' } },
      { name: 'floor',       table: 'floor',       id: a.floorId,      path: `/floors/${a.floorId}`,               good: { label: 'First floor' } },
      { name: 'meter group', table: 'meter_group', id: a.meterGroupId, path: `/meter-groups/${a.meterGroupId}`,    good: { name: 'Renamed meter' } },
      { name: 'room',        table: 'room',        id: a.roomId,       path: `/rooms/${a.roomId}`,                 good: { name: '102' } },
      { name: 'bed',         table: 'bed',         id: a.bedId,        path: `/beds/${a.bedId}`,                   good: { status: 'reserved' } },
    ];
  });
  after(f.cleanup);

  it('PATCH with a parent key, is_default, owner_account_id, an immutable or unknown field gives 400 and changes nothing', async () => {
    for (const entity of entities) {
      for (const key of FORBIDDEN) {
        for (const value of [1, 999999, 'x']) {
          const before = await f.snapshot(entity.table, entity.id);
          const res = await f.http().patch(`/api/v1${entity.path}`).set(h).send({ [key]: value });
          assert.equal(res.status, 400, `${entity.name} PATCH ${key}=${value} gave ${res.status}`);
          assert.equal(res.body.error, `field not allowed: ${key}`);
          assert.equal(await f.snapshot(entity.table, entity.id), before, `${entity.name} changed after PATCH ${key}`);
        }
      }
    }
  });

  it('a valid field mixed with a forbidden one is rejected as a whole', async () => {
    for (const entity of entities) {
      const before = await f.snapshot(entity.table, entity.id);
      const res = await f.http().patch(`/api/v1${entity.path}`).set(h).send({ ...entity.good, property_id: 1 });
      assert.equal(res.status, 400, entity.name);
      assert.equal(await f.snapshot(entity.table, entity.id), before, entity.name);
    }
  });

  it('re-parenting with the internal id of another account is refused', async () => {
    const [[otherProp]] = await f.fx.query('SELECT `id` FROM `property` WHERE `public_id` = ?', [other.propertyId]);
    const before = await f.snapshot('building', a.buildingId);
    const res = await f.http().patch(`/api/v1/buildings/${a.buildingId}`).set(h).send({ property_id: otherProp.id });
    assert.equal(res.status, 400);
    assert.equal(await f.snapshot('building', a.buildingId), before);
  });

  it('is_default on a building cannot be changed through PATCH', async () => {
    for (const value of [0, 1, true, false]) {
      const res = await f.http().patch(`/api/v1/buildings/${a.buildingId}`).set(h).send({ is_default: value });
      assert.equal(res.status, 400);
    }
    const structure = await f.http().get(`/api/v1/properties/${a.propertyId}/structure`).set(h);
    assert.equal(structure.body.buildings.find((b) => b.public_id === a.buildingId).is_default, true);
  });

  it('prototype pollution style keys and non object bodies are rejected', async () => {
    const proto = await f.http().patch(`/api/v1/properties/${a.propertyId}`).set(h)
      .set('Content-Type', 'application/json').send('{"name":"x","__proto__":{"admin":true}}');
    assert.equal(proto.status, 400);
    assert.match(proto.body.error, /^field not allowed: __proto__/);

    const arr = await f.http().patch(`/api/v1/properties/${a.propertyId}`).set(h)
      .set('Content-Type', 'application/json').send('[1,2]');
    assert.equal(arr.status, 400);
  });

  it('POST with a forbidden field gives 400 and creates nothing', async () => {
    const posts = [
      { path: '/properties', body: { name: 'New house', owner_account_id: 1 }, sql: 'SELECT COUNT(*) FROM `property` WHERE `owner_account_id` = ?' },
      { path: `/properties/${a.propertyId}/buildings`, body: { name: 'New building', is_default: 1 }, sql: 'SELECT COUNT(*) FROM `building` WHERE `owner_account_id` = ?' },
      { path: `/buildings/${a.buildingId}/floors`, body: { label: 'New floor', building_id: 1 }, sql: 'SELECT COUNT(*) FROM `floor` WHERE `owner_account_id` = ?' },
      { path: `/properties/${a.propertyId}/meter-groups`, body: { name: 'New meter', property_id: 1 }, sql: 'SELECT COUNT(*) FROM `meter_group` WHERE `owner_account_id` = ?' },
      { path: `/floors/${a.floorId}/rooms`, body: { name: '300', sharing_type: 'single', capacity: 1, base_rent_paise: 1, floor_id: 1 }, sql: 'SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?' },
      { path: `/rooms/${a.roomId}/beds`, body: { label: 'Z', room_id: 1 }, sql: 'SELECT COUNT(*) FROM `bed` WHERE `owner_account_id` = ?' },
    ];
    for (const post of posts) {
      const before = await f.count(post.sql, [accountIdA]);
      const res = await f.http().post(`/api/v1${post.path}`).set(h).send(post.body);
      assert.equal(res.status, 400, post.path);
      assert.match(res.body.error, /^field not allowed: /);
      assert.equal(await f.count(post.sql, [accountIdA]), before, `rows were created by ${post.path}`);
    }
  });

  it('valid PATCH requests still work and return the new value', async () => {
    const checks = [
      ['property', 'description', 'updated text', (b) => b.property.description],
      ['building', 'name', 'Renamed building', (b) => b.building.name],
      ['floor', 'label', 'First floor', (b) => b.floor.label],
      ['meter group', 'name', 'Renamed meter', (b) => b.meter_group.name],
      ['room', 'name', '102', (b) => b.room.name],
      ['bed', 'status', 'reserved', (b) => b.bed.status],
    ];
    for (const entity of entities) {
      const [, , expected, pick] = checks.find((c) => c[0] === entity.name);
      const res = await f.http().patch(`/api/v1${entity.path}`).set(h).send(entity.good);
      assert.equal(res.status, 200, entity.name);
      assert.equal(pick(res.body), expected, entity.name);
    }
  });
});
