'use strict';

const f = require('./helpers/fixtures');
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const tenancyHooks = require('../src/modules/properties/tenancyHooks');
const { effectiveBedRentPaise } = require('../src/utils/rent');
const { percentOf, buildOccupancy } = require('../src/utils/occupancy');

const API = '/api/v1';

after(f.closeAll);

// A property of the given type with its default building and one floor, through the API.
async function makeProperty(token, type, name = `T0 ${type} ${Math.random().toString(36).slice(2, 7)}`) {
  const h = f.auth(token);
  const prop = await f.http().post(`${API}/properties`).set(h).send({ name, type });
  assert.equal(prop.status, 201);
  const buildingId = prop.body.default_building.public_id;
  const floor = await f.http().post(`${API}/buildings/${buildingId}/floors`).set(h).send({ label: 'Ground', sort_order: 0 });
  assert.equal(floor.status, 201);
  return { propertyId: prop.body.property.public_id, buildingId, floorId: floor.body.floor.public_id };
}

const roomCount = (floorId) => f.count('SELECT COUNT(*) FROM `room` r JOIN `floor` fl ON fl.id = r.floor_id WHERE fl.public_id = ?', [floorId]);
const bedCountOf = (roomId) => f.count('SELECT COUNT(*) FROM `bed` b JOIN `room` r ON r.id = b.room_id WHERE r.public_id = ?', [roomId]);

describe('pure helpers', () => {
  it('effectiveBedRentPaise: the bed override wins, null falls back to the room rent', () => {
    const room = { base_rent_paise: 450000 };
    assert.equal(effectiveBedRentPaise({ rent_paise: 500000 }, room), 500000);
    assert.equal(effectiveBedRentPaise({ rent_paise: null }, room), 450000);
    assert.equal(effectiveBedRentPaise({}, room), 450000);
    assert.equal(effectiveBedRentPaise({ rent_paise: 0 }, room), 0, 'an override of zero is a real override');
    assert.equal(effectiveBedRentPaise({ rent_paise: '350000' }, room), 350000, 'a BIGINT that arrives as text');
    assert.equal(effectiveBedRentPaise({ rent_paise: null }, { base_rent_paise: '0' }), 0);
  });

  it('effectiveBedRentPaise refuses money that is not whole paise', () => {
    for (const bad of [-1, 1.5, NaN, 'abc']) {
      assert.throws(() => effectiveBedRentPaise({ rent_paise: bad }, { base_rent_paise: 100 }), RangeError, String(bad));
    }
    assert.throws(() => effectiveBedRentPaise({ rent_paise: null }, { base_rent_paise: 12.5 }), RangeError);
  });

  it('percentOf rounds half up with integer maths and is 0 for an empty total', () => {
    const cases = [[0, 0, 0], [0, 5, 0], [5, 5, 100], [1, 3, 33], [2, 3, 67], [1, 2, 50], [1, 8, 13], [3, 8, 38], [1, 6, 17], [1, 7, 14], [7, 8, 88], [1, 200, 1], [1, 400, 0]];
    for (const [occupied, total, expected] of cases) assert.equal(percentOf(occupied, total), expected, `${occupied} of ${total}`);
    for (const [o, t] of [[-1, 3], [1.5, 3], [1, -3], [1, 2.5]]) assert.throws(() => percentOf(o, t), RangeError);
  });

  it('buildOccupancy counts beds only in bed based units and units only in whole units, never together', () => {
    const rooms = [
      { id: 1, rent_basis: 'per_bed' }, { id: 2, rent_basis: 'per_bed' },
      { id: 3, rent_basis: 'per_flat', occupancy_status: 'vacant' }, { id: 4, rent_basis: 'per_flat', occupancy_status: 'occupied' },
      { id: 5, rent_basis: 'per_flat', occupancy_status: 'notice' },
    ];
    const beds = [
      { room_id: 1, status: 'occupied' }, { room_id: 1, status: 'vacant' }, { room_id: 2, status: 'reserved' },
      { room_id: 3, status: 'occupied' },
    ];
    const occ = buildOccupancy(rooms, beds);
    assert.deepEqual(occ.beds, { total: 3, occupied: 1, vacant: 1, reserved: 1, percent: 33 });
    assert.deepEqual(occ.units, { total: 3, occupied: 2, vacant: 1, percent: 67 }, 'a flat on notice is still occupied');
    assert.deepEqual(buildOccupancy([], []), { beds: { total: 0, occupied: 0, vacant: 0, reserved: 0, percent: 0 }, units: { total: 0, occupied: 0, vacant: 0, percent: 0 } });
  });
});

