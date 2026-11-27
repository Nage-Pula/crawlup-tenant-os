'use strict';

// Brick U6, part 1: managing units and properties. Who may hide and delete, what the history rules say, and the bed hold.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { f, call, must, buildWorld, makeTenant, makeTenancy, makeProperty, clock } = require('./helpers/world');

after(async () => {
  clock(null);
  await f.closeAll();
});

describe('property: hide and delete are owner only, a rename is for staff too', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Mp');
  });
  after(f.cleanup);

  it('staff can rename a property and edit its address, but not hide it, show it or delete it', async () => {
    const ok = await w.s.patch(`/properties/${w.com.propertyId}`, { name: 'Staff Renamed Complex', city: 'Pune' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.property.name, 'Staff Renamed Complex');
    for (const status of ['inactive', 'active']) {
      const res = await w.s.patch(`/properties/${w.com.propertyId}`, { status });
      assert.equal(res.status, 403, status);
    }
    assert.equal((await w.s.patch(`/properties/${w.com.propertyId}`, { name: 'Again', status: 'inactive' })).status, 403, 'a mixed body is refused whole');
    assert.equal((await w.s.del(`/properties/${w.com.propertyId}`)).status, 403);
    const [[row]] = await f.fx.query('SELECT `name`, `status` FROM `property` WHERE `public_id` = ?', [w.com.propertyId]);
    assert.deepEqual({ name: row.name, status: row.status }, { name: 'Staff Renamed Complex', status: 'active' });
  });

  it('the owner hides and shows a property and edits its name and address', async () => {
    const hid = await w.o.patch(`/properties/${w.com.propertyId}`, { status: 'inactive' });
    assert.equal(hid.status, 200);
    assert.equal(hid.body.property.status, 'inactive');
    const listed = (await w.o.get('/properties')).body.properties.find((p) => p.public_id === w.com.propertyId);
    assert.equal(listed.status, 'inactive', 'the list still carries it, with its status, so the app can group it');
    assert.equal((await w.o.patch(`/properties/${w.com.propertyId}`, { status: 'active' })).status, 200);
    const renamed = await w.o.patch(`/properties/${w.com.propertyId}`, { name: 'Renamed By Owner', city: 'Hyderabad', pincode: '500081', address_line: '12 Main Road' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.property.name, 'Renamed By Owner');
    assert.equal(renamed.body.property.pincode, '500081');
  });

  it('a property with an open tenancy can not be hidden; once the tenancy ends it can', async () => {
    const tenant = await makeTenant(w.o);
    const tenancy = await makeTenancy(w.o, tenant.public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    const res = await w.o.patch(`/properties/${w.apt.propertyId}`, { status: 'inactive' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'this property has 1 open tenancy, end it before marking the property inactive');
    const [[row]] = await f.fx.query('SELECT `status` FROM `property` WHERE `public_id` = ?', [w.apt.propertyId]);
    assert.equal(row.status, 'active');
    const second = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flat2Id, start_date: '2026-03-01' });
    assert.match((await w.o.patch(`/properties/${w.apt.propertyId}`, { status: 'inactive' })).body.error, /has 2 open tenancies, end them/);
    for (const t of [tenancy, second]) must(await w.o.post(`/tenancies/${t.public_id}/end`, { end_date: '2026-03-10' }), 200);
    const now = await w.o.patch(`/properties/${w.apt.propertyId}`, { status: 'inactive' });
    assert.equal(now.status, 200, JSON.stringify(now.body));
    assert.equal((await w.o.patch(`/properties/${w.apt.propertyId}`, { status: 'active' })).status, 200);
  });

  it('deleting a property: gone when it never had a tenant, a 409 with the reason and the advice when it did', async () => {
    const fresh = await makeProperty(w.o, 'Never Used', 'pg');
    const gone = await w.o.del(`/properties/${fresh.propertyId}`);
    assert.equal(gone.status, 200);
    assert.deepEqual(gone.body, { deleted: true });
    assert.equal((await w.o.get(`/properties/${fresh.propertyId}`)).status, 404);
    const history = await w.o.del(`/properties/${w.apt.propertyId}`);
    assert.equal(history.status, 409);
    assert.equal(history.body.error, 'this property has tenancy history and can not be deleted, set it to inactive instead');
  });
});

