'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');

after(f.closeAll);

// Makes the Nth statement matching `pattern` fail inside a transaction connection.
function failOnInsert(pattern, nth) {
  const realGetConnection = f.appPool.getConnection.bind(f.appPool);
  let seen = 0;
  mock.method(f.appPool, 'getConnection', async () => {
    const conn = await realGetConnection();
    const realQuery = conn.query.bind(conn);
    conn.query = async (sql, ...rest) => {
      if (typeof sql === 'string' && pattern.test(sql)) {
        seen += 1;
        if (seen === nth) throw new Error('forced failure for the test');
      }
      return realQuery(sql, ...rest);
    };
    return conn;
  });
}

describe('property validation and amenities', () => {
  let acct;
  let h;
  let propertyId;

  before(async () => {
    acct = await f.createAccount({ name: 'Props Co' });
    h = f.auth(f.tokenFor(acct));
    const res = await f.http().post('/api/v1/properties').set(h).send({ name: 'Validated House', type: 'pg' });
    propertyId = res.body.property.public_id;
  });
  after(f.cleanup);

  it('amenities as an array round trip on create, patch and read', async () => {
    const created = await f.http().post('/api/v1/properties').set(h).send({ name: 'Amenity House', type: 'pg', amenities: ['wifi', 'ac'] });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.property.amenities, ['wifi', 'ac']);

    const patched = await f.http().patch(`/api/v1/properties/${propertyId}`).set(h).send({ amenities: ['gym', 'laundry', 'cctv'] });
    assert.equal(patched.status, 200);
    assert.deepEqual(patched.body.property.amenities, ['gym', 'laundry', 'cctv']);

    const read = await f.http().get(`/api/v1/properties/${propertyId}`).set(h);
    assert.deepEqual(read.body.property.amenities, ['gym', 'laundry', 'cctv']);

    const empty = await f.http().patch(`/api/v1/properties/${propertyId}`).set(h).send({ amenities: [] });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.property.amenities, []);

    const cleared = await f.http().patch(`/api/v1/properties/${propertyId}`).set(h).send({ amenities: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.property.amenities, null);
  });

  it('PATCH applies the same validation as create', async () => {
    const bad = [
      { amenities: ['wifi', 5] },
      { amenities: 'wifi' },
      { pincode: '12345' },
      { pincode: 'abcdef' },
      { latitude: 91 },
      { latitude: 'north' },
      { longitude: -181 },
      { type: 'castle' },
      { gender_policy: 'robots' },
      { status: 'deleted' },
      { status: null },
      { name: '' },
      { name: null },
      { name: 'x'.repeat(192) },
      { city: { a: 1 } },
      { description: 42 },
    ];
    for (const body of bad) {
      const patch = await f.http().patch(`/api/v1/properties/${propertyId}`).set(h).send(body);
      assert.equal(patch.status, 400, `PATCH ${JSON.stringify(body)} gave ${patch.status}`);
      const create = await f.http().post('/api/v1/properties').set(h).send({ name: 'Create check', type: 'pg', ...body });
      assert.equal(create.status, 400, `POST ${JSON.stringify(body)} gave ${create.status}`);
    }
  });

  it('good values are accepted and stored', async () => {
    const res = await f.http().patch(`/api/v1/properties/${propertyId}`).set(h)
      .send({ pincode: '560001', latitude: 12.9716, longitude: 77.5946, city: 'Bengaluru', gender_policy: 'female' });
    assert.equal(res.status, 200);
    assert.equal(res.body.property.pincode, '560001');
    assert.equal(res.body.property.latitude, 12.9716);
    assert.equal(res.body.property.gender_policy, 'female');
  });

  it('type is required when creating a property: there is no silent default', async () => {
    const before = await f.count('SELECT COUNT(*) FROM `property` WHERE `owner_account_id` = ?', [acct.accountId]);
    for (const body of [{ name: 'No Type House' }, { name: 'Null Type', type: null }, { name: 'Empty Type', type: '' }, { name: 'Bad Type', type: 'castle' }]) {
      const res = await f.http().post('/api/v1/properties').set(h).send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error, 'type must be one of: pg, residential, hostel, independent_house, commercial, mixed_use, coworking');
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `property` WHERE `owner_account_id` = ?', [acct.accountId]), before, 'nothing was created');
    for (const type of ['pg', 'hostel', 'residential']) {
      const ok = await f.http().post('/api/v1/properties').set(h).send({ name: `Typed ${type}`, type });
      assert.equal(ok.status, 201, type);
      assert.equal(ok.body.property.type, type);
    }
    const patch = await f.http().patch(`/api/v1/properties/${propertyId}`).set(h).send({ description: 'type is not required on update' });
    assert.equal(patch.status, 200);
  });

  it('create reports a missing required field with the existing message', async () => {
    const res = await f.http().post('/api/v1/properties').set(h).send({ type: 'pg' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'name is required and must be a non-empty string');
  });
});