describe('creating flats and rooms', () => {
  let acct;
  let h;
  let pg;
  let hostel;
  let apartments;
  let mixed;

  before(async () => {
    acct = await f.createAccount({ name: 'Dual Co' });
    h = f.auth(f.tokenFor(acct));
    pg = await makeProperty(f.tokenFor(acct), 'pg');
    hostel = await makeProperty(f.tokenFor(acct), 'hostel');
    apartments = await makeProperty(f.tokenFor(acct), 'residential');
    mixed = await makeProperty(f.tokenFor(acct), 'mixed_use');
  });
  after(f.cleanup);

  const post = (floorId, body) => f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send(body);

  it('a residential property defaults to a whole flat: no beds, capacity is the occupant limit, details are stored', async () => {
    const res = await post(apartments.floorId, {
      name: '301', base_rent_paise: 1800000, capacity: 4, bhk: ' 2bhk ', area_sqft: 1050, furnishing: 'semi_furnished',
      autoCreateBeds: true, bedLabelStyle: 'numeric', sharing_type: 'double',
    });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body.beds, []);
    const room = res.body.room;
    assert.equal(room.rent_basis, 'per_flat');
    assert.equal(room.bhk, '2BHK', 'trimmed and stored upper case');
    assert.equal(room.area_sqft, 1050);
    assert.equal(room.furnishing, 'semi_furnished');
    assert.equal(room.capacity, 4);
    assert.equal(room.sharing_type, 'custom', 'a sent sharing_type is ignored for a flat');
    assert.equal(room.base_rent_paise, 1800000, 'the rent of the whole flat, in paise');
    assert.equal(await bedCountOf(room.public_id), 0, 'autoCreateBeds and bedLabelStyle are ignored');
  });

  it('PG and hostel properties default to beds in a room, with the beds created as before', async () => {
    for (const property of [pg, hostel]) {
      const res = await post(property.floorId, { name: '101', sharing_type: 'triple', capacity: 3, base_rent_paise: 600000 });
      assert.equal(res.status, 201);
      assert.equal(res.body.room.rent_basis, 'per_bed');
      assert.equal(res.body.room.bhk, null);
      assert.equal(res.body.room.area_sqft, null);
      assert.equal(res.body.room.furnishing, null);
      assert.deepEqual(res.body.beds.map((b) => b.label), ['A', 'B', 'C']);
      for (const bed of res.body.beds) {
        assert.equal(bed.rent_paise, null);
        assert.equal(bed.effective_rent_paise, 600000, 'no override, so the room rent');
      }
    }
  });

  it('a mixed use property takes beds and flats side by side, chosen by unit_category', async () => {
    const dorm = await post(mixed.floorId, { name: 'Dorm', unit_category: 'room', sharing_type: 'double', capacity: 2, base_rent_paise: 500000 });
    assert.equal(dorm.status, 201);
    assert.equal(dorm.body.room.rent_basis, 'per_bed');
    assert.equal(dorm.body.beds.length, 2);

    const annex = await post(mixed.floorId, { name: 'Annex Flat', unit_category: 'flat', base_rent_paise: 900000, bhk: '1BHK' });
    assert.equal(annex.status, 201);
    assert.equal(annex.body.room.rent_basis, 'per_flat');
    assert.equal(annex.body.room.capacity, 1, 'maximum occupants default to 1');
    assert.deepEqual(annex.body.beds, []);

    // The strict table: a PG holds no flats and an apartment building holds no beds
    assert.equal((await post(pg.floorId, { name: 'Annex Flat', unit_category: 'flat', base_rent_paise: 900000 })).status, 400);
    assert.equal((await post(apartments.floorId, { name: 'Dorm', rent_basis: 'per_bed', sharing_type: 'double', capacity: 2, base_rent_paise: 500000 })).status, 400);
  });

  it('flat capacity is 1 to 20 and the flat details are optional', async () => {
    const twenty = await post(apartments.floorId, { name: 'Big', base_rent_paise: 100, capacity: 20 });
    assert.equal(twenty.status, 201);
    const tooMany = await post(apartments.floorId, { name: 'Bigger', base_rent_paise: 100, capacity: 21 });
    assert.equal(tooMany.status, 400);
    assert.equal(tooMany.body.error, 'capacity must be an integer between 1 and 20 for a flat');
    const zero = await post(apartments.floorId, { name: 'Zero', base_rent_paise: 100, capacity: 0 });
    assert.equal(zero.status, 400);
    const plain = await post(apartments.floorId, { name: 'Plain', base_rent_paise: 100 });
    assert.equal(plain.status, 201);
    assert.equal(plain.body.room.bhk, null);
    assert.equal(plain.body.room.furnishing, null);
  });

  it('beds in a room still require sharing_type and capacity, with the old messages', async () => {
    const noSharing = await post(pg.floorId, { name: 'R-A', capacity: 2, base_rent_paise: 100 });
    assert.equal(noSharing.status, 400);
    assert.equal(noSharing.body.error, 'sharing_type must be one of: single, double, triple, four, custom');
    // A single, double, triple or four sharing room gets its capacity from the sharing type (Brick D1). Only a custom one still needs it.
    const noCapacity = await post(pg.floorId, { name: 'R-B', sharing_type: 'custom', base_rent_paise: 100 });
    assert.equal(noCapacity.status, 400);
    assert.equal(noCapacity.body.error, 'capacity must be an integer between 1 and 100');
    const noRent = await post(pg.floorId, { name: 'R-C', sharing_type: 'custom', capacity: 1 });
    assert.equal(noRent.status, 400);
    assert.equal(noRent.body.error, 'base_rent_paise must be a non-negative integer (paise)');
    // A single, double, triple or four room with no rent asks for the rate card, by name (Brick D1).
    const noCard = await post(pg.floorId, { name: 'R-D', sharing_type: 'single' });
    assert.equal(noCard.status, 400);
    assert.match(noCard.body.error, /no rent is set for single sharing: set it in Property settings, Rate card/);
    assert.equal(await f.count('SELECT COUNT(*) FROM `room` WHERE `name` IN (?, ?, ?) AND `owner_account_id` = ?', ['R-A', 'R-B', 'R-C', acct.accountId]), 0);
  });

  it('a per_bed room refuses bhk, area_sqft and furnishing, on create and on patch, even with null', async () => {
    for (const [field, value] of [['bhk', '2BHK'], ['area_sqft', 900], ['furnishing', 'unfurnished'], ['bhk', null], ['area_sqft', null], ['furnishing', null]]) {
      const before = await roomCount(pg.floorId);
      const created = await post(pg.floorId, { name: `X-${field}`, sharing_type: 'single', capacity: 1, base_rent_paise: 100, [field]: value });
      assert.equal(created.status, 400, `create with ${field}`);
      assert.equal(created.body.error, `field not allowed for per_bed rooms: ${field}`);
      assert.equal(await roomCount(pg.floorId), before, 'nothing created');
    }
    const explicit = await post(mixed.floorId, { name: 'X-explicit', unit_category: 'room', rent_basis: 'per_bed', sharing_type: 'single', capacity: 1, base_rent_paise: 100, bhk: '1BHK' });
    assert.equal(explicit.status, 400);
    assert.equal(explicit.body.error, 'field not allowed for per_bed rooms: bhk');

    const room = await post(pg.floorId, { name: 'Patchable', sharing_type: 'single', capacity: 1, base_rent_paise: 100 });
    const id = room.body.room.public_id;
    for (const field of ['bhk', 'area_sqft', 'furnishing']) {
      const res = await f.http().patch(`${API}/rooms/${id}`).set(h).send({ [field]: field === 'area_sqft' ? 900 : field === 'bhk' ? '2BHK' : 'unfurnished' });
      assert.equal(res.status, 400, `patch ${field}`);
      assert.equal(res.body.error, `field not allowed for per_bed rooms: ${field}`);
    }
  });

  it('bhk, area and furnishing are validated', async () => {
    const base = { base_rent_paise: 100 };
    const ok = await post(apartments.floorId, { ...base, name: 'V-ok', bhk: '1 rk' });
    assert.equal(ok.body.room.bhk, '1 RK');
    const plus = await post(apartments.floorId, { ...base, name: 'V-plus', bhk: '3+1' });
    assert.equal(plus.status, 201);
    for (const bad of [{ bhk: '2BHK!' }, { bhk: '' }, { bhk: '   ' }, { bhk: 'A'.repeat(21) }, { bhk: 5 }, { bhk: ['2BHK'] },
      { area_sqft: 0 }, { area_sqft: 100001 }, { area_sqft: 1.5 }, { area_sqft: '1050' }, { area_sqft: -3 },
      { furnishing: 'luxury' }, { furnishing: 3 }, { rent_basis: 'per_room' }, { rent_basis: null }]) {
      const res = await post(apartments.floorId, { ...base, name: `V-${Math.random().toString(36).slice(2, 7)}`, ...bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    const edge = await post(apartments.floorId, { ...base, name: 'V-edge', area_sqft: 100000, bhk: 'A'.repeat(20) });
    assert.equal(edge.status, 201);
    const one = await post(apartments.floorId, { ...base, name: 'V-one', area_sqft: 1 });
    assert.equal(one.status, 201);
  });

  it('the old room rules still hold for flats: duplicate names, meter group scope, strict fields', async () => {
    const dup = await post(apartments.floorId, { name: '301', base_rent_paise: 100 });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'room name already exists on this floor');
    for (const key of ['floor_id', 'owner_account_id', 'id', 'public_id', 'is_default', 'unknown_thing']) {
      const res = await post(apartments.floorId, { name: `S-${key}`, base_rent_paise: 100, [key]: 1 });
      assert.equal(res.status, 400, key);
      assert.equal(res.body.error, `field not allowed: ${key}`);
    }
    const meter = await f.http().post(`${API}/properties/${pg.propertyId}/meter-groups`).set(h).send({ name: 'Other property meter' });
    const wrongMeter = await post(apartments.floorId, { name: 'S-meter', base_rent_paise: 100, meter_group_id: meter.body.meter_group.public_id });
    assert.equal(wrongMeter.status, 404);
  });
});

describe('beds, bed rent and changing the rent basis', () => {
  let acct;
  let h;
  let apartments;
  let pg;

  before(async () => {
    acct = await f.createAccount({ name: 'Basis Co' });
    h = f.auth(f.tokenFor(acct));
    // Beds and flats can only share a property when it is mixed use, so both helpers below use the same one.
    const mixed = await makeProperty(f.tokenFor(acct), 'mixed_use');
    pg = mixed;
    apartments = mixed;
  });
  after(f.cleanup);

  const post = (floorId, body) => f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send(body);
  const patchRoom = (id, body) => f.http().patch(`${API}/rooms/${id}`).set(h).send(body);
  let n = 0;
  const bedRoom = async (capacity = 2, autoCreateBeds = true) => {
    n += 1;
    const res = await post(pg.floorId, { name: `B${n}`, unit_category: 'room', sharing_type: 'custom', capacity, base_rent_paise: 400000, autoCreateBeds });
    assert.equal(res.status, 201);
    return res.body;
  };
  const flat = async (extra = {}) => {
    n += 1;
    const res = await post(apartments.floorId, { name: `F${n}`, unit_category: 'flat', base_rent_paise: 1500000, capacity: 3, bhk: '2BHK', area_sqft: 900, furnishing: 'unfurnished', ...extra });
    assert.equal(res.status, 201);
    return res.body.room;
  };

  it('adding a bed to a flat is a 409 and creates nothing', async () => {
    const room = await flat();
    for (const body of [{ label: 'A' }, { label: 'B', rent_paise: 100 }]) {
      const res = await f.http().post(`${API}/rooms/${room.public_id}/beds`).set(h).send(body);
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'a flat has no beds');
    }
    assert.equal(await bedCountOf(room.public_id), 0);
  });

  it('a bed can carry its own rent: override and effective rent, null clears it, bad values are 400', async () => {
    const { room } = await bedRoom(3, false);
    const add = (body) => f.http().post(`${API}/rooms/${room.public_id}/beds`).set(h).send(body);

    const plain = await add({ label: 'A' });
    assert.equal(plain.status, 201);
    assert.equal(plain.body.bed.rent_paise, null);
    assert.equal(plain.body.bed.effective_rent_paise, 400000);

    const upper = await add({ label: 'B', rent_paise: 450000 });
    assert.equal(upper.status, 201);
    assert.equal(upper.body.bed.rent_paise, 450000);
    assert.equal(upper.body.bed.effective_rent_paise, 450000);

    const freeBed = await add({ label: 'C', rent_paise: 0 });
    assert.equal(freeBed.body.bed.effective_rent_paise, 0, 'zero is allowed, it is not the same as no override');

    const patched = await f.http().patch(`${API}/beds/${plain.body.bed.public_id}`).set(h).send({ rent_paise: 425000 });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.bed.rent_paise, 425000);
    assert.equal(patched.body.bed.effective_rent_paise, 425000);
    const cleared = await f.http().patch(`${API}/beds/${plain.body.bed.public_id}`).set(h).send({ rent_paise: null });
    assert.equal(cleared.body.bed.rent_paise, null);
    assert.equal(cleared.body.bed.effective_rent_paise, 400000);

    const roomAfter = await f.http().get(`${API}/rooms/${room.public_id}`).set(h);
    assert.equal(roomAfter.body.room.base_rent_paise, 400000, 'the room rent never changes');
    assert.deepEqual(roomAfter.body.beds.map((b) => [b.label, b.effective_rent_paise]), [['A', 400000], ['B', 450000], ['C', 0]]);
    const listed = await f.http().get(`${API}/rooms/${room.public_id}/beds`).set(h);
    assert.ok(listed.body.beds.every((b) => 'rent_paise' in b && 'effective_rent_paise' in b));

    for (const bad of [-1, 1.5, '100', true, [], {}]) {
      assert.equal((await f.http().patch(`${API}/beds/${plain.body.bed.public_id}`).set(h).send({ rent_paise: bad })).status, 400, `patch ${JSON.stringify(bad)}`);
    }
    const room2 = await bedRoom(2, false);
    for (const bad of [-100, 99.5, '5000']) {
      assert.equal((await f.http().post(`${API}/rooms/${room2.room.public_id}/beds`).set(h).send({ label: 'Z', rent_paise: bad })).status, 400, `create ${JSON.stringify(bad)}`);
    }
    assert.equal(await bedCountOf(room2.room.public_id), 0);
  });

  it('a room with beds cannot become a flat until the beds are removed', async () => {
    const { room, beds } = await bedRoom(2);
    const refused = await patchRoom(room.public_id, { unit_category: 'flat', rent_basis: 'per_flat' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'this room has beds, remove the beds first');
    const unchanged = await f.http().get(`${API}/rooms/${room.public_id}`).set(h);
    assert.equal(unchanged.body.room.rent_basis, 'per_bed');
    assert.equal(unchanged.body.beds.length, 2);

    for (const bed of beds) assert.equal((await f.http().delete(`${API}/beds/${bed.public_id}`).set(h)).status, 200);
    const ok = await patchRoom(room.public_id, { unit_category: 'flat', rent_basis: 'per_flat', bhk: '1BHK', area_sqft: 500 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.room.rent_basis, 'per_flat');
    assert.equal(ok.body.room.sharing_type, 'custom');
    assert.equal(ok.body.room.bhk, '1BHK');
  });

  it('a flat can become a room with beds: flat details are cleared and no beds are created', async () => {
    const room = await flat();
    const res = await patchRoom(room.public_id, { unit_category: 'room', rent_basis: 'per_bed', sharing_type: 'double', capacity: 2 });
    assert.equal(res.status, 200);
    assert.equal(res.body.room.rent_basis, 'per_bed');
    assert.equal(res.body.room.bhk, null);
    assert.equal(res.body.room.area_sqft, null);
    assert.equal(res.body.room.furnishing, null);
    assert.equal(res.body.room.sharing_type, 'double');
    assert.equal(await bedCountOf(room.public_id), 0, 'the owner adds the beds');
    const bed = await f.http().post(`${API}/rooms/${room.public_id}/beds`).set(h).send({ label: 'A' });
    assert.equal(bed.status, 201);

    const again = await flat();
    const withDetails = await patchRoom(again.public_id, { unit_category: 'room', rent_basis: 'per_bed', bhk: '2BHK' });
    assert.equal(withDetails.status, 400);
    assert.equal(withDetails.body.error, 'field not allowed for per_bed rooms: bhk');
    const stillFlat = await f.http().get(`${API}/rooms/${again.public_id}`).set(h);
    assert.equal(stillFlat.body.room.rent_basis, 'per_flat');
    assert.equal(stillFlat.body.room.bhk, '2BHK');
  });

  it('tenancy history blocks any change of basis, through the hook that Brick T1 will fill in', async () => {
    const { room } = await bedRoom(1, false);
    const flatRoom = await flat();
    assert.equal(await tenancyHooks.roomHasTenancyHistory(acct.accountId, 1, null), false, 'no history until T1 exists');
    mock.method(tenancyHooks, 'roomHasTenancyHistory', async () => true);
    try {
      const toFlat = await patchRoom(room.public_id, { unit_category: 'flat', rent_basis: 'per_flat' });
      assert.equal(toFlat.status, 409);
      assert.match(toFlat.body.error, /tenancy history/);
      const toBeds = await patchRoom(flatRoom.public_id, { unit_category: 'room', rent_basis: 'per_bed' });
      assert.equal(toBeds.status, 409);
      assert.match(toBeds.body.error, /tenancy history/);
      const sameBasis = await patchRoom(flatRoom.public_id, { rent_basis: 'per_flat', area_sqft: 950 });
      assert.equal(sameBasis.status, 200, 'editing a flat without changing the basis is fine');
    } finally {
      mock.restoreAll();
    }
    const after = await f.http().get(`${API}/rooms/${room.public_id}`).set(h);
    assert.equal(after.body.room.rent_basis, 'per_bed');
  });

  it('flat edits: occupants 1 to 20, sharing_type ignored, details can be cleared with null', async () => {
    const room = await flat();
    const id = room.public_id;
    assert.equal((await patchRoom(id, { capacity: 21 })).status, 400);
    assert.equal((await patchRoom(id, { capacity: 0 })).status, 400);
    const five = await patchRoom(id, { capacity: 5, sharing_type: 'single', base_rent_paise: 1750000 });
    assert.equal(five.status, 200);
    assert.equal(five.body.room.capacity, 5);
    assert.equal(five.body.room.sharing_type, 'custom');
    assert.equal(five.body.room.base_rent_paise, 1750000);
    const cleared = await patchRoom(id, { bhk: null, area_sqft: null, furnishing: null });
    assert.equal(cleared.status, 200);
    assert.deepEqual([cleared.body.room.bhk, cleared.body.room.area_sqft, cleared.body.room.furnishing], [null, null, null]);

    const { room: bigBedRoom } = await bedRoom(30, false);
    const needsCapacity = await patchRoom(bigBedRoom.public_id, { unit_category: 'flat', rent_basis: 'per_flat' });
    assert.equal(needsCapacity.status, 400);
    assert.equal(needsCapacity.body.error, 'capacity must be an integer between 1 and 20 for a flat');
    assert.equal((await patchRoom(bigBedRoom.public_id, { unit_category: 'flat', rent_basis: 'per_flat', capacity: 6 })).status, 200);
  });

  it('parent keys can still never be changed on a flat', async () => {
    const room = await flat();
    for (const key of ['floor_id', 'property_id', 'building_id', 'owner_account_id', 'id', 'public_id', 'is_default', 'room_id']) {
      const res = await patchRoom(room.public_id, { [key]: 1 });
      assert.equal(res.status, 400, key);
      assert.equal(res.body.error, `field not allowed: ${key}`);
    }
  });

  it('deleting a flat works like deleting a room', async () => {
    const room = await flat();
    assert.equal((await f.http().delete(`${API}/rooms/${room.public_id}`).set(h)).status, 200);
    assert.equal((await f.http().get(`${API}/rooms/${room.public_id}`).set(h)).status, 404);
  });
});

describe('structure and occupancy', () => {
  let acct;
  let h;
  const get = (propertyId) => f.http().get(`${API}/properties/${propertyId}/structure`).set(h);

  before(async () => {
    acct = await f.createAccount({ name: 'Occupancy Co' });
    h = f.auth(f.tokenFor(acct));
  });
  after(f.cleanup);

  const rooms = (body) => body.buildings.flatMap((b) => b.floors.flatMap((fl) => fl.rooms));

  it('a mixed property reports beds and units separately with whole percentages', async () => {
    const p = await makeProperty(f.tokenFor(acct), 'mixed_use');
    const room = await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h)
      .send({ name: 'Dorm', unit_category: 'room', rent_basis: 'per_bed', sharing_type: 'triple', capacity: 3, base_rent_paise: 500000 });
    const [bedA, bedB] = room.body.beds;
    // A bed becomes occupied through a tenancy (Brick T1), so these occupancy tests set the status in the database directly.
    await f.fx.query("UPDATE `bed` SET `status` = 'occupied' WHERE `public_id` = ?", [bedA.public_id]);
    assert.equal((await f.http().patch(`${API}/beds/${bedB.public_id}`).set(h).send({ status: 'reserved', rent_paise: 520000 })).status, 200);
    for (const name of ['301', '302']) {
      assert.equal((await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send({ name, unit_category: 'flat', base_rent_paise: 1800000, bhk: '2BHK', area_sqft: 1050, furnishing: 'semi_furnished', capacity: 4 })).status, 201);
    }

    const res = await get(p.propertyId);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['buildings', 'meter_groups', 'occupancy', 'property']);
    assert.deepEqual(res.body.occupancy.beds, { total: 3, occupied: 1, vacant: 1, reserved: 1, percent: 33 });
    assert.deepEqual(res.body.occupancy.units, { total: 2, occupied: 0, vacant: 2, percent: 0 });

    const all = rooms(res.body);
    const flatRoom = all.find((r) => r.name === '301');
    assert.equal(flatRoom.rent_basis, 'per_flat');
    assert.equal(flatRoom.bhk, '2BHK');
    assert.equal(flatRoom.area_sqft, 1050);
    assert.equal(flatRoom.furnishing, 'semi_furnished');
    assert.equal(flatRoom.occupancy_status, 'vacant');
    assert.equal(flatRoom.tenant, null);
    assert.deepEqual(flatRoom.beds, []);
    const dorm = all.find((r) => r.name === 'Dorm');
    assert.equal(dorm.rent_basis, 'per_bed');
    assert.equal(dorm.occupancy_status, 'vacant');
    assert.equal(dorm.tenant, null);
    assert.deepEqual(dorm.beds.map((b) => [b.label, b.rent_paise, b.effective_rent_paise]), [['A', null, 500000], ['B', 520000, 520000], ['C', null, 500000]]);
  });

  it('percentages are whole numbers rounded half up and flats are never added to beds', async () => {
    const p = await makeProperty(f.tokenFor(acct), 'pg');
    const room = await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send({ name: 'Big', sharing_type: 'custom', capacity: 8, base_rent_paise: 100 });
    await f.fx.query("UPDATE `bed` SET `status` = 'occupied' WHERE `public_id` = ?", [room.body.beds[0].public_id]);
    const one = await get(p.propertyId);
    assert.deepEqual(one.body.occupancy.beds, { total: 8, occupied: 1, vacant: 7, reserved: 0, percent: 13 }, '12.5 percent rounds up to 13');
    assert.deepEqual(one.body.occupancy.units, { total: 0, occupied: 0, vacant: 0, percent: 0 });

    const apts = await makeProperty(f.tokenFor(acct), 'residential');
    for (const name of ['1', '2', '3']) await f.http().post(`${API}/floors/${apts.floorId}/rooms`).set(h).send({ name, base_rent_paise: 100 });
    const flatsOnly = await get(apts.propertyId);
    assert.deepEqual(flatsOnly.body.occupancy.beds, { total: 0, occupied: 0, vacant: 0, reserved: 0, percent: 0 });
    assert.deepEqual(flatsOnly.body.occupancy.units, { total: 3, occupied: 0, vacant: 3, percent: 0 });

    const empty = await makeProperty(f.tokenFor(acct), 'pg');
    const none = await get(empty.propertyId);
    assert.equal(none.body.occupancy.beds.percent, 0);
    assert.equal(none.body.occupancy.units.percent, 0);
  });

  it('existing structure fields are unchanged for a plain PG room', async () => {
    const p = await makeProperty(f.tokenFor(acct), 'pg');
    await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send({ name: '101', sharing_type: 'double', capacity: 2, base_rent_paise: 650000 });
    const res = await get(p.propertyId);
    const room = rooms(res.body)[0];
    for (const key of ['public_id', 'name', 'sharing_type', 'capacity', 'base_rent_paise', 'status', 'meter_group_public_id', 'created_at', 'beds']) assert.ok(key in room, key);
    for (const key of ['public_id', 'label', 'status', 'created_at']) assert.ok(key in room.beds[0], key);
    assert.equal(room.sharing_type, 'double');
    assert.equal(room.base_rent_paise, 650000);
  });
});