describe('units: inactive, active, delete at every level', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Mu');
  });
  after(f.cleanup);

  it('staff and owner both mark a unit inactive and active again; the unit shows its status in the structure', async () => {
    for (const api of [w.s, w.o]) {
      const off = await api.patch(`/rooms/${w.apt.flatId}`, { status: 'inactive' });
      assert.equal(off.status, 200, JSON.stringify(off.body));
      assert.equal(off.body.room.status, 'inactive');
      const structure = (await api.get(`/properties/${w.apt.propertyId}/structure`)).body;
      const room = structure.buildings[0].floors[0].rooms.find((r) => r.public_id === w.apt.flatId);
      assert.equal(room.status, 'inactive');
      assert.equal((await api.patch(`/rooms/${w.apt.flatId}`, { status: 'active' })).status, 200);
    }
  });

  it('a unit with an open tenancy can not be hidden, a bed room as well; ended tenancies do not block it', async () => {
    const t1 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { room_id: w.apt.flatId, start_date: '2026-03-01' });
    const flat = await w.s.patch(`/rooms/${w.apt.flatId}`, { status: 'inactive' });
    assert.equal(flat.status, 409);
    assert.equal(flat.body.error, 'this unit has 1 open tenancy, end it before marking it inactive');
    const t2 = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const room = await w.o.patch(`/rooms/${w.pg.roomId}`, { status: 'inactive' });
    assert.equal(room.status, 409);
    assert.match(room.body.error, /^this unit has 1 open tenancy, end it before marking it inactive$|^this room has 1 open tenancy/);
    must(await w.o.post(`/tenancies/${t1.public_id}/end`, { end_date: '2026-03-10' }), 200);
    assert.equal((await w.o.patch(`/rooms/${w.apt.flatId}`, { status: 'inactive' })).status, 200, 'an ended tenancy does not block hiding');
    assert.equal((await w.o.patch(`/rooms/${w.apt.flatId}`, { status: 'active' })).status, 200);
    must(await w.o.post(`/tenancies/${t2.public_id}/end`, { end_date: '2026-03-10' }), 200);
  });

  it('an inactive unit takes no tenancy and comes back when set active', async () => {
    assert.equal((await w.o.patch(`/rooms/${w.apt.flat2Id}`, { status: 'inactive' })).status, 200);
    const tenant = (await makeTenant(w.o)).public_id;
    assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: tenant, room_id: w.apt.flat2Id, start_date: '2026-03-01' })).status, 409);
    assert.equal((await w.o.patch(`/rooms/${w.apt.flat2Id}`, { status: 'active' })).status, 200);
    assert.equal((await w.o.post('/tenancies', { due_day: 1, tenant_id: tenant, room_id: w.apt.flat2Id, start_date: '2026-03-01' })).status, 201);
  });

  it('delete: a unit that never had a tenant is deleted (staff too); one with history is a 409 that says what to do', async () => {
    const spare = must(await w.s.post(`/floors/${w.pg.floorId}/rooms`, { name: '900', sharing_type: 'single', capacity: 1, base_rent_paise: 100000 }));
    const gone = await w.s.del(`/rooms/${spare.body.room.public_id}`);
    assert.equal(gone.status, 200);
    assert.equal((await w.o.get(`/rooms/${spare.body.room.public_id}`)).status, 404);
    assert.equal(await f.count('SELECT COUNT(*) FROM `bed` WHERE `room_id` NOT IN (SELECT `id` FROM `room`)'), 0, 'its beds went with it');
    const used = await w.s.del(`/rooms/${w.apt.flat2Id}`);
    assert.equal(used.status, 409);
    assert.equal(used.body.error, 'this room has tenancy history and can not be deleted, set it to inactive instead');
  });

  it('floors and buildings: rename, add, delete, and the 409 for history says to hide the units', async () => {
    const floor = must(await w.s.post(`/buildings/${w.pg.buildingId}/floors`, { label: '5th' }));
    const fid = floor.body.floor.public_id;
    const renamed = await w.s.patch(`/floors/${fid}`, { label: 'Fifth' });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.floor.label, 'Fifth');
    const dup = await w.s.patch(`/floors/${fid}`, { label: 'Ground' });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, 'floor label already exists on this building');
    assert.equal((await w.s.del(`/floors/${fid}`)).status, 200);

    const second = must(await w.o.post(`/properties/${w.apt.propertyId}/buildings`, { name: 'Block B' }));
    assert.equal((await w.s.patch(`/buildings/${second.body.building.public_id}`, { name: 'Block C' })).status, 200);
    assert.equal((await w.s.del(`/buildings/${second.body.building.public_id}`)).status, 200);

    const onlyBuilding = await w.o.del(`/buildings/${w.pg.buildingId}`);
    assert.equal(onlyBuilding.status, 409);
    assert.equal(onlyBuilding.body.error, 'a property must keep at least one building');

    const t = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedC, start_date: '2026-03-01' });
    const floorUsed = await w.o.del(`/floors/${w.pg.floorId}`);
    assert.equal(floorUsed.status, 409);
    assert.equal(floorUsed.body.error, 'this floor has tenancy history and can not be deleted, set its units to inactive instead');
    const extra = must(await w.o.post(`/properties/${w.pg.propertyId}/buildings`, { name: 'Annex' }));
    const extraFloor = must(await w.o.post(`/buildings/${w.pg.buildingId}/floors`, { label: 'Roof' }));
    assert.ok(extra && extraFloor);
    const buildingUsed = await w.o.del(`/buildings/${w.pg.buildingId}`);
    assert.equal(buildingUsed.status, 409);
    assert.equal(buildingUsed.body.error, 'this building has tenancy history and can not be deleted, set its units to inactive instead');
    must(await w.o.post(`/tenancies/${t.public_id}/end`, { end_date: '2026-03-10' }), 200);
  });
});