describe('rooms, meter groups and beds', () => {
  let a;
  let b;
  let h;
  let secondProperty;

  before(async () => {
    const acctA = await f.createAccount({ name: 'Rooms A' });
    const acctB = await f.createAccount({ name: 'Rooms B' });
    a = await f.buildStructure(acctA, 'A');
    b = await f.buildStructure(acctB, 'B');
    h = f.auth(a.token);

    const p2 = await f.http().post('/api/v1/properties').set(h).send({ name: 'Second House', type: 'pg' });
    const mg2 = await f.http().post(`/api/v1/properties/${p2.body.property.public_id}/meter-groups`).set(h).send({ name: 'Other property meter' });
    secondProperty = { propertyId: p2.body.property.public_id, meterGroupId: mg2.body.meter_group.public_id };
  });
  after(f.cleanup);

  const newRoom = (extra = {}) => ({ name: `R${Math.random().toString(36).slice(2, 7)}`, sharing_type: 'single', capacity: 1, base_rent_paise: 100000, ...extra });

  it('a meter group of another property or another account gives 404 on create and patch, and creates nothing', async () => {
    const roomsInProperty = () => f.count(
      'SELECT COUNT(*) FROM `room` r JOIN `floor` fl ON fl.id = r.floor_id JOIN `building` bl ON bl.id = fl.building_id JOIN `property` p ON p.id = bl.property_id WHERE p.public_id = ?',
      [a.propertyId]
    );
    const roomsBefore = await roomsInProperty();
    for (const foreign of [secondProperty.meterGroupId, b.meterGroupId]) {
      const res = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h).send(newRoom({ meter_group_id: foreign }));
      assert.equal(res.status, 404);
      assert.equal(res.body.error, 'meter group not found');

      const patch = await f.http().patch(`/api/v1/rooms/${a.roomId}`).set(h).send({ meter_group_id: foreign });
      assert.equal(patch.status, 404);
    }
    assert.equal(await roomsInProperty(), roomsBefore, 'no room was created');
    const room = await f.http().get(`/api/v1/rooms/${a.roomId}`).set(h);
    assert.equal(room.body.room.meter_group_public_id, a.meterGroupId, 'the room kept its own meter group');
  });

  it('a meter group of the same property works, and null detaches it', async () => {
    const created = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h).send(newRoom({ meter_group_id: a.meterGroupId }));
    assert.equal(created.status, 201);
    assert.equal(created.body.room.meter_group_public_id, a.meterGroupId);

    const detached = await f.http().patch(`/api/v1/rooms/${created.body.room.public_id}`).set(h).send({ meter_group_id: null });
    assert.equal(detached.status, 200);
    assert.equal(detached.body.room.meter_group_public_id, null);

    const attached = await f.http().patch(`/api/v1/rooms/${created.body.room.public_id}`).set(h).send({ meter_group_id: a.meterGroupId });
    assert.equal(attached.status, 200);
    assert.equal(attached.body.room.meter_group_public_id, a.meterGroupId);
  });

  it('creating a room makes its beds, in alpha or numeric style, or none', async () => {
    const alpha = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h).send(newRoom({ sharing_type: 'triple', capacity: 3 }));
    assert.deepEqual(alpha.body.beds.map((x) => x.label), ['A', 'B', 'C']);
    const numeric = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h).send(newRoom({ sharing_type: 'triple', capacity: 3, bedLabelStyle: 'numeric' }));
    assert.deepEqual(numeric.body.beds.map((x) => x.label), ['1', '2', '3']);
    const none = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h).send(newRoom({ capacity: 2, sharing_type: 'double', autoCreateBeds: false }));
    assert.deepEqual(none.body.beds, []);
  });

  it('a failure while creating the beds leaves no room and no beds behind', async () => {
    const name = 'ATOMIC-ROOM';
    const roomsBefore = await f.count('SELECT COUNT(*) FROM `room` WHERE `name` = ?', [name]);
    const bedsBefore = await f.count('SELECT COUNT(*) FROM `bed` b JOIN `room` r ON r.id = b.room_id JOIN `floor` fl ON fl.id = r.floor_id JOIN `building` bl ON bl.id = fl.building_id WHERE bl.property_id = (SELECT id FROM `property` WHERE public_id = ?)', [a.propertyId]);
    failOnInsert(/INSERT INTO `bed`/, 3);
    try {
      const res = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h)
        .send({ name, sharing_type: 'custom', capacity: 4, base_rent_paise: 100000 });
      assert.equal(res.status, 500);
      assert.equal(res.body.error, 'internal error');
    } finally {
      mock.restoreAll();
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `room` WHERE `name` = ?', [name]), roomsBefore, 'the room was rolled back');
    const bedsAfter = await f.count('SELECT COUNT(*) FROM `bed` b JOIN `room` r ON r.id = b.room_id JOIN `floor` fl ON fl.id = r.floor_id JOIN `building` bl ON bl.id = fl.building_id WHERE bl.property_id = (SELECT id FROM `property` WHERE public_id = ?)', [a.propertyId]);
    assert.equal(bedsAfter, bedsBefore, 'the beds were rolled back');

    const retry = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h)
      .send({ name, sharing_type: 'custom', capacity: 4, base_rent_paise: 100000 });
    assert.equal(retry.status, 201, 'the same room name works afterwards');
    assert.equal(retry.body.beds.length, 4);
  });

  it('a failure while creating the default building leaves no property behind', async () => {
    const before = await f.count('SELECT COUNT(*) FROM `property` WHERE `name` = ?', ['Atomic House']);
    failOnInsert(/INSERT INTO `building`/, 1);
    try {
      const res = await f.http().post('/api/v1/properties').set(h).send({ name: 'Atomic House', type: 'pg' });
      assert.equal(res.status, 500);
    } finally {
      mock.restoreAll();
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `property` WHERE `name` = ?', ['Atomic House']), before);
  });

  it('duplicate names keep their 409 messages', async () => {
    const room = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h).send({ name: '101', sharing_type: 'single', capacity: 1, base_rent_paise: 1 });
    assert.equal(room.status, 409);
    assert.equal(room.body.error, 'room name already exists on this floor');
    const floor = await f.http().post(`/api/v1/buildings/${a.buildingId}/floors`).set(h).send({ label: 'Ground' });
    assert.equal(floor.status, 409);
    assert.equal(floor.body.error, 'floor label already exists on this building');
    const building = await f.http().post(`/api/v1/properties/${a.propertyId}/buildings`).set(h).send({ name: 'Main Building' });
    assert.equal(building.status, 409);
    assert.equal(building.body.error, 'building name already exists on this property');
    const meter = await f.http().post(`/api/v1/properties/${a.propertyId}/meter-groups`).set(h).send({ name: 'A Meter' });
    assert.equal(meter.status, 409);
    assert.equal(meter.body.error, 'meter group name already exists on this property');
    const roomWithRoom = await f.http().post(`/api/v1/floors/${a.floorId}/rooms`).set(h)
      .send({ name: 'DUP-BED', sharing_type: 'triple', capacity: 3, base_rent_paise: 1, autoCreateBeds: false });
    const dupRoomId = roomWithRoom.body.room.public_id;
    assert.equal((await f.http().post(`/api/v1/rooms/${dupRoomId}/beds`).set(h).send({ label: 'A' })).status, 201);
    const bed = await f.http().post(`/api/v1/rooms/${dupRoomId}/beds`).set(h).send({ label: 'A' });
    assert.equal(bed.status, 409);
    assert.equal(bed.body.error, 'bed label already exists on this room');
  });
});