describe('isolation and audit of the new fields', () => {
  let a;
  let b;
  let acctA;
  let hA;
  let hB;
  let apartments;
  let flatId;
  let bedRoomId;
  let bedId;

  before(async () => {
    acctA = await f.createAccount({ name: 'Iso Dual A' });
    const acctB = await f.createAccount({ name: 'Iso Dual B' });
    a = f.tokenFor(acctA);
    b = f.tokenFor(acctB);
    hA = f.auth(a);
    hB = f.auth(b);
    apartments = await makeProperty(a, 'mixed_use');
    const flat = await f.http().post(`${API}/floors/${apartments.floorId}/rooms`).set(hA)
      .send({ name: '301', unit_category: 'flat', base_rent_paise: 1800000, capacity: 4, bhk: '2BHK', area_sqft: 1050, furnishing: 'semi_furnished' });
    flatId = flat.body.room.public_id;
    const room = await f.http().post(`${API}/floors/${apartments.floorId}/rooms`).set(hA)
      .send({ name: 'Dorm', unit_category: 'room', rent_basis: 'per_bed', sharing_type: 'double', capacity: 2, base_rent_paise: 400000 });
    bedRoomId = room.body.room.public_id;
    bedId = room.body.beds[0].public_id;
  });
  after(f.cleanup);

  it('another account cannot read, patch, extend or delete a flat, a bed rent or the structure', async () => {
    const before = await f.snapshot('room', flatId);
    const bedBefore = await f.snapshot('bed', bedId);
    const calls = [
      f.http().get(`${API}/rooms/${flatId}`).set(hB),
      f.http().patch(`${API}/rooms/${flatId}`).set(hB).send({ bhk: '3BHK', area_sqft: 1, rent_basis: 'per_bed' }),
      f.http().post(`${API}/rooms/${flatId}/beds`).set(hB).send({ label: 'A' }),
      f.http().delete(`${API}/rooms/${flatId}`).set(hB),
      f.http().patch(`${API}/beds/${bedId}`).set(hB).send({ rent_paise: 1 }),
      f.http().post(`${API}/rooms/${bedRoomId}/beds`).set(hB).send({ label: 'Z', rent_paise: 5 }),
      f.http().get(`${API}/properties/${apartments.propertyId}/structure`).set(hB),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 404);
    assert.equal(await f.snapshot('room', flatId), before);
    assert.equal(await f.snapshot('bed', bedId), bedBefore);

    const mine = await makeProperty(b, 'residential');
    const own = await f.http().get(`${API}/properties/${mine.propertyId}/structure`).set(hB);
    assert.equal(own.body.occupancy.units.total, 0, 'account B sees none of account A flats');
  });

  it('the audit rows for a flat carry the new fields, and for a basis switch and a bed rent', async () => {
    const rows = async (entityId) => {
      const [r] = await f.fx.query('SELECT `action`, `summary`, `changes` FROM `activity_log` WHERE `owner_account_id` = ? AND `entity_public_id` = ? ORDER BY `id`', [acctA.accountId, entityId]);
      return r;
    };
    const created = (await rows(flatId))[0];
    assert.equal(created.action, 'room.create');
    assert.equal(created.summary, 'Added flat "301"');
    assert.deepEqual(created.changes.rent_basis, { from: null, to: 'per_flat' });
    assert.deepEqual(created.changes.bhk, { from: null, to: '2BHK' });
    assert.deepEqual(created.changes.area_sqft, { from: null, to: 1050 });
    assert.deepEqual(created.changes.furnishing, { from: null, to: 'semi_furnished' });
    assert.deepEqual(created.changes.capacity, { from: null, to: 4 });
    assert.deepEqual(created.changes.base_rent_paise, { from: null, to: 1800000 });
    assert.deepEqual(created.changes.sharing_type, { from: null, to: 'custom' });

    assert.equal((await f.http().patch(`${API}/rooms/${flatId}`).set(hA).send({ bhk: '3BHK', area_sqft: 1200 })).status, 200);
    assert.equal((await f.http().patch(`${API}/rooms/${flatId}`).set(hA).send({ unit_category: 'room', rent_basis: 'per_bed', sharing_type: 'single', capacity: 1 })).status, 200);
    const list = await rows(flatId);
    assert.deepEqual(list.map((r) => r.action), ['room.create', 'room.update', 'room.update']);
    assert.deepEqual(list[1].changes, { bhk: { from: '2BHK', to: '3BHK' }, area_sqft: { from: 1050, to: 1200 } });
    assert.deepEqual(list[2].changes.rent_basis, { from: 'per_flat', to: 'per_bed' });
    assert.deepEqual(list[2].changes.bhk, { from: '3BHK', to: null });
    assert.deepEqual(list[2].changes.area_sqft, { from: 1200, to: null });
    assert.deepEqual(list[2].changes.furnishing, { from: 'semi_furnished', to: null });
    assert.deepEqual(list[2].changes.sharing_type, { from: 'custom', to: 'single' });

    assert.equal((await f.http().patch(`${API}/beds/${bedId}`).set(hA).send({ rent_paise: 425000 })).status, 200);
    const bedRows = await rows(bedId);
    assert.equal(bedRows[bedRows.length - 1].action, 'bed.update');
    assert.deepEqual(bedRows[bedRows.length - 1].changes, { rent_paise: { from: null, to: 425000 } });

    const empty = await f.http().post(`${API}/floors/${apartments.floorId}/rooms`).set(hA)
      .send({ name: 'Dorm 2', unit_category: 'room', rent_basis: 'per_bed', sharing_type: 'single', capacity: 1, base_rent_paise: 400000, autoCreateBeds: false });
    const newBed = await f.http().post(`${API}/rooms/${empty.body.room.public_id}/beds`).set(hA).send({ label: 'Q', rent_paise: 390000 });
    assert.equal(newBed.status, 201);
    const created2 = (await rows(newBed.body.bed.public_id))[0];
    assert.deepEqual(created2.changes.rent_paise, { from: null, to: 390000 });
  });
});