describe('beds: hold a vacant bed and release it, occupied and vacant stay automatic', () => {
  let w;
  before(async () => {
    clock('2026-03-15');
    w = await buildWorld('Mb');
  });
  after(f.cleanup);

  it('owner and staff set a vacant bed to reserved and back to vacant', async () => {
    for (const api of [w.s, w.o]) {
      const held = await api.patch(`/beds/${w.pg.bedB}`, { status: 'reserved' });
      assert.equal(held.status, 200, JSON.stringify(held.body));
      assert.equal(held.body.bed.status, 'reserved');
      const freed = await api.patch(`/beds/${w.pg.bedB}`, { status: 'vacant' });
      assert.equal(freed.status, 200);
      assert.equal(freed.body.bed.status, 'vacant');
    }
  });

  it('setting a bed to occupied by hand is refused, with the reason', async () => {
    const res = await w.s.patch(`/beds/${w.pg.bedB}`, { status: 'occupied' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'a bed becomes occupied only when a tenant is assigned to it');
  });

  it('a bed with a tenant can not be held or freed by hand; ending the tenancy frees it', async () => {
    const t = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    for (const status of ['reserved', 'vacant']) {
      const res = await w.s.patch(`/beds/${w.pg.bedA}`, { status });
      assert.equal(res.status, 409, status);
      assert.equal(res.body.error, 'this bed has an open tenancy, end the tenancy to free it');
    }
    assert.equal((await w.o.patch(`/beds/${w.pg.bedA}`, { label: 'A2' })).status, 200, 'renaming an occupied bed is fine');
    must(await w.o.post(`/tenancies/${t.public_id}/end`, { end_date: '2026-03-10' }), 200);
    const [[bed]] = await f.fx.query('SELECT `status` FROM `bed` WHERE `public_id` = ?', [w.pg.bedA]);
    assert.equal(bed.status, 'vacant');
    assert.equal((await w.s.patch(`/beds/${w.pg.bedA}`, { status: 'reserved' })).status, 200);
  });

  it('a held bed can still be given to a tenant, and then it is occupied', async () => {
    const t = await makeTenancy(w.o, (await makeTenant(w.o)).public_id, { bed_id: w.pg.bedA, start_date: '2026-03-01' });
    const [[bed]] = await f.fx.query('SELECT `status` FROM `bed` WHERE `public_id` = ?', [w.pg.bedA]);
    assert.equal(bed.status, 'occupied');
    must(await w.o.post(`/tenancies/${t.public_id}/end`, { end_date: '2026-03-10' }), 200);
  });

  it('a bed that ever had a tenant can not be deleted; one that never did can, and the changes are in the audit trail', async () => {
    const used = await w.s.del(`/beds/${w.pg.bedA}`);
    assert.equal(used.status, 409);
    assert.equal(used.body.error, 'this bed has tenancy history and can not be deleted');
    const room = must(await w.o.post(`/floors/${w.pg.floorId}/rooms`, { name: '777', sharing_type: 'double', capacity: 2, base_rent_paise: 100000 }));
    assert.equal((await w.s.del(`/beds/${room.body.beds[1].public_id}`)).status, 200);
    const [rows] = await f.fx.query("SELECT `action`, `actor_role` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` IN ('bed.update', 'bed.delete') ORDER BY `id`", [w.owner.accountId]);
    assert.ok(rows.some((r) => r.action === 'bed.update' && r.actor_role === 'staff'));
    assert.ok(rows.some((r) => r.action === 'bed.delete' && r.actor_role === 'staff'));
  });
});