describe('deleting buildings', () => {
  let acct;
  let h;
  before(async () => {
    acct = await f.createAccount({ name: 'Delete Co' });
    h = f.auth(f.tokenFor(acct));
  });
  after(f.cleanup);

  async function propertyWithBuildings(extra) {
    const p = await f.http().post('/api/v1/properties').set(h).send({ name: `Del ${Math.random().toString(36).slice(2, 7)}`, type: 'pg' });
    const ids = [p.body.default_building.public_id];
    for (let i = 0; i < extra; i += 1) {
      const b = await f.http().post(`/api/v1/properties/${p.body.property.public_id}/buildings`).set(h).send({ name: `Extra ${i}` });
      ids.push(b.body.building.public_id);
    }
    return { propertyId: p.body.property.public_id, ids };
  }

  it('deleting the default building promotes another one', async () => {
    const { propertyId, ids } = await propertyWithBuildings(1);
    const res = await f.http().delete(`/api/v1/buildings/${ids[0]}`).set(h);
    assert.equal(res.status, 200);
    const list = await f.http().get(`/api/v1/properties/${propertyId}/buildings`).set(h);
    assert.equal(list.body.buildings.length, 1);
    assert.equal(list.body.buildings[0].is_default, true);
  });

  it('refuses to delete the last building', async () => {
    const { ids } = await propertyWithBuildings(0);
    const res = await f.http().delete(`/api/v1/buildings/${ids[0]}`).set(h);
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'a property must keep at least one building');
  });

  it('two deletes at the same time can never remove the last building', async () => {
    const { propertyId, ids } = await propertyWithBuildings(1);
    const results = await Promise.all(ids.map((id) => f.http().delete(`/api/v1/buildings/${id}`).set(h)));
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409]);
    const list = await f.http().get(`/api/v1/properties/${propertyId}/buildings`).set(h);
    assert.equal(list.body.buildings.length, 1);
    assert.equal(list.body.buildings[0].is_default, true);
  });
});
