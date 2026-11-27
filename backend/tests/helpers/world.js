'use strict';

// Shared set up for the tenancy, rent, payment and dues tests: an owner and a staff user, and one property of each kind
// (a PG with a double room, an apartment building with a flat, a commercial complex with a shop), all built through the API.

const f = require('./fixtures');
const ist = require('../../src/utils/ist');

const API = '/api/v1';

const call = (token) => ({
  get: (path) => f.http().get(`${API}${path}`).set(f.auth(token)),
  post: (path, body = {}) => f.http().post(`${API}${path}`).set(f.auth(token)).send(body),
  patch: (path, body = {}) => f.http().patch(`${API}${path}`).set(f.auth(token)).send(body),
  put: (path, body = {}) => f.http().put(`${API}${path}`).set(f.auth(token)).send(body),
  del: (path) => f.http().delete(`${API}${path}`).set(f.auth(token)),
});

function must(res, status = 201) {
  if (res.status !== status) throw new Error(`expected ${status}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res;
}

async function makeProperty(api, name, type) {
  const prop = must(await api.post('/properties', { name, type }));
  const propertyId = prop.body.property.public_id;
  const buildingId = prop.body.default_building.public_id;
  const floor = must(await api.post(`/buildings/${buildingId}/floors`, { label: 'Ground', sort_order: 0 }));
  return { propertyId, buildingId, floorId: floor.body.floor.public_id };
}

// owner, staff and three properties. Each call builds its own accounts, so test files never touch each other's data.
async function buildWorld(label = 'W') {
  const owner = await f.createAccount({ name: `${label} Owner Co` });
  const staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'Staff' });
  staff.accountId = owner.accountId;
  staff.accountPublicId = owner.accountPublicId;
  const o = call(f.tokenFor(owner));
  const s = call(f.tokenFor(staff));

  const pg = await makeProperty(o, `${label} PG`, 'pg');
  const room = must(await o.post(`/floors/${pg.floorId}/rooms`, { name: '101', sharing_type: 'double', capacity: 2, base_rent_paise: 900000 }));
  pg.roomId = room.body.room.public_id;
  pg.bedA = room.body.beds[0].public_id;
  pg.bedB = room.body.beds[1].public_id;
  const room2 = must(await o.post(`/floors/${pg.floorId}/rooms`, { name: '102', sharing_type: 'single', capacity: 1, base_rent_paise: 700000 }));
  pg.room2Id = room2.body.room.public_id;
  pg.bedC = room2.body.beds[0].public_id;

  const apt = await makeProperty(o, `${label} Apartments`, 'residential');
  const flat = must(await o.post(`/floors/${apt.floorId}/rooms`, { name: '301', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1800000, capacity: 4, bhk: '2BHK', area_sqft: 1050 }));
  apt.flatId = flat.body.room.public_id;
  const flat2 = must(await o.post(`/floors/${apt.floorId}/rooms`, { name: '302', unit_category: 'flat', rent_basis: 'per_flat', base_rent_paise: 1500000, capacity: 3 }));
  apt.flat2Id = flat2.body.room.public_id;

  const com = await makeProperty(o, `${label} Complex`, 'commercial');
  const shop = must(await o.post(`/floors/${com.floorId}/rooms`, { name: 'Shop 1', unit_category: 'shop', rent_basis: 'per_shop', base_rent_paise: 8500000, capacity: 1, area_sqft: 320 }));
  com.shopId = shop.body.room.public_id;
  const office = must(await o.post(`/floors/${com.floorId}/rooms`, { name: 'Office 1', unit_category: 'office', rent_basis: 'per_sqft', base_rent_paise: 9500, capacity: 1, area_sqft: 1200 }));
  com.officeId = office.body.room.public_id;

  return { owner, staff, o, s, pg, apt, com, ownerToken: f.tokenFor(owner), staffToken: f.tokenFor(staff) };
}

let tenantSeq = 0;
async function makeTenant(api, extra = {}) {
  tenantSeq += 1;
  const res = must(await api.post('/tenants', { name: `Tenant ${tenantSeq}`, phone: f.randomPhone(), ...extra }));
  return res.body.tenant;
}

// A tenancy on a bed (pass bed_id) or a whole unit (pass room_id). Returns the full detail.
async function makeTenancy(api, tenantId, unit, body = {}) {
  const res = must(await api.post('/tenancies', { due_day: 1, tenant_id: tenantId, ...unit, ...body }));
  return res.body.tenancy;
}

async function internalTenancyId(publicId) {
  const [[row]] = await f.fx.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ?', [publicId]);
  return row.id;
}

async function chargeRows(tenancyPublicId, where = '') {
  const id = await internalTenancyId(tenancyPublicId);
  const [rows] = await f.fx.query(`SELECT * FROM \`rent_charge\` WHERE \`tenancy_id\` = ? ${where} ORDER BY \`period_start\`, \`kind\`, \`id\``, [id]);
  return rows;
}

const pay = (api, tenancyId, body) => api.post(`/tenancies/${tenancyId}/payments`, { kind: 'rent', method: 'cash', ...body });

// Freezes "today" for the whole test file (a 'YYYY-MM-DD' IST date). Call clock(null) in after() to release it.
function clock(date) {
  ist.setClockForTests(date);
}

module.exports = { f, API, call, must, buildWorld, makeTenant, makeTenancy, makeProperty, internalTenancyId, chargeRows, pay, clock, ist };
