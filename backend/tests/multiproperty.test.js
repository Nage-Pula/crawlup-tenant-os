'use strict';

const f = require('./helpers/fixtures');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { UNIT_RULES, PROPERTY_TYPES, UNIT_CATEGORIES, allowedUnits } = require('../src/modules/properties/unitRules');
const { RENT_BASES, isBedBasis, roundHalfUpDiv, monthlyRentPaise } = require('../src/utils/rentBasis');
const { normalizeGstin, isValidGstin } = require('../src/utils/gstin');
const { buildDashboardOccupancy } = require('../src/utils/occupancy');
const { errorHandler, isCheckViolation } = require('../src/middleware/error');
const audit = require('../src/modules/audit/audit.service');

const API = '/api/v1';
// Brick T1 adds the money figures to the dashboard next to the occupancy it already had.
const DASH_MONEY_KEYS = ['advance_credit_paise', 'collected_paise', 'collection_rate_percent', 'overdue_count', 'overdue_paise', 'pending_count', 'pending_paise', 'pending_utility_bills', 'pending_verifications', 'trend_6m'];

after(f.closeAll);

async function makeProperty(token, type, extra = {}) {
  const h = f.auth(token);
  const prop = await f.http().post(`${API}/properties`).set(h).send({ name: `T0b ${type} ${Math.random().toString(36).slice(2, 8)}`, type, ...extra });
  assert.equal(prop.status, 201, JSON.stringify(prop.body));
  const buildingId = prop.body.default_building.public_id;
  const floor = await f.http().post(`${API}/buildings/${buildingId}/floors`).set(h).send({ label: 'Ground', sort_order: 0 });
  assert.equal(floor.status, 201);
  return { propertyId: prop.body.property.public_id, buildingId, floorId: floor.body.floor.public_id, body: prop.body };
}

let unitNo = 0;
const unitName = () => `U${(unitNo += 1)}`;

// The body a valid unit of this category and basis needs.
function unitBody(category, basis, extra = {}) {
  const body = { name: unitName(), unit_category: category, rent_basis: basis, base_rent_paise: 100000, ...extra };
  if (isBedBasis(basis)) Object.assign(body, { sharing_type: 'custom', capacity: 2 }, extra);
  if (basis === 'per_sqft') body.area_sqft = extra.area_sqft || 100;
  return body;
}

// The table from the spec, written out again here so an accidental change to the module fails a test.
const EXPECTED = {
  pg:                { room: ['per_bed'] },
  hostel:            { room: ['per_bed'] },
  residential:       { flat: ['per_flat', 'per_sqft'] },
  independent_house: { house: ['per_house'], flat: ['per_flat'] },
  commercial:        { shop: ['per_shop', 'per_sqft'], office: ['per_office', 'per_sqft'] },
  mixed_use:         { shop: ['per_shop', 'per_sqft'], office: ['per_office', 'per_sqft'], flat: ['per_flat', 'per_sqft'], room: ['per_bed'], house: ['per_house'] },
  coworking:         { room: ['per_desk'], cabin: ['per_office'], office: ['per_office', 'per_sqft'] },
};

describe('pure helpers', () => {
  it('the unit rules table is exactly the agreed one', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(UNIT_RULES)), EXPECTED);
    assert.deepEqual([...PROPERTY_TYPES].sort(), Object.keys(EXPECTED).sort());
  });

  it('isBedBasis is true only for per_bed and per_desk', () => {
    for (const basis of RENT_BASES) assert.equal(isBedBasis(basis), basis === 'per_bed' || basis === 'per_desk', basis);
    assert.equal(isBedBasis('per_unit'), false, 'the old name is gone');
    assert.equal(isBedBasis(undefined), false);
  });

  it('roundHalfUpDiv rounds half up with integers and is exact for large values', () => {
    const cases = [[0, 5, 0], [1, 1, 1], [1, 2, 1], [3, 2, 2], [5, 2, 3], [4, 2, 2], [1, 3, 0], [2, 3, 1], [7, 3, 2], [8, 3, 3], [999, 1000, 1], [499, 1000, 0], [500, 1000, 1]];
    for (const [n, d, expected] of cases) assert.equal(roundHalfUpDiv(n, d), expected, `${n} / ${d}`);
    assert.equal(roundHalfUpDiv(9007199254740991, 1), 9007199254740991);
    assert.throws(() => roundHalfUpDiv(-1, 2), RangeError);
    assert.throws(() => roundHalfUpDiv(1, 0), RangeError);
    assert.throws(() => roundHalfUpDiv(10n ** 20n, 1), RangeError, 'a result that is not a safe integer');
  });

  it('monthlyRentPaise: per_sqft is rate times area, every other basis is the stored amount', () => {
    assert.equal(monthlyRentPaise({ rent_basis: 'per_sqft', base_rent_paise: 9500, area_sqft: 1200 }), 11400000);
    assert.equal(monthlyRentPaise({ rent_basis: 'per_sqft', base_rent_paise: '9500', area_sqft: 1 }), 9500, 'a BIGINT that arrives as text');
    assert.equal(monthlyRentPaise({ rent_basis: 'per_sqft', base_rent_paise: 0, area_sqft: 500 }), 0);
    assert.equal(monthlyRentPaise({ rent_basis: 'per_shop', base_rent_paise: 8500000, area_sqft: 320 }), 8500000, 'area is ignored');
    assert.equal(monthlyRentPaise({ rent_basis: 'per_bed', base_rent_paise: 600000 }), 600000);
    assert.throws(() => monthlyRentPaise({ rent_basis: 'per_sqft', base_rent_paise: 10 ** 13, area_sqft: 100000 }), RangeError);
  });

  it('GSTIN: upper cased, 15 characters, the state and PAN pattern', () => {
    assert.equal(normalizeGstin('  27abcde1234f1z5 '), '27ABCDE1234F1Z5');
    assert.equal(normalizeGstin(12), null);
    for (const ok of ['27ABCDE1234F1Z5', ' 27abcde1234f1z5', '29AAAPL1234C1ZV', '07AAGFF2194N1Z1']) assert.equal(isValidGstin(ok), true, ok);
    for (const bad of ['', '27ABCDE1234F1Z', '27ABCDE1234F1Z55', '27ABCDE1234F0Z5', '27ABCDE1234F1X5', 'ABABCDE1234F1Z5', '27ABCDE12345F1Z5', null, undefined, 27]) {
      assert.equal(isValidGstin(bad), false, String(bad));
    }
  });

  it('buildDashboardOccupancy keeps beds, flats, shops and desks apart and omits empty groups', () => {
    const units = [
      { id: 1, unit_category: 'room', rent_basis: 'per_bed' }, { id: 2, unit_category: 'room', rent_basis: 'per_desk' },
      { id: 3, unit_category: 'flat', rent_basis: 'per_flat' }, { id: 4, unit_category: 'house', rent_basis: 'per_house' },
      { id: 5, unit_category: 'shop', rent_basis: 'per_sqft' }, { id: 6, unit_category: 'cabin', rent_basis: 'per_office', occupancy_status: 'occupied' },
    ];
    const beds = [{ room_id: 1, status: 'occupied' }, { room_id: 1, status: 'reserved' }, { room_id: 1, status: 'vacant' }, { room_id: 2, status: 'vacant' }, { room_id: 99, status: 'occupied' }];
    const occ = buildDashboardOccupancy(units, beds);
    assert.deepEqual(occ.beds, { total: 3, occupied: 1, vacant: 1, reserved: 1, percent: 33 });
    assert.deepEqual(occ.desks, { total: 1, occupied: 0, vacant: 1, reserved: 0, percent: 0 });
    assert.deepEqual(occ.flats, { total: 2, occupied: 0, vacant: 2, percent: 0 }, 'a flat and a house');
    assert.deepEqual(occ.shops_offices, { total: 2, occupied: 1, vacant: 1, percent: 50 }, 'a shop and a cabin');
    assert.deepEqual(buildDashboardOccupancy([], []), {});
    assert.deepEqual(Object.keys(buildDashboardOccupancy([units[2]], [])), ['flats']);
  });

  it('allowedUnits reports every category with its bases, the default and whether it has beds', () => {
    assert.deepEqual(allowedUnits('pg'), [{ unit_category: 'room', rent_bases: ['per_bed'], default_rent_basis: 'per_bed', has_beds: true }]);
    assert.deepEqual(allowedUnits('residential'), [{ unit_category: 'flat', rent_bases: ['per_flat', 'per_sqft'], default_rent_basis: 'per_flat', has_beds: false }]);
    assert.deepEqual(allowedUnits('mixed_use').map((u) => u.unit_category).sort(), ['flat', 'house', 'office', 'room', 'shop']);
    assert.deepEqual(allowedUnits('nonsense'), []);
  });

  it('a CHECK constraint error becomes a 400, never a 500', () => {
    const calls = [];
    const res = { headersSent: false, status(code) { calls.push(code); return this; }, json(body) { calls.push(body); return this; } };
    errorHandler(Object.assign(new Error('Check constraint violated'), { errno: 3819, code: 'ER_CHECK_CONSTRAINT_VIOLATED' }), { method: 'POST', originalUrl: '/x' }, res, () => {});
    assert.deepEqual(calls, [400, { error: 'invalid value' }]);
  });

  it('the MariaDB CHECK error (4025, ER_CONSTRAINT_FAILED) is the same 400', () => {
    const calls = [];
    const res = { headersSent: false, status(code) { calls.push(code); return this; }, json(body) { calls.push(body); return this; } };
    errorHandler(Object.assign(new Error('CONSTRAINT `ck_x` failed for `db`.`t`'), { errno: 4025, code: 'ER_CONSTRAINT_FAILED' }), { method: 'POST', originalUrl: '/x' }, res, () => {});
    assert.deepEqual(calls, [400, { error: 'invalid value' }]);
    assert.equal(isCheckViolation(Object.assign(new Error('x'), { errno: 1062 })), false);
  });
});

describe('the property type table, row by row', () => {
  let acct;
  let token;
  let h;
  const props = {};

  before(async () => {
    acct = await f.createAccount({ name: 'Matrix Co' });
    token = f.tokenFor(acct);
    h = f.auth(token);
    for (const type of PROPERTY_TYPES) props[type] = await makeProperty(token, type);
  });
  after(f.cleanup);

  const post = (floorId, body) => f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send(body);
  const patch = (id, body) => f.http().patch(`${API}/rooms/${id}`).set(h).send(body);

  it('every allowed category and basis is accepted on create, every other pair is a 400', async () => {
    for (const type of PROPERTY_TYPES) {
      for (const category of UNIT_CATEGORIES) {
        for (const basis of RENT_BASES) {
          const allowed = (EXPECTED[type][category] || []).includes(basis);
          const res = await post(props[type].floorId, unitBody(category, basis));
          if (allowed) {
            assert.equal(res.status, 201, `${type} ${category} ${basis}: ${JSON.stringify(res.body)}`);
            assert.equal(res.body.room.unit_category, category);
            assert.equal(res.body.room.rent_basis, basis);
            assert.equal(res.body.beds.length > 0, isBedBasis(basis), `${type} ${category} ${basis} beds`);
          } else {
            assert.equal(res.status, 400, `${type} ${category} ${basis} must be refused`);
            assert.equal(res.body.error, EXPECTED[type][category] ? 'rent_basis not allowed for this unit_category' : 'unit_category not allowed for this property type');
          }
        }
      }
    }
  });

  it('nothing is created by a refused request', async () => {
    const before = await f.count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [acct.accountId]);
    for (const [type, category, basis] of [['pg', 'flat', 'per_flat'], ['residential', 'room', 'per_bed'], ['commercial', 'shop', 'per_desk'], ['coworking', 'shop', 'per_shop']]) {
      assert.equal((await post(props[type].floorId, unitBody(category, basis))).status, 400);
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `room` WHERE `owner_account_id` = ?', [acct.accountId]), before);
  });

  it('omitted fields get the default of the property type and never a silent guess', async () => {
    const defaults = [['pg', 'room', 'per_bed'], ['hostel', 'room', 'per_bed'], ['residential', 'flat', 'per_flat'], ['independent_house', 'house', 'per_house'], ['commercial', 'shop', 'per_shop'], ['coworking', 'room', 'per_desk']];
    for (const [type, category, basis] of defaults) {
      const body = { name: unitName(), base_rent_paise: 100 };
      if (isBedBasis(basis)) Object.assign(body, { sharing_type: 'custom', capacity: 2 });
      const res = await post(props[type].floorId, body);
      assert.equal(res.status, 201, `${type}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.room.unit_category, category, type);
      assert.equal(res.body.room.rent_basis, basis, type);
    }
    // mixed use has no main kind, and a basis that fits two categories is ambiguous
    const mixed = await post(props.mixed_use.floorId, { name: unitName(), base_rent_paise: 100 });
    assert.equal(mixed.status, 400);
    assert.equal(mixed.body.error, 'unit_category is required for this property type');
    const ambiguous = await post(props.coworking.floorId, { name: unitName(), base_rent_paise: 100, rent_basis: 'per_office' });
    assert.equal(ambiguous.status, 400);
    // a basis that fits one category only is enough
    const byBasis = await post(props.mixed_use.floorId, { name: unitName(), base_rent_paise: 100, rent_basis: 'per_shop' });
    assert.equal(byBasis.status, 201);
    assert.equal(byBasis.body.room.unit_category, 'shop');
  });

  it('mixed use allows each category on its own, side by side', async () => {
    for (const [category, basis] of [['shop', 'per_shop'], ['office', 'per_office'], ['flat', 'per_flat'], ['room', 'per_bed'], ['house', 'per_house']]) {
      assert.equal((await post(props.mixed_use.floorId, unitBody(category, basis))).status, 201, category);
    }
    const dash = await f.http().get(`${API}/dashboard?property_id=${props.mixed_use.propertyId}`).set(h);
    assert.deepEqual(Object.keys(dash.body.occupancy).sort(), ['beds', 'flats', 'shops_offices']);
  });

  it('whole unit bases have no beds: a bed is a 409 and creates nothing', async () => {
    for (const [category, basis, message] of [['flat', 'per_flat', 'a flat has no beds'], ['shop', 'per_shop', 'this unit has no beds'], ['office', 'per_sqft', 'this unit has no beds'], ['house', 'per_house', 'this unit has no beds'], ['cabin', 'per_office', 'this unit has no beds']]) {
      const type = category === 'cabin' ? 'coworking' : 'mixed_use';
      const unit = await post(props[type].floorId, unitBody(category, basis));
      assert.equal(unit.status, 201, `${category} ${basis}`);
      const bed = await f.http().post(`${API}/rooms/${unit.body.room.public_id}/beds`).set(h).send({ label: 'A' });
      assert.equal(bed.status, 409, `${category} ${basis}`);
      assert.equal(bed.body.error, message);
      assert.equal(await f.count('SELECT COUNT(*) FROM `bed` b JOIN `room` r ON r.id = b.room_id WHERE r.public_id = ?', [unit.body.room.public_id]), 0);
    }
  });

  it('desks are beds: a per_desk hall gets bed rows and the bed rules apply', async () => {
    const hall = await post(props.coworking.floorId, unitBody('room', 'per_desk', { capacity: 3 }));
    assert.equal(hall.status, 201);
    assert.equal(hall.body.beds.length, 3);
    const extra = await f.http().post(`${API}/rooms/${hall.body.room.public_id}/beds`).set(h).send({ label: 'Z' });
    assert.equal(extra.status, 409, 'all 3 desks exist');
    const bad = await post(props.coworking.floorId, unitBody('room', 'per_desk', { bhk: '2BHK' }));
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'field not allowed for per_desk rooms: bhk');
  });

  it('bhk, area and furnishing are allowed on every whole unit basis and refused on bed bases', async () => {
    const shop = await post(props.commercial.floorId, unitBody('shop', 'per_shop', { area_sqft: 320, furnishing: 'bare_shell', bhk: 'G1' }));
    assert.equal(shop.status, 201);
    assert.equal(shop.body.room.furnishing, 'bare_shell');
    const office = await post(props.commercial.floorId, unitBody('office', 'per_office', { furnishing: 'warm_shell' }));
    assert.equal(office.status, 201);
    for (const type of ['pg', 'hostel']) {
      for (const field of [{ area_sqft: 500 }, { furnishing: 'bare_shell' }, { bhk: '1RK' }]) {
        const res = await post(props[type].floorId, unitBody('room', 'per_bed', field));
        assert.equal(res.status, 400);
        assert.equal(res.body.error, `field not allowed for per_bed rooms: ${Object.keys(field)[0]}`);
      }
    }
  });

  it('an edit cannot create a violation: a bad category or basis is a 400 and the row is unchanged', async () => {
    for (const type of PROPERTY_TYPES) {
      const [category] = Object.keys(EXPECTED[type]);
      const basis = EXPECTED[type][category][0];
      const unit = (await post(props[type].floorId, unitBody(category, basis))).body.room;
      const before = await f.snapshot('room', unit.public_id);
      for (const otherCategory of UNIT_CATEGORIES) {
        for (const otherBasis of RENT_BASES) {
          if ((EXPECTED[type][otherCategory] || []).includes(otherBasis)) continue;
          const res = await patch(unit.public_id, { unit_category: otherCategory, rent_basis: otherBasis });
          assert.equal(res.status, 400, `${type}: ${category} to ${otherCategory} ${otherBasis}`);
        }
      }
      assert.equal(await f.snapshot('room', unit.public_id), before, `${type} row unchanged`);
    }
    // basis alone, category alone
    const flat = (await post(props.residential.floorId, unitBody('flat', 'per_flat'))).body.room;
    assert.equal((await patch(flat.public_id, { rent_basis: 'per_shop' })).status, 400);
    assert.equal((await patch(flat.public_id, { unit_category: 'shop' })).status, 400, 'per_flat does not fit a shop');
  });

  it('allowed changes between whole unit bases work, and a name edit never trips the table', async () => {
    const shop = (await post(props.commercial.floorId, unitBody('shop', 'per_shop'))).body.room;
    const sqft = await patch(shop.public_id, { rent_basis: 'per_sqft', area_sqft: 400, base_rent_paise: 12000 });
    assert.equal(sqft.status, 200);
    assert.equal(sqft.body.room.rent_basis, 'per_sqft');
    assert.equal(sqft.body.room.monthly_rent_paise, 4800000);
    const asOffice = await patch(shop.public_id, { unit_category: 'office', rent_basis: 'per_office' });
    assert.equal(asOffice.status, 200);
    assert.equal(asOffice.body.room.unit_category, 'office');
    assert.equal((await patch(shop.public_id, { name: 'Renamed' })).status, 200);
  });

  it('a row that already breaks the table is still readable and renamable, but not editable into another bad pair', async () => {
    const pg = await makeProperty(token, 'pg');
    const [[floor]] = await f.fx.query('SELECT `id` FROM `floor` WHERE `public_id` = ?', [pg.floorId]);
    await f.fx.query(
      "INSERT INTO `room` (`public_id`, `owner_account_id`, `floor_id`, `name`, `sharing_type`, `capacity`, `base_rent_paise`, `unit_category`, `rent_basis`) VALUES (UUID(), ?, ?, 'Legacy flat', 'custom', 2, 100, 'flat', 'per_flat')",
      [acct.accountId, floor.id]
    );
    const structure = await f.http().get(`${API}/properties/${pg.propertyId}/structure`).set(h);
    assert.equal(structure.status, 200);
    const legacy = structure.body.buildings[0].floors[0].rooms[0];
    assert.equal(legacy.unit_category, 'flat');
    const dash = await f.http().get(`${API}/dashboard?property_id=${pg.propertyId}`).set(h);
    assert.equal(dash.status, 200);
    assert.equal(dash.body.occupancy.flats.total, 1);
    assert.equal((await patch(legacy.public_id, { name: 'Legacy renamed' })).status, 200);
    assert.equal((await patch(legacy.public_id, { unit_category: 'shop', rent_basis: 'per_shop' })).status, 400);
  });

  it('changing the property type is refused while units would no longer fit, and allowed once none do', async () => {
    const p = await makeProperty(token, 'pg');
    const empty = await f.http().patch(`${API}/properties/${p.propertyId}`).set(h).send({ type: 'hostel' });
    assert.equal(empty.status, 200, 'pg to hostel keeps the same table');
    await post(p.floorId, unitBody('room', 'per_bed'));
    const refused = await f.http().patch(`${API}/properties/${p.propertyId}`).set(h).send({ type: 'commercial' });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error, /not allowed for type commercial/);
    const ok = await f.http().patch(`${API}/properties/${p.propertyId}`).set(h).send({ type: 'mixed_use' });
    assert.equal(ok.status, 200, 'mixed use holds beds');
    assert.equal(ok.body.property.type, 'mixed_use');
  });
});

describe('per_sqft rent and GST', () => {
  let acct;
  let h;
  let commercial;
  let mixed;
  let pg;

  before(async () => {
    acct = await f.createAccount({ name: 'Sqft Co' });
    const token = f.tokenFor(acct);
    h = f.auth(token);
    commercial = await makeProperty(token, 'commercial');
    mixed = await makeProperty(token, 'mixed_use');
    pg = await makeProperty(token, 'pg');
  });
  after(f.cleanup);

  const post = (floorId, body) => f.http().post(`${API}/floors/${floorId}/rooms`).set(h).send(body);
  const patch = (id, body) => f.http().patch(`${API}/rooms/${id}`).set(h).send(body);

  it('per_sqft needs an area above 0 on create, and the monthly rent is rate times area', async () => {
    const base = { unit_category: 'shop', rent_basis: 'per_sqft', base_rent_paise: 9500 };
    const none = await post(commercial.floorId, { ...base, name: unitName() });
    assert.equal(none.status, 400);
    assert.equal(none.body.error, 'area_sqft is required for per_sqft units');
    assert.equal((await post(commercial.floorId, { ...base, name: unitName(), area_sqft: null })).status, 400);
    assert.equal((await post(commercial.floorId, { ...base, name: unitName(), area_sqft: 0 })).status, 400);
    const ok = await post(commercial.floorId, { ...base, name: unitName(), area_sqft: 1200 });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.room.base_rent_paise, 9500, 'the stored amount is the rate per sq ft');
    assert.equal(ok.body.room.monthly_rent_paise, 11400000);
    const flat = await post(mixed.floorId, { name: unitName(), unit_category: 'flat', base_rent_paise: 1800000 });
    assert.equal(flat.body.room.monthly_rent_paise, 1800000, 'other bases report the stored amount');
  });

  it('rate times area must fit a safe integer', async () => {
    const big = await post(commercial.floorId, { name: unitName(), unit_category: 'shop', rent_basis: 'per_sqft', base_rent_paise: 10 ** 13, area_sqft: 100000 });
    assert.equal(big.status, 400);
    assert.equal(big.body.error, 'monthly rent is too large');
    const edge = await post(commercial.floorId, { name: unitName(), unit_category: 'shop', rent_basis: 'per_sqft', base_rent_paise: 123456789, area_sqft: 100000 });
    assert.equal(edge.status, 201);
    assert.equal(edge.body.room.monthly_rent_paise, 12345678900000);
  });

  it('on edit the area can change but never be cleared, and switching to per_sqft needs one', async () => {
    const unit = (await post(commercial.floorId, { name: unitName(), unit_category: 'shop', rent_basis: 'per_sqft', base_rent_paise: 8000, area_sqft: 500 })).body.room;
    const cleared = await patch(unit.public_id, { area_sqft: null });
    assert.equal(cleared.status, 400);
    assert.equal(cleared.body.error, 'area_sqft is required for per_sqft units');
    const changed = await patch(unit.public_id, { area_sqft: 750 });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.room.monthly_rent_paise, 6000000);
    const ratePatch = await patch(unit.public_id, { base_rent_paise: 8100 });
    assert.equal(ratePatch.body.room.monthly_rent_paise, 6075000);

    const plain = (await post(commercial.floorId, { name: unitName(), unit_category: 'office', base_rent_paise: 100 })).body.room;
    const noArea = await patch(plain.public_id, { rent_basis: 'per_sqft' });
    assert.equal(noArea.status, 400);
    assert.equal(noArea.body.error, 'area_sqft is required for per_sqft units');
    assert.equal((await patch(plain.public_id, { rent_basis: 'per_sqft', area_sqft: 90 })).status, 200);
  });

  const setPropertyGst = (property, body) => f.http().patch(`${API}/properties/${property.propertyId}/config`).set(h).send(body);

  it('GST: nothing is on by itself, a unit inherits the property, or overrides it on or off', async () => {
    const shop = (await post(commercial.floorId, unitBody('shop', 'per_shop'))).body.room;
    assert.deepEqual(shop.gst, { enabled: false, rate_bps: 0, source: 'property' }, 'a new commercial property starts with GST off');

    assert.equal((await setPropertyGst(commercial, { gst_enabled: true, gst_rate_bps: 1800 })).status, 200);
    const seen = await f.http().get(`${API}/rooms/${shop.public_id}`).set(h);
    assert.deepEqual(seen.body.room.gst, { enabled: true, rate_bps: 1800, source: 'property' }, 'turned on by the host, inherited by the unit');
    const off = (await post(commercial.floorId, unitBody('shop', 'per_shop', { gst_override: false }))).body.room;
    assert.deepEqual(off.gst, { enabled: false, rate_bps: 0, source: 'unit' });
    const own = (await post(commercial.floorId, unitBody('shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 500 }))).body.room;
    assert.deepEqual(own.gst, { enabled: true, rate_bps: 500, source: 'unit' });
    const inherit = (await post(commercial.floorId, unitBody('shop', 'per_shop', { gst_override: true }))).body.room;
    assert.deepEqual(inherit.gst, { enabled: true, rate_bps: 1800, source: 'unit' }, 'on without a rate uses the property rate');
    const nullOverride = (await post(commercial.floorId, unitBody('shop', 'per_shop', { gst_override: null }))).body.room;
    assert.equal(nullOverride.gst.source, 'property');
    await setPropertyGst(commercial, { gst_enabled: false });

    const room = (await post(pg.floorId, unitBody('room', 'per_bed'))).body.room;
    assert.deepEqual(room.gst, { enabled: false, rate_bps: 0, source: 'property' }, 'a PG starts with GST off');
  });

  it('disabling property GST keeps the stored rate but units that inherit resolve as off', async () => {
    const p = await makeProperty(f.tokenFor(acct), 'commercial');
    const unit = (await post(p.floorId, unitBody('shop', 'per_shop'))).body.room;
    assert.equal((await setPropertyGst(p, { gst_enabled: true, gst_rate_bps: 1200 })).status, 200);
    assert.deepEqual((await f.http().get(`${API}/rooms/${unit.public_id}`).set(h)).body.room.gst, { enabled: true, rate_bps: 1200, source: 'property' });
    assert.equal((await setPropertyGst(p, { gst_enabled: false })).status, 200);
    const cfg = await f.http().get(`${API}/properties/${p.propertyId}/config`).set(h);
    assert.equal(cfg.body.config.gst_enabled, false);
    assert.equal(cfg.body.config.gst_rate_bps, 1200, 'the rate is kept');
    assert.deepEqual((await f.http().get(`${API}/rooms/${unit.public_id}`).set(h)).body.room.gst, { enabled: false, rate_bps: 0, source: 'property' });
    assert.equal((await setPropertyGst(p, { gst_enabled: true })).status, 200, 'turning it on again reuses the kept rate');
  });

  it('a unit override ON works while the property GST is OFF', async () => {
    const p = await makeProperty(f.tokenFor(acct), 'commercial');
    const unit = await post(p.floorId, unitBody('shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 1800 }));
    assert.equal(unit.status, 201);
    assert.deepEqual(unit.body.room.gst, { enabled: true, rate_bps: 1800, source: 'unit' });
    const cfg = await f.http().get(`${API}/properties/${p.propertyId}/config`).set(h);
    assert.equal(cfg.body.config.gst_enabled, false, 'the property itself stays off');
    const sibling = (await post(p.floorId, unitBody('office', 'per_office'))).body.room;
    assert.deepEqual(sibling.gst, { enabled: false, rate_bps: 0, source: 'property' }, 'other units are not affected');
  });

  it('a unit override ON with no rate is a 400 while the property rate is 0', async () => {
    const p = await makeProperty(f.tokenFor(acct), 'commercial');
    const res = await post(p.floorId, unitBody('shop', 'per_shop', { gst_override: true }));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'gst_rate_bps_override is required because the property has no GST rate');
    const unit = (await post(p.floorId, unitBody('shop', 'per_shop'))).body.room;
    assert.equal((await patch(unit.public_id, { gst_override: true })).status, 400, 'also on edit');
    assert.equal((await patch(unit.public_id, { gst_override: true, gst_rate_bps_override: 1800 })).status, 200);
  });

  it('GST validation: a rate needs the override on, bounds 1 to 2800, and a rate must exist somewhere', async () => {
    const bads = [
      [commercial, 'shop', 'per_shop', { gst_rate_bps_override: 500 }],
      [commercial, 'shop', 'per_shop', { gst_override: false, gst_rate_bps_override: 500 }],
      [commercial, 'shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 0 }],
      [commercial, 'shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 2801 }],
      [commercial, 'shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 1.5 }],
      [commercial, 'shop', 'per_shop', { gst_override: 'yes' }],
      [pg, 'room', 'per_bed', { gst_override: true }],
    ];
    for (const [property, category, basis, extra] of bads) {
      const res = await post(property.floorId, unitBody(category, basis, extra));
      assert.equal(res.status, 400, JSON.stringify(extra));
    }
    const max = await post(commercial.floorId, unitBody('shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 2800 }));
    assert.equal(max.status, 201);
    const pgOn = await post(pg.floorId, unitBody('room', 'per_bed', { gst_override: true, gst_rate_bps_override: 1200 }));
    assert.equal(pgOn.status, 201);
    assert.equal(pgOn.body.room.gst.rate_bps, 1200);
  });

  it('GST edits: turning it off clears the rate, and the override can go back to inheriting', async () => {
    assert.equal((await setPropertyGst(commercial, { gst_enabled: true, gst_rate_bps: 1800 })).status, 200);
    const unit = (await post(commercial.floorId, unitBody('shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 500 }))).body.room;
    const off = await patch(unit.public_id, { gst_override: false });
    assert.equal(off.status, 200);
    assert.deepEqual(off.body.room.gst, { enabled: false, rate_bps: 0, source: 'unit' });
    const [[row]] = await f.fx.query('SELECT `gst_override`, `gst_rate_bps_override` FROM `room` WHERE `public_id` = ?', [unit.public_id]);
    assert.equal(row.gst_rate_bps_override, null);
    const back = await patch(unit.public_id, { gst_override: null });
    assert.deepEqual(back.body.room.gst, { enabled: true, rate_bps: 1800, source: 'property' });
    assert.equal((await patch(unit.public_id, { gst_rate_bps_override: 300 })).status, 400, 'a rate with no override');
    const on = await patch(unit.public_id, { gst_override: true, gst_rate_bps_override: 300 });
    assert.deepEqual(on.body.room.gst, { enabled: true, rate_bps: 300, source: 'unit' });
    await setPropertyGst(commercial, { gst_enabled: false });
  });

  it('a shop or office in a mixed use property has no GST override unless the host sets one, and an explicit value wins', async () => {
    for (const [category, basis] of [['shop', 'per_shop'], ['office', 'per_office']]) {
      const res = await post(mixed.floorId, unitBody(category, basis));
      assert.deepEqual(res.body.room.gst, { enabled: false, rate_bps: 0, source: 'property' }, category);
      const [[row]] = await f.fx.query('SELECT `gst_override`, `gst_rate_bps_override` FROM `room` WHERE `public_id` = ?', [res.body.room.public_id]);
      assert.deepEqual([row.gst_override, row.gst_rate_bps_override], [null, null], `${category} stays NULL (inherit)`);
    }
    const flat = await post(mixed.floorId, unitBody('flat', 'per_flat'));
    assert.deepEqual(flat.body.room.gst, { enabled: false, rate_bps: 0, source: 'property' });
    const room = await post(mixed.floorId, unitBody('room', 'per_bed'));
    assert.equal(room.body.room.gst.enabled, false);
    const house = await post(mixed.floorId, unitBody('house', 'per_house'));
    assert.equal(house.body.room.gst.enabled, false);
    const explicitOff = await post(mixed.floorId, unitBody('shop', 'per_shop', { gst_override: false }));
    assert.deepEqual(explicitOff.body.room.gst, { enabled: false, rate_bps: 0, source: 'unit' });
    const explicitRate = await post(mixed.floorId, unitBody('shop', 'per_shop', { gst_override: true, gst_rate_bps_override: 1200 }));
    assert.deepEqual(explicitRate.body.room.gst, { enabled: true, rate_bps: 1200, source: 'unit' });
    const inheritNull = await post(mixed.floorId, unitBody('shop', 'per_shop', { gst_override: null }));
    assert.equal(inheritNull.body.room.gst.source, 'property', 'null is an explicit choice to inherit');
    // the mixed use property itself stays GST off
    const cfg = await f.http().get(`${API}/properties/${mixed.propertyId}/config`).set(h);
    assert.equal(cfg.body.config.gst_enabled, false);
  });

  it('the property config GST changes what a unit that inherits reports', async () => {
    const unit = (await post(pg.floorId, unitBody('room', 'per_bed'))).body.room;
    assert.equal(unit.gst.enabled, false);
    assert.equal((await f.http().patch(`${API}/properties/${pg.propertyId}/config`).set(h).send({ gst_enabled: true, gst_rate_bps: 500 })).status, 200);
    const seen = await f.http().get(`${API}/rooms/${unit.public_id}`).set(h);
    assert.deepEqual(seen.body.room.gst, { enabled: true, rate_bps: 500, source: 'property' });
    await f.http().patch(`${API}/properties/${pg.propertyId}/config`).set(h).send({ gst_enabled: false });
  });

  it('the database CHECK constraints are a real safety net', async () => {
    const [[floor]] = await f.fx.query('SELECT `id` FROM `floor` WHERE `public_id` = ?', [commercial.floorId]);
    const insert = (cols, vals) => f.fx.query(
      `INSERT INTO \`room\` (\`public_id\`, \`owner_account_id\`, \`floor_id\`, \`name\`, \`sharing_type\`, \`capacity\`, \`base_rent_paise\`, \`unit_category\`, ${cols}) VALUES (UUID(), ?, ?, ?, 'custom', 1, 100, 'shop', ${vals.map(() => '?').join(', ')})`,
      [acct.accountId, floor.id, unitName(), ...vals]
    );
    await assert.rejects(insert('`rent_basis`', ['per_sqft']), isCheckViolation, 'per_sqft without an area');
    await assert.rejects(insert('`rent_basis`, `area_sqft`', ['per_sqft', 0]), isCheckViolation, 'per_sqft with area 0');
    await assert.rejects(insert('`rent_basis`, `gst_rate_bps_override`', ['per_shop', 500]), isCheckViolation, 'a rate without the override');
    await assert.rejects(insert('`rent_basis`, `gst_override`, `gst_rate_bps_override`', ['per_shop', 1, 2801]), isCheckViolation, 'a rate above 2800');
    await insert('`rent_basis`, `gst_override`, `gst_rate_bps_override`', ['per_shop', 1, 2800]);
  });
});

describe('property config', () => {
  let acct;
  let token;
  let h;
  let staffHeaders;
  let property;

  before(async () => {
    acct = await f.createAccount({ name: 'Config Co' });
    token = f.tokenFor(acct);
    h = f.auth(token);
    const staff = await f.addUser(acct.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'A Staff' });
    staff.accountId = acct.accountId;
    staff.accountPublicId = acct.accountPublicId;
    staffHeaders = f.auth(f.tokenFor(staff));
    property = await makeProperty(token, 'pg');
  });
  after(f.cleanup);

  const getCfg = (id = property.propertyId, headers = h) => f.http().get(`${API}/properties/${id}/config`).set(headers);
  const patchCfg = (body, id = property.propertyId, headers = h) => f.http().patch(`${API}/properties/${id}/config`).set(headers).send(body);

  it('create returns the property, its config and the default building, with the same defaults for every type', async () => {
    assert.deepEqual(Object.keys(property.body).sort(), ['config', 'default_building', 'property']);
    assert.deepEqual(property.body.config, {
      unit_label: null, unit_label_plural: null, upi_vpa: null, upi_payee_name: null,
      gst_enabled: false, gst_rate_bps: 0, escalation_enabled: false, escalation_pct_bps: 0, escalation_cycle_months: 12, proration_enabled: true,
      deposit_mode: null, deposit_months: null, deposit_fixed_paise: null, due_day_default: null, late_fee_enabled: false, late_fee_paise_per_day: 0, late_fee_grace_days: 0,
      updated_at: property.body.config.updated_at,
    });
    for (const type of ['residential', 'hostel', 'independent_house', 'commercial', 'mixed_use', 'coworking']) {
      const p = await makeProperty(token, type);
      assert.equal(p.body.config.gst_enabled, false, `${type} starts with GST off`);
      assert.equal(p.body.config.gst_rate_bps, 0, `${type} has no rate yet`);
      assert.equal(p.body.config.escalation_enabled, false, `${type} starts with no yearly increase`);
      assert.equal(p.body.config.proration_enabled, true, `${type} keeps day based part months on`);
      const [[row]] = await f.fx.query('SELECT pc.gst_enabled, pc.gst_rate_bps, pc.escalation_enabled FROM property_config pc JOIN property p ON p.id = pc.property_id WHERE p.public_id = ?', [p.propertyId]);
      assert.deepEqual([row.gst_enabled, row.gst_rate_bps, row.escalation_enabled], [0, 0, 0], `${type} row in the database`);
    }
    assert.deepEqual(property.body.property.allowed_units, allowedUnits('pg'));
  });

  it('create accepts a config, and enabling GST needs a rate above 0', async () => {
    const res = await makeProperty(token, 'commercial', { config: { gst_enabled: false, unit_label: 'Shutter', unit_label_plural: 'Shutters', upi_vpa: 'shop.owner@okaxis', escalation_enabled: true, escalation_pct_bps: 500 } });
    assert.equal(res.body.config.gst_enabled, false);
    assert.equal(res.body.config.unit_label, 'Shutter');
    assert.equal(res.body.config.upi_vpa, 'shop.owner@okaxis');
    assert.equal(res.body.config.escalation_pct_bps, 500);
    const bad = await f.http().post(`${API}/properties`).set(h).send({ name: 'Never created', type: 'pg', config: { gst_enabled: true } });
    assert.equal(bad.status, 400, 'GST on without a rate');
    for (const type of ['commercial', 'mixed_use']) {
      const noRate = await f.http().post(`${API}/properties`).set(h).send({ name: `No rate ${type}`, type, config: { gst_enabled: true } });
      assert.equal(noRate.status, 400, `${type}: GST on without a rate`);
      assert.equal(noRate.body.error, 'gst_rate_bps must be above 0 when gst_enabled is true');
      assert.equal(await f.count('SELECT COUNT(*) FROM `property` WHERE `name` = ? AND `owner_account_id` = ?', [`No rate ${type}`, acct.accountId]), 0);
      const withRate = await makeProperty(token, type, { config: { gst_enabled: true, gst_rate_bps: 1800 } });
      assert.equal(withRate.body.config.gst_enabled, true);
      assert.equal(withRate.body.config.gst_rate_bps, 1800);
    }
    assert.equal(await f.count('SELECT COUNT(*) FROM `property` WHERE `name` = ? AND `owner_account_id` = ?', ['Never created', acct.accountId]), 0, 'nothing was created');
    for (const config of ['x', [], 5, null, { nope: 1 }, { property_id: 1 }]) {
      assert.equal((await f.http().post(`${API}/properties`).set(h).send({ name: 'Bad config', type: 'pg', config })).status, 400, JSON.stringify(config));
    }
  });

  it('the list reports type, city, unit labels and counts for the switcher', async () => {
    const p = await makeProperty(token, 'coworking', { city: 'Pune', config: { unit_label: 'Desk', unit_label_plural: 'Desks' } });
    await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send(unitBody('room', 'per_desk', { capacity: 4 }));
    await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send(unitBody('cabin', 'per_office'));
    const res = await f.http().get(`${API}/properties`).set(h);
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body), ['properties']);
    const item = res.body.properties.find((x) => x.public_id === p.propertyId);
    assert.equal(item.type, 'coworking');
    assert.equal(item.city, 'Pune');
    assert.equal(item.unit_label, 'Desk');
    assert.equal(item.unit_label_plural, 'Desks');
    assert.deepEqual(item.counts, { units: 2, beds: 4 });
    const plain = res.body.properties.find((x) => x.public_id === property.propertyId);
    assert.deepEqual([plain.unit_label, plain.unit_label_plural, plain.counts], [null, null, { units: 0, beds: 0 }]);
  });

  it('GET and PATCH config: values are stored, trimmed, and an empty label clears', async () => {
    const res = await patchCfg({ unit_label: '  Room  ', unit_label_plural: 'Rooms', upi_vpa: ' pg.owner@okicici ', upi_payee_name: 'Sri Lakshmi PG', gst_enabled: true, gst_rate_bps: 1800, escalation_enabled: true, escalation_pct_bps: 1000, escalation_cycle_months: 11, proration_enabled: false });
    assert.equal(res.status, 200);
    assert.deepEqual(Object.keys(res.body).sort(), ['allowed_units', 'config']);
    assert.equal(res.body.config.unit_label, 'Room');
    assert.equal(res.body.config.upi_vpa, 'pg.owner@okicici');
    assert.equal(res.body.config.proration_enabled, false);
    assert.deepEqual((await getCfg()).body.config, res.body.config);
    const cleared = await patchCfg({ unit_label: '', unit_label_plural: null, upi_vpa: null, gst_enabled: false, escalation_enabled: false });
    assert.equal(cleared.body.config.unit_label, null);
    assert.equal(cleared.body.config.unit_label_plural, null);
    assert.equal(cleared.body.config.upi_vpa, null);
    assert.equal(cleared.body.config.gst_rate_bps, 1800, 'switching GST off keeps the rate');
    assert.equal((await patchCfg({})).status, 200, 'an empty patch changes nothing');
  });

  it('validation: VPA, labels, GST and escalation limits', async () => {
    const bads = [
      { upi_vpa: 'nobank' }, { upi_vpa: 'a@b' }, { upi_vpa: 'x@@upi' }, { upi_vpa: `${'a'.repeat(98)}@upi` }, { upi_vpa: 'with space@upi' }, { upi_vpa: 5 },
      { unit_label: 'A'.repeat(31) }, { unit_label: 'Sh<b>op' }, { unit_label: 5 }, { unit_label_plural: 'B'.repeat(41) }, { unit_label_plural: 'a>b' },
      { upi_payee_name: 'P'.repeat(101) },
      { gst_rate_bps: 2801 }, { gst_rate_bps: -1 }, { gst_rate_bps: 1.5 }, { gst_rate_bps: '1800' }, { gst_enabled: 'yes' }, { gst_enabled: 1 },
      { gst_enabled: true, gst_rate_bps: 0 },
      { escalation_pct_bps: 5001 }, { escalation_cycle_months: 0 }, { escalation_cycle_months: 61 }, { escalation_cycle_months: 1.5 },
      { escalation_enabled: true, escalation_pct_bps: 0 }, { proration_enabled: 'no' },
    ];
    for (const body of bads) assert.equal((await patchCfg(body)).status, 400, JSON.stringify(body));
    const goods = [
      { upi_vpa: 'valid.name-1_x@okaxis' }, { upi_vpa: `${'a'.repeat(94)}@upi` }, { unit_label: 'A'.repeat(30) }, { unit_label_plural: 'B'.repeat(40) },
      { gst_enabled: true, gst_rate_bps: 2800 }, { escalation_enabled: true, escalation_pct_bps: 5000, escalation_cycle_months: 60 }, { escalation_cycle_months: 1 },
    ];
    for (const body of goods) assert.equal((await patchCfg(body)).status, 200, JSON.stringify(body));
    const merged = await patchCfg({ gst_enabled: false, escalation_enabled: false });
    assert.equal(merged.status, 200);
    // cross checks use the stored value for what the patch leaves out
    await patchCfg({ gst_rate_bps: 0 });
    assert.equal((await patchCfg({ gst_enabled: true })).status, 400, 'enabling GST with a stored rate of 0');
    assert.equal((await patchCfg({ gst_enabled: true, gst_rate_bps: 900 })).status, 200);
    assert.equal((await patchCfg({ gst_rate_bps: 0 })).status, 400, 'a rate of 0 while GST is on');
  });

  it('mass assignment: ids, parent keys and unknown fields are refused', async () => {
    for (const key of ['id', 'public_id', 'owner_account_id', 'property_id', 'created_at', 'updated_at', 'unit_label_x', 'gstin', 'upi_vpa_x', 'type', 'name']) {
      const res = await patchCfg({ [key]: 1 });
      assert.equal(res.status, 400, key);
      assert.equal(res.body.error, `field not allowed: ${key}`);
    }
  });

  it('only the owner can change the config or add a property, staff can read the config', async () => {
    assert.equal((await getCfg(undefined, staffHeaders)).status, 200);
    const denied = await patchCfg({ upi_vpa: 'thief@upi' }, undefined, staffHeaders);
    assert.equal(denied.status, 403);
    assert.notEqual((await getCfg()).body.config.upi_vpa, 'thief@upi', 'unchanged');
    const withConfig = await f.http().post(`${API}/properties`).set(staffHeaders).send({ name: 'Staff Made', type: 'pg', config: { upi_vpa: 'thief@upi' } });
    assert.equal(withConfig.status, 403);
    assert.equal(await f.count('SELECT COUNT(*) FROM `property` WHERE `name` = ? AND `owner_account_id` = ?', ['Staff Made', acct.accountId]), 0);
    const plain = await f.http().post(`${API}/properties`).set(staffHeaders).send({ name: 'Staff Made Plain', type: 'pg' });
    assert.equal(plain.status, 403, 'adding a property is owner only, with or without a config');
    assert.equal(await f.count('SELECT COUNT(*) FROM `property` WHERE `name` = ? AND `owner_account_id` = ?', ['Staff Made Plain', acct.accountId]), 0);
  });

  it('a config patch changes nothing else: not the property, not a unit, not a bed', async () => {
    const p = await makeProperty(token, 'mixed_use');
    const unit = (await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send(unitBody('room', 'per_bed'))).body;
    const before = [await f.snapshot('property', p.propertyId), await f.snapshot('room', unit.room.public_id), await f.snapshot('bed', unit.beds[0].public_id)];
    assert.equal((await patchCfg({ gst_enabled: true, gst_rate_bps: 1800, unit_label: 'Unit', escalation_enabled: true, escalation_pct_bps: 300 }, p.propertyId)).status, 200);
    const after = [await f.snapshot('property', p.propertyId), await f.snapshot('room', unit.room.public_id), await f.snapshot('bed', unit.beds[0].public_id)];
    assert.deepEqual(after, before);
  });

  it('deleting a property with a config row works and removes the row', async () => {
    const p = await makeProperty(token, 'commercial', { config: { upi_vpa: 'gone@upi' } });
    assert.equal(await f.count('SELECT COUNT(*) FROM `property_config` pc JOIN `property` p ON p.id = pc.property_id WHERE p.public_id = ?', [p.propertyId]), 1);
    const [[prop]] = await f.fx.query('SELECT `id` FROM `property` WHERE `public_id` = ?', [p.propertyId]);
    const del = await f.http().delete(`${API}/properties/${p.propertyId}`).set(h);
    assert.equal(del.status, 200);
    assert.equal(await f.count('SELECT COUNT(*) FROM `property_config` WHERE `property_id` = ?', [prop.id]), 0, 'the config went with it');
    assert.equal((await getCfg(p.propertyId)).status, 404);
  });

  it('a config row can never point at another owner property, and a missing row is filled in on first use', async () => {
    const other = await f.createAccount({ name: 'Other Config Co' });
    const [[prop]] = await f.fx.query('SELECT `id` FROM `property` WHERE `public_id` = ?', [property.propertyId]);
    await f.fx.query('DELETE FROM `property_config` WHERE `property_id` = ?', [prop.id]);
    await assert.rejects(
      f.fx.query('INSERT INTO `property_config` (`public_id`, `owner_account_id`, `property_id`) VALUES (UUID(), ?, ?)', [other.accountId, prop.id]),
      (e) => e.code === 'ER_NO_REFERENCED_ROW_2',
      'the composite foreign key refuses another owner'
    );
    await f.fx.query('INSERT INTO `property_config` (`public_id`, `owner_account_id`, `property_id`) VALUES (UUID(), ?, ?)', [acct.accountId, prop.id]);
    await assert.rejects(
      f.fx.query('INSERT INTO `property_config` (`public_id`, `owner_account_id`, `property_id`) VALUES (UUID(), ?, ?)', [acct.accountId, prop.id]),
      (e) => e.code === 'ER_DUP_ENTRY',
      'one row per property'
    );
    await f.fx.query('DELETE FROM `property_config` WHERE `property_id` = ?', [prop.id]);
    const again = await getCfg();
    assert.equal(again.status, 200);
    assert.equal(await f.count('SELECT COUNT(*) FROM `property_config` WHERE `property_id` = ?', [prop.id]), 1);
  });

  it('the config check constraints refuse a bad row in the database too', async () => {
    const [[prop]] = await f.fx.query('SELECT `id` FROM `property` WHERE `public_id` = ?', [property.propertyId]);
    for (const set of ['`gst_rate_bps` = 2801', '`gst_enabled` = 1, `gst_rate_bps` = 0', '`escalation_pct_bps` = 5001', '`escalation_cycle_months` = 0', '`escalation_cycle_months` = 61', '`escalation_enabled` = 1, `escalation_pct_bps` = 0']) {
      await assert.rejects(f.fx.query(`UPDATE \`property_config\` SET ${set} WHERE \`property_id\` = ?`, [prop.id]), isCheckViolation, set);
    }
  });
});

describe('isolation and the dashboard', () => {
  let a;
  let b;
  let hA;
  let hB;
  let pA1;
  let pA2;
  let pB;

  before(async () => {
    const acctA = await f.createAccount({ name: 'Iso A' });
    const acctB = await f.createAccount({ name: 'Iso B' });
    a = f.tokenFor(acctA);
    b = f.tokenFor(acctB);
    hA = f.auth(a);
    hB = f.auth(b);
    pA1 = await makeProperty(a, 'pg');
    pA2 = await makeProperty(a, 'mixed_use');
    pB = await makeProperty(b, 'commercial');
    const room = await f.http().post(`${API}/floors/${pA1.floorId}/rooms`).set(hA).send(unitBody('room', 'per_bed', { capacity: 4 }));
    await f.fx.query("UPDATE `bed` SET `status` = 'occupied' WHERE `public_id` = ?", [room.body.beds[0].public_id]);
    await f.http().patch(`${API}/beds/${room.body.beds[1].public_id}`).set(hA).send({ status: 'reserved' });
    await f.http().post(`${API}/floors/${pA2.floorId}/rooms`).set(hA).send(unitBody('flat', 'per_flat'));
    await f.http().post(`${API}/floors/${pA2.floorId}/rooms`).set(hA).send(unitBody('shop', 'per_shop'));
    await f.http().post(`${API}/floors/${pA2.floorId}/rooms`).set(hA).send(unitBody('room', 'per_bed', { capacity: 3 }));
    await f.http().post(`${API}/floors/${pB.floorId}/rooms`).set(hB).send(unitBody('shop', 'per_shop'));
  });
  after(f.cleanup);

  it('another account gets 404 on config, rooms, structure and the dashboard of a property it does not own', async () => {
    const calls = [
      f.http().get(`${API}/properties/${pA1.propertyId}/config`).set(hB),
      f.http().patch(`${API}/properties/${pA1.propertyId}/config`).set(hB).send({ upi_vpa: 'thief@upi' }),
      f.http().get(`${API}/properties/${pA1.propertyId}/structure`).set(hB),
      f.http().get(`${API}/dashboard?property_id=${pA1.propertyId}`).set(hB),
      f.http().post(`${API}/floors/${pA1.floorId}/rooms`).set(hB).send(unitBody('room', 'per_bed')),
      f.http().get(`${API}/floors/${pA1.floorId}/rooms`).set(hB),
    ];
    for (const res of await Promise.all(calls)) assert.equal(res.status, 404);
    const list = await f.http().get(`${API}/properties`).set(hB);
    assert.deepEqual(list.body.properties.map((p) => p.public_id), [pB.propertyId], 'the list holds only its own');
    assert.equal((await f.http().get(`${API}/properties/${pA1.propertyId}/config`).set(hA)).body.config.upi_vpa, null, 'untouched');
  });

  it('the dashboard scope: all is the default, a malformed id is a 400, a foreign or unknown one a 404', async () => {
    const all = await f.http().get(`${API}/dashboard`).set(hA);
    const explicit = await f.http().get(`${API}/dashboard?property_id=all`).set(hA);
    assert.equal(all.status, 200);
    assert.deepEqual(explicit.body, all.body);
    assert.equal(all.body.property_id, 'all');
    for (const bad of [pB.propertyId, '00000000-0000-4000-8000-000000000000']) {
      const res = await f.http().get(`${API}/dashboard`).query({ property_id: bad }).set(hA);
      assert.equal(res.status, 404, JSON.stringify(bad));
    }
    for (const bad of ['not-a-uuid', '0', '', ' ']) {
      const res = await f.http().get(`${API}/dashboard`).query({ property_id: bad }).set(hA);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.deepEqual(res.body, { error: 'property_id is invalid' });
    }
    const arrayParam = await f.http().get(`${API}/dashboard?property_id=all&property_id=all`).set(hA);
    assert.equal(arrayParam.status, 400, 'a repeated parameter is not a valid id');
  });

  it('groups stay apart, zero groups are omitted and percentages are whole numbers', async () => {
    const one = await f.http().get(`${API}/dashboard?property_id=${pA1.propertyId}`).set(hA);
    assert.equal(one.status, 200);
    assert.ok(!('by_property' in one.body), 'no by_property for one property');
    assert.deepEqual(Object.keys(one.body).sort(), [...DASH_MONEY_KEYS, 'occupancy', 'property_id'].sort());
    assert.deepEqual(one.body.occupancy, { beds: { total: 4, occupied: 1, vacant: 2, reserved: 1, percent: 25 } });
    const two = await f.http().get(`${API}/dashboard?property_id=${pA2.propertyId}`).set(hA);
    assert.deepEqual(two.body.occupancy, {
      beds: { total: 3, occupied: 0, vacant: 3, reserved: 0, percent: 0 },
      flats: { total: 1, occupied: 0, vacant: 1, percent: 0 },
      shops_offices: { total: 1, occupied: 0, vacant: 1, percent: 0 },
    });
    assert.ok(!('desks' in two.body.occupancy));
  });

  it('scope all adds up exactly the single property scopes, group by group, and lists each property', async () => {
    const all = await f.http().get(`${API}/dashboard`).set(hA);
    const singles = await Promise.all([pA1, pA2].map((p) => f.http().get(`${API}/dashboard?property_id=${p.propertyId}`).set(hA)));
    const sum = {};
    for (const s of singles) {
      for (const [group, g] of Object.entries(s.body.occupancy)) {
        sum[group] = sum[group] || { total: 0, occupied: 0, vacant: 0, reserved: 0 };
        for (const k of ['total', 'occupied', 'vacant', 'reserved']) sum[group][k] += g[k] || 0;
      }
    }
    for (const [group, g] of Object.entries(all.body.occupancy)) {
      for (const k of ['total', 'occupied', 'vacant']) assert.equal(g[k], sum[group][k], `${group}.${k}`);
    }
    assert.deepEqual(Object.keys(all.body.occupancy).sort(), Object.keys(sum).sort());
    assert.equal(all.body.occupancy.beds.total, 7);
    assert.equal(all.body.by_property.length, 2, 'only its own properties');
    const rows = Object.fromEntries(all.body.by_property.map((r) => [r.property_id, r]));
    assert.deepEqual(rows[pA1.propertyId].occupancy, singles[0].body.occupancy);
    assert.deepEqual(rows[pA2.propertyId].occupancy, singles[1].body.occupancy);
    assert.deepEqual(Object.keys(rows[pA1.propertyId]).sort(), [...DASH_MONEY_KEYS, 'name', 'occupancy', 'property_id', 'type'].sort());
    assert.ok(!JSON.stringify(all.body).includes(pB.propertyId), 'nothing of the other account');
    const bAll = await f.http().get(`${API}/dashboard`).set(hB);
    assert.deepEqual(bAll.body.occupancy, { shops_offices: { total: 1, occupied: 0, vacant: 1, percent: 0 } });
  });

  it('an account with nothing has an empty dashboard, and the structure endpoint keeps its old occupancy shape', async () => {
    const empty = await f.createAccount({ name: 'Empty Dash' });
    const res = await f.http().get(`${API}/dashboard`).set(f.auth(f.tokenFor(empty)));
    assert.deepEqual(res.body, {
      property_id: 'all', occupancy: {}, by_property: [],
      collected_paise: 0, pending_paise: 0, overdue_paise: 0, collection_rate_percent: 0, advance_credit_paise: 0, overdue_count: 0, pending_count: 0, pending_utility_bills: 0, pending_verifications: 0,
      trend_6m: res.body.trend_6m,
    });
    assert.equal(res.body.trend_6m.length, 6);
    const structure = await f.http().get(`${API}/properties/${pA2.propertyId}/structure`).set(hA);
    assert.deepEqual(Object.keys(structure.body.occupancy).sort(), ['beds', 'units']);
    assert.equal(structure.body.occupancy.units.total, 2, 'whole units: the flat and the shop');
    assert.equal(structure.body.occupancy.beds.total, 3);
    const rooms = structure.body.buildings[0].floors[0].rooms;
    const shop = rooms.find((r) => r.unit_category === 'shop');
    assert.deepEqual(Object.keys(shop.gst).sort(), ['enabled', 'rate_bps', 'source']);
    assert.equal(shop.monthly_rent_paise, 100000);
  });

  it('staff can read the dashboard', async () => {
    const owner = await f.createAccount({ name: 'Staff Dash' });
    const staff = await f.addUser(owner.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'S' });
    staff.accountId = owner.accountId;
    staff.accountPublicId = owner.accountPublicId;
    assert.equal((await f.http().get(`${API}/dashboard`).set(f.auth(f.tokenFor(staff)))).status, 200);
  });
});

describe('the audit trail for config', () => {
  let acct;
  let token;
  let h;

  before(async () => {
    acct = await f.createAccount({ name: 'Audit Config Co' });
    token = f.tokenFor(acct);
    h = f.auth(token);
  });
  after(f.cleanup);

  const rows = async (entityId) => {
    const [r] = await f.fx.query('SELECT `action`, `entity_type`, `summary`, `changes` FROM `activity_log` WHERE `owner_account_id` = ? AND `entity_public_id` = ? ORDER BY `id`', [acct.accountId, entityId]);
    return r;
  };

  it('property_config.update is written with the changed keys, and the UPI value is redacted', async () => {
    const p = await makeProperty(token, 'pg');
    const res = await f.http().patch(`${API}/properties/${p.propertyId}/config`).set(h).send({ upi_vpa: 'secret.owner@okaxis', unit_label: 'Room', gst_enabled: true, gst_rate_bps: 1800 });
    assert.equal(res.status, 200);
    const list = await rows(p.propertyId);
    const row = list.find((r) => r.action === 'property_config.update');
    assert.ok(row, 'a row was written');
    assert.equal(row.entity_type, 'property_config');
    assert.deepEqual(Object.keys(row.changes).sort(), ['gst_enabled', 'gst_rate_bps', 'unit_label', 'upi_vpa']);
    assert.deepEqual(row.changes.upi_vpa, { from: '[redacted]', to: '[redacted]' }, 'the key is logged as changed, the value never');
    assert.deepEqual(row.changes.unit_label, { from: null, to: 'Room' });
    assert.deepEqual(row.changes.gst_rate_bps, { from: 0, to: 1800 });
    assert.match(row.summary, /^Updated settings of property "[^"]+": upi_vpa, unit_label, gst_enabled, gst_rate_bps$/);
    assert.ok(!JSON.stringify(list).includes('secret.owner'), 'the VPA is nowhere in the trail');
    assert.ok(!row.summary.includes('okaxis'));
  });

  it('a patch that changes nothing writes no row, and a refused patch writes none either', async () => {
    const p = await makeProperty(token, 'pg');
    await f.http().patch(`${API}/properties/${p.propertyId}/config`).set(h).send({ unit_label: 'Same' });
    const count = (await rows(p.propertyId)).filter((r) => r.action === 'property_config.update').length;
    await f.http().patch(`${API}/properties/${p.propertyId}/config`).set(h).send({ unit_label: 'Same' });
    await f.http().patch(`${API}/properties/${p.propertyId}/config`).set(h).send({ gst_rate_bps: 99999 });
    assert.equal((await rows(p.propertyId)).filter((r) => r.action === 'property_config.update').length, count);
  });

  it('property.create lists the non default config, with the UPI value redacted', async () => {
    const p = await makeProperty(token, 'commercial', { config: { upi_vpa: 'created.owner@okaxis', unit_label: 'Shutter', gst_enabled: true, gst_rate_bps: 1800, escalation_enabled: true, escalation_pct_bps: 500 } });
    const row = (await rows(p.propertyId)).find((r) => r.action === 'property.create');
    assert.deepEqual(row.changes['config.upi_vpa'], { from: '[redacted]', to: '[redacted]' });
    assert.deepEqual(row.changes['config.unit_label'], { from: null, to: 'Shutter' });
    assert.deepEqual(row.changes['config.gst_enabled'], { from: null, to: 1 });
    assert.ok(!JSON.stringify(row).includes('created.owner'));
    const plain = await makeProperty(token, 'commercial');
    const plainRow = (await rows(plain.propertyId)).find((r) => r.action === 'property.create');
    assert.ok(!('config.gst_enabled' in plainRow.changes), 'a plain create lists no GST: nothing was switched on');
  });

  it('a GSTIN is redacted wherever it appears in a change, ready for the tenant brick', async () => {
    const entityId = '11111111-1111-4111-8111-111111111111';
    const ok = await audit.record(
      { ownerAccountId: acct.accountId, actorUserId: acct.userId, actorRole: 'owner' },
      { action: 'property_config.update', entityType: 'property_config', entityPublicId: entityId, summary: 'test', changes: { gstin: { from: null, to: '27ABCDE1234F1Z5' }, 'tenant.gstin': { from: null, to: '29AAAPL1234C1ZV' }, business_name: { from: null, to: 'Acme' } } }
    );
    assert.equal(ok, true);
    const [row] = await rows(entityId);
    assert.deepEqual(row.changes.gstin, { from: '[redacted]', to: '[redacted]' });
    assert.deepEqual(row.changes['tenant.gstin'], { from: '[redacted]', to: '[redacted]' });
    assert.deepEqual(row.changes.business_name, { from: null, to: 'Acme' });
    assert.ok(!JSON.stringify(row).includes('27ABCDE'));
  });

  it('room.create and room.update carry the new unit fields', async () => {
    const p = await makeProperty(token, 'commercial');
    const res = await f.http().post(`${API}/floors/${p.floorId}/rooms`).set(h).send({ name: 'Shop 9', unit_category: 'shop', rent_basis: 'per_sqft', base_rent_paise: 9500, area_sqft: 300, gst_override: true, gst_rate_bps_override: 500 });
    assert.equal(res.status, 201);
    const id = res.body.room.public_id;
    await f.http().patch(`${API}/rooms/${id}`).set(h).send({ gst_override: false });
    const list = await rows(id);
    assert.deepEqual(list.map((r) => r.action), ['room.create', 'room.update']);
    assert.deepEqual(list[0].changes.unit_category, { from: null, to: 'shop' });
    assert.deepEqual(list[0].changes.rent_basis, { from: null, to: 'per_sqft' });
    assert.deepEqual(list[0].changes.gst_rate_bps_override, { from: null, to: 500 });
    assert.deepEqual(list[1].changes.gst_override, { from: 1, to: 0 });
    assert.deepEqual(list[1].changes.gst_rate_bps_override, { from: 500, to: null });
    assert.equal(list[0].summary, 'Added shop "Shop 9"');
  });
});

describe('migration 0008 on a database that has per_unit rows', () => {
  const scratch = 'rental_saas_mig8_test';
  let conn;

  before(async () => {
    await f.assertTestDatabase();
    conn = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER, password: process.env.DB_PASSWORD || '', multipleStatements: true,
    });
    await conn.query(`DROP DATABASE IF EXISTS \`${scratch}\``);
    await conn.query(`CREATE DATABASE \`${scratch}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${scratch}\``);
  });
  after(async () => {
    try { await conn.query(`DROP DATABASE IF EXISTS \`${scratch}\``); } finally { await conn.end(); }
  });

  const dir = path.join(__dirname, '..', '..', 'database', 'migrations');
  const run = (file) => conn.query(fs.readFileSync(path.join(dir, file), 'utf8'));

  it('upgrades per_unit to per_flat, gives flats their category, fills config rows, and is safe to run twice', async () => {
    for (const file of fs.readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0008').sort()) await run(file);

    await conn.query("INSERT INTO owner_account (public_id, name) VALUES ('00000000-0000-4000-8000-0000000000a1', 'Old Co')");
    const [[acc]] = await conn.query('SELECT id FROM owner_account LIMIT 1');
    const prop = async (pid, name, type) => {
      await conn.query('INSERT INTO property (public_id, owner_account_id, name, type) VALUES (?, ?, ?, ?)', [pid, acc.id, name, type]);
      const [[p]] = await conn.query('SELECT id FROM property WHERE public_id = ?', [pid]);
      await conn.query('INSERT INTO building (public_id, owner_account_id, property_id, name, is_default) VALUES (UUID(), ?, ?, "Main", 1)', [acc.id, p.id]);
      const [[b]] = await conn.query('SELECT id FROM building WHERE property_id = ?', [p.id]);
      await conn.query('INSERT INTO floor (public_id, owner_account_id, building_id, label) VALUES (UUID(), ?, ?, "G")', [acc.id, b.id]);
      const [[fl]] = await conn.query('SELECT id FROM floor WHERE building_id = ?', [b.id]);
      return fl.id;
    };
    const aptFloor = await prop('00000000-0000-4000-8000-0000000000b1', 'Old Apartments', 'residential');
    const pgFloor = await prop('00000000-0000-4000-8000-0000000000b2', 'Old PG', 'pg');
    const room = (floor, name, basis) => conn.query(
      "INSERT INTO room (public_id, owner_account_id, floor_id, name, sharing_type, capacity, base_rent_paise, rent_basis) VALUES (UUID(), ?, ?, ?, 'custom', 2, 100, ?)",
      [acc.id, floor, name, basis]
    );
    await room(aptFloor, 'Flat 1', 'per_unit');
    await room(aptFloor, 'Flat 2', 'per_unit');
    await room(pgFloor, 'Room 1', 'per_bed');

    await run('0008_property_types_config.sql');
    const state = async () => {
      const [rooms] = await conn.query('SELECT name, unit_category, rent_basis, gst_override FROM room ORDER BY name');
      const [cfg] = await conn.query('SELECT p.name, pc.gst_enabled, pc.gst_rate_bps FROM property_config pc JOIN property p ON p.id = pc.property_id ORDER BY p.name');
      const [[col]] = await conn.query("SELECT column_type FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'room' AND column_name = 'rent_basis'");
      return JSON.stringify({ rooms, cfg, enumType: col.column_type || col.COLUMN_TYPE });
    };
    const first = JSON.parse(await state());
    assert.deepEqual(first.rooms, [
      { name: 'Flat 1', unit_category: 'flat', rent_basis: 'per_flat', gst_override: null },
      { name: 'Flat 2', unit_category: 'flat', rent_basis: 'per_flat', gst_override: null },
      { name: 'Room 1', unit_category: 'room', rent_basis: 'per_bed', gst_override: null },
    ]);
    assert.deepEqual(first.cfg, [{ name: 'Old Apartments', gst_enabled: 0, gst_rate_bps: 0 }, { name: 'Old PG', gst_enabled: 0, gst_rate_bps: 0 }]);
    assert.ok(!first.enumType.includes('per_unit'), 'the old value is gone from the enum');
    assert.ok(first.enumType.includes('per_sqft'));

    const snapshotBefore = await state();
    await run('0008_property_types_config.sql');
    await run('0008_property_types_config.sql');
    assert.equal(await state(), snapshotBefore, 'running it again changes nothing');
    const [[cfgCount]] = await conn.query('SELECT COUNT(*) AS c FROM property_config');
    assert.equal(Number(cfgCount.c), 2, 'no duplicate config rows');
  });

  it('no property type gets GST on at migration time', async () => {
    const [[acc]] = await conn.query('SELECT id FROM owner_account LIMIT 1');
    await conn.query("INSERT INTO property (public_id, owner_account_id, name, type) VALUES ('00000000-0000-4000-8000-0000000000b3', ?, 'Late Complex', 'commercial')", [acc.id]);
    await conn.query("INSERT INTO property (public_id, owner_account_id, name, type) VALUES ('00000000-0000-4000-8000-0000000000b4', ?, 'Late Mixed', 'mixed_use')", [acc.id]);
    await run('0008_property_types_config.sql');
    const [rows] = await conn.query("SELECT p.name, pc.gst_enabled, pc.gst_rate_bps FROM property_config pc JOIN property p ON p.id = pc.property_id WHERE p.name LIKE 'Late %' ORDER BY p.name");
    assert.deepEqual(rows, [{ name: 'Late Complex', gst_enabled: 0, gst_rate_bps: 0 }, { name: 'Late Mixed', gst_enabled: 0, gst_rate_bps: 0 }]);
  });
});

describe('the activity list follows a property', () => {
  let acct;
  let h;
  let other;
  let hOther;
  let p1;
  let p2;
  const expected = [];
  const entities = { p1: new Set(), p2: new Set() };

  before(async () => {
    acct = await f.createAccount({ name: 'Activity Property Co' });
    h = f.auth(f.tokenFor(acct));
    other = await f.createAccount({ name: 'Activity Other Co' });
    hOther = f.auth(f.tokenFor(other));
    const token = f.tokenFor(acct);

    // Everything below happens inside property 1. Every step is a write that must carry the property.
    p1 = await makeProperty(token, 'mixed_use');
    expected.push('property.create', 'floor.create');
    entities.p1.add(p1.propertyId).add(p1.floorId);
    const must = (res, status = 201) => { assert.equal(res.status, status, JSON.stringify(res.body)); return res; };

    const b2 = must(await f.http().post(`${API}/properties/${p1.propertyId}/buildings`).set(h).send({ name: 'Annex' }));
    expected.push('building.create');
    entities.p1.add(b2.body.building.public_id);
    const f2 = must(await f.http().post(`${API}/buildings/${b2.body.building.public_id}/floors`).set(h).send({ label: 'Annex floor' }));
    expected.push('floor.create');
    entities.p1.add(f2.body.floor.public_id);
    const mg = must(await f.http().post(`${API}/properties/${p1.propertyId}/meter-groups`).set(h).send({ name: 'Main meter' }));
    expected.push('meter_group.create');
    entities.p1.add(mg.body.meter_group.public_id);
    must(await f.http().patch(`${API}/meter-groups/${mg.body.meter_group.public_id}`).set(h).send({ name: 'Main meter 2' }), 200);
    expected.push('meter_group.update');
    must(await f.http().patch(`${API}/properties/${p1.propertyId}/config`).set(h).send({ unit_label: 'Unit' }), 200);
    expected.push('property_config.update');
    must(await f.http().patch(`${API}/properties/${p1.propertyId}`).set(h).send({ city: 'Pune' }), 200);
    expected.push('property.update');
    must(await f.http().patch(`${API}/buildings/${b2.body.building.public_id}`).set(h).send({ name: 'Annex 2' }), 200);
    expected.push('building.update');
    must(await f.http().patch(`${API}/floors/${f2.body.floor.public_id}`).set(h).send({ label: 'Annex floor 2' }), 200);
    expected.push('floor.update');

    const room = must(await f.http().post(`${API}/floors/${p1.floorId}/rooms`).set(h).send(unitBody('room', 'per_bed', { capacity: 2, autoCreateBeds: false })));
    expected.push('room.create');
    entities.p1.add(room.body.room.public_id);
    const bed = must(await f.http().post(`${API}/rooms/${room.body.room.public_id}/beds`).set(h).send({ label: 'A' }));
    expected.push('bed.create');
    entities.p1.add(bed.body.bed.public_id);
    must(await f.http().patch(`${API}/beds/${bed.body.bed.public_id}`).set(h).send({ status: 'reserved' }), 200);
    expected.push('bed.update');
    must(await f.http().patch(`${API}/rooms/${room.body.room.public_id}`).set(h).send({ name: 'Renamed' }), 200);
    expected.push('room.update');
    must(await f.http().delete(`${API}/beds/${bed.body.bed.public_id}`).set(h), 200);
    expected.push('bed.delete');
    must(await f.http().delete(`${API}/rooms/${room.body.room.public_id}`).set(h), 200);
    expected.push('room.delete');
    must(await f.http().delete(`${API}/meter-groups/${mg.body.meter_group.public_id}`).set(h), 200);
    expected.push('meter_group.delete');
    must(await f.http().delete(`${API}/floors/${f2.body.floor.public_id}`).set(h), 200);
    expected.push('floor.delete');
    must(await f.http().delete(`${API}/buildings/${b2.body.building.public_id}`).set(h), 200);
    expected.push('building.delete');

    // Property 2 gets its own rows, which must never show up for property 1
    p2 = await makeProperty(token, 'pg');
    entities.p2.add(p2.propertyId).add(p2.floorId);
    const room2 = must(await f.http().post(`${API}/floors/${p2.floorId}/rooms`).set(h).send(unitBody('room', 'per_bed')));
    entities.p2.add(room2.body.room.public_id);
    must(await f.http().patch(`${API}/properties/${p2.propertyId}/config`).set(h).send({ unit_label: 'Bed' }), 200);
  });
  after(f.cleanup);

  const list = (query = '', headers = h) => f.http().get(`${API}/activity?limit=100${query}`).set(headers);

  it('the filter returns exactly the rows of that property: create, update and delete of every kind, deleted entities included', async () => {
    const res = await list(`&property_id=${p1.propertyId}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items.map((i) => i.action).sort(), [...expected].sort());
    for (const item of res.body.items) {
      assert.ok(!entities.p2.has(item.entity_public_id), `${item.action} belongs to the other property`);
      assert.ok(!('property_public_id' in item) && !('property_id' in item), 'the link is not returned');
    }
    for (const kind of ['bed.delete', 'room.delete', 'floor.delete', 'building.delete', 'meter_group.delete']) {
      assert.ok(res.body.items.some((i) => i.action === kind), `${kind} of an entity that no longer exists is still listed`);
    }
    assert.equal(res.body.next_cursor, null);
  });

  it('the other property only sees its own rows, and a bad cursor combination still pages', async () => {
    const res = await list(`&property_id=${p2.propertyId}`);
    assert.deepEqual(res.body.items.map((i) => i.action).sort(), ['property.create', 'floor.create', 'room.create', 'property_config.update'].sort());
    const pageOne = await f.http().get(`${API}/activity?limit=5&property_id=${p1.propertyId}`).set(h);
    assert.equal(pageOne.body.items.length, 5);
    const pageTwo = await f.http().get(`${API}/activity?limit=100&property_id=${p1.propertyId}&before=${pageOne.body.next_cursor}`).set(h);
    assert.equal(pageOne.body.items.length + pageTwo.body.items.length, expected.length, 'paging keeps the filter');
    assert.ok(!pageTwo.body.items.some((i) => pageOne.body.items.some((j) => j.public_id === i.public_id)));
  });

  it('without the filter the list is unchanged: every row of the account', async () => {
    const all = await list();
    const total = await f.count('SELECT COUNT(*) FROM `activity_log` WHERE `owner_account_id` = ?', [acct.accountId]);
    assert.equal(all.body.items.length, total);
    assert.ok(total > expected.length, 'rows of both properties');
    const noRows = await f.createAccount({ name: 'No Activity Property' });
    const empty = await list('', f.auth(f.tokenFor(noRows)));
    assert.deepEqual(empty.body.items, []);
  });

  it('a foreign, deleted or unknown property id is the same 404 and confirms nothing, a malformed one is a 400', async () => {
    const foreign = await makeProperty(f.tokenFor(other), 'pg');
    const gone = await makeProperty(f.tokenFor(acct), 'pg');
    assert.equal((await f.http().delete(`${API}/properties/${gone.propertyId}`).set(h)).status, 200);
    for (const bad of [foreign.propertyId, gone.propertyId, '00000000-0000-4000-8000-000000000000']) {
      const res = await f.http().get(`${API}/activity`).query({ property_id: bad }).set(h);
      assert.equal(res.status, 404, JSON.stringify(bad));
      assert.deepEqual(res.body, { error: 'property not found' }, JSON.stringify(bad));
    }
    for (const bad of ['nope', '0', '', ' ', `${p1.propertyId}x`]) {
      const res = await f.http().get(`${API}/activity`).query({ property_id: bad }).set(h);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.deepEqual(res.body, { error: 'property_id is invalid' }, JSON.stringify(bad));
    }
    const everything = await f.http().get(`${API}/activity`).query({ property_id: 'all' }).set(h);
    assert.equal(everything.status, 200, 'all means no property filter');
    const repeated = await f.http().get(`${API}/activity?property_id=${p1.propertyId}&property_id=${p1.propertyId}`).set(h);
    assert.equal(repeated.status, 400);
    assert.deepEqual(repeated.body, { error: 'property_id is invalid' });
    const mine = await f.http().get(`${API}/activity`).query({ property_id: p1.propertyId.toUpperCase() }).set(h);
    assert.equal(mine.status, 200, 'the id is not case sensitive');
    // the other owner cannot read these properties' rows either, nor learn that they exist
    for (const id of [p1.propertyId, p2.propertyId]) {
      const res = await f.http().get(`${API}/activity`).query({ property_id: id }).set(hOther);
      assert.equal(res.status, 404, 'a second owner');
      assert.deepEqual(res.body, { error: 'property not found' });
    }
    assert.ok(!JSON.stringify((await list('', hOther)).body).includes(p1.propertyId), 'nothing of account A in B list');
  });

  it('the list stays owner only, and the property of a row is never in the response', async () => {
    const staff = await f.addUser(acct.accountId, { phone: f.randomPhone(), role: 'staff', userName: 'S' });
    staff.accountId = acct.accountId;
    staff.accountPublicId = acct.accountPublicId;
    const res = await f.http().get(`${API}/activity?property_id=${p1.propertyId}`).set(f.auth(f.tokenFor(staff)));
    assert.equal(res.status, 403);
    const owner = await list(`&property_id=${p1.propertyId}`);
    for (const item of owner.body.items) assert.deepEqual(Object.keys(item).sort(), ['action', 'actor', 'created_at', 'entity_public_id', 'entity_type', 'public_id', 'summary']);
  });

  it('auth and account rows carry no property, and a row written for a property needs a valid id', async () => {
    const [rows] = await f.fx.query("SELECT `action`, `property_public_id` FROM `activity_log` WHERE `owner_account_id` = ? AND `action` LIKE 'auth.%'", [acct.accountId]);
    for (const r of rows) assert.equal(r.property_public_id, null);
    const audit = require('../src/modules/audit/audit.service');
    const ctx = { ownerAccountId: acct.accountId, actorUserId: acct.userId, actorRole: 'owner' };
    await audit.record(ctx, { action: 'property.update', entityType: 'property', entityPublicId: null, summary: 'bad link', propertyPublicId: 'not-a-uuid' });
    const [[bad]] = await f.fx.query("SELECT `property_public_id` FROM `activity_log` WHERE `owner_account_id` = ? AND `summary` = 'bad link'", [acct.accountId]);
    assert.equal(bad.property_public_id, null, 'an invalid id is dropped, never stored');
  });
});

describe('migration 0009 backfills the property of old audit rows and is safe to run twice', () => {
  const scratch = 'rental_saas_mig9_test';
  let conn;
  const dir = path.join(__dirname, '..', '..', 'database', 'migrations');
  const run = (file) => conn.query(fs.readFileSync(path.join(dir, file), 'utf8'));

  before(async () => {
    await f.assertTestDatabase();
    conn = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost', port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER, password: process.env.DB_PASSWORD || '', multipleStatements: true,
    });
    await conn.query(`DROP DATABASE IF EXISTS \`${scratch}\``);
    await conn.query(`CREATE DATABASE \`${scratch}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${scratch}\``);
  });
  after(async () => {
    try { await conn.query(`DROP DATABASE IF EXISTS \`${scratch}\``); } finally { await conn.end(); }
  });

  it('resolves every kind of entity that still exists, leaves deleted and auth rows empty, and a second run changes nothing', async () => {
    for (const file of fs.readdirSync(dir).filter((x) => x.endsWith('.sql') && x < '0009').sort()) await run(file);

    const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    await conn.query('INSERT INTO owner_account (public_id, name) VALUES (?, "Old Co"), (?, "Old Co 2")', [uid(1), uid(2)]);
    const [[a]] = await conn.query('SELECT id FROM owner_account WHERE public_id = ?', [uid(1)]);
    const [[b]] = await conn.query('SELECT id FROM owner_account WHERE public_id = ?', [uid(2)]);
    await conn.query('INSERT INTO property (public_id, owner_account_id, name, type) VALUES (?, ?, "P1", "pg"), (?, ?, "P2", "pg")', [uid(10), a.id, uid(11), a.id]);
    const [[p1]] = await conn.query('SELECT id FROM property WHERE public_id = ?', [uid(10)]);
    await conn.query('INSERT INTO building (public_id, owner_account_id, property_id, name, is_default) VALUES (?, ?, ?, "B", 1)', [uid(20), a.id, p1.id]);
    const [[bld]] = await conn.query('SELECT id FROM building WHERE public_id = ?', [uid(20)]);
    await conn.query('INSERT INTO floor (public_id, owner_account_id, building_id, label) VALUES (?, ?, ?, "G")', [uid(30), a.id, bld.id]);
    const [[flr]] = await conn.query('SELECT id FROM floor WHERE public_id = ?', [uid(30)]);
    await conn.query("INSERT INTO room (public_id, owner_account_id, floor_id, name, sharing_type, capacity, base_rent_paise) VALUES (?, ?, ?, 'R', 'double', 2, 100)", [uid(40), a.id, flr.id]);
    const [[room]] = await conn.query('SELECT id FROM room WHERE public_id = ?', [uid(40)]);
    await conn.query("INSERT INTO bed (public_id, owner_account_id, room_id, label) VALUES (?, ?, ?, 'A')", [uid(50), a.id, room.id]);
    await conn.query("INSERT INTO meter_group (public_id, owner_account_id, property_id, name) VALUES (?, ?, ?, 'M')", [uid(60), a.id, p1.id]);

    const log = (n, accountId, type, entity, action = 'x.y') => conn.query(
      'INSERT INTO activity_log (public_id, owner_account_id, action, entity_type, entity_public_id, summary) VALUES (?, ?, ?, ?, ?, "s")',
      [uid(n), accountId, action, type, entity]
    );
    await log(100, a.id, 'property', uid(10));
    await log(101, a.id, 'property_config', uid(10));
    await log(102, a.id, 'property', uid(99));             // a property that was deleted: the entity id is the property id
    await log(103, a.id, 'building', uid(20));
    await log(104, a.id, 'floor', uid(30));
    await log(105, a.id, 'room', uid(40));
    await log(106, a.id, 'bed', uid(50));
    await log(107, a.id, 'meter_group', uid(60));
    await log(108, a.id, 'room', uid(98));                 // a deleted room: cannot be resolved
    await log(109, a.id, 'bed', uid(97));                  // a deleted bed
    await log(110, a.id, 'user', uid(1), 'auth.login_otp'); // auth: no property
    await log(111, b.id, 'building', uid(20));             // the same entity id under ANOTHER account must not resolve

    await run('0009_activity_property.sql');
    const state = async () => {
      const [rows] = await conn.query('SELECT public_id, property_public_id FROM activity_log ORDER BY public_id');
      const [[col]] = await conn.query("SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'activity_log' AND column_name = 'property_public_id'");
      const [[idx]] = await conn.query("SELECT COUNT(DISTINCT index_name) AS c FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'activity_log' AND index_name = 'idx_activity_account_property'");
      return { rows, col: Number(col.c), idx: Number(idx.c) };
    };
    const first = await state();
    const byId = Object.fromEntries(first.rows.map((r) => [r.public_id, r.property_public_id]));
    for (const n of [100, 101, 103, 104, 105, 106, 107]) assert.equal(byId[uid(n)], uid(10), `row ${n}`);
    assert.equal(byId[uid(102)], uid(99), 'a deleted property keeps its own id');
    for (const n of [108, 109, 110, 111]) assert.equal(byId[uid(n)], null, `row ${n} stays empty`);
    assert.deepEqual([first.col, first.idx], [1, 1]);

    // new rows written by the app after the migration must not be touched by a re-run
    await log(112, a.id, 'room', uid(40));
    await run('0009_activity_property.sql');
    await run('0009_activity_property.sql');
    const second = await state();
    assert.equal(second.rows.find((r) => r.public_id === uid(112)).property_public_id, uid(10), 'the re-run only fills rows that are still NULL');
    assert.deepEqual(second.rows.filter((r) => r.public_id !== uid(112)), first.rows, 'nothing else changed');
    assert.deepEqual([second.col, second.idx], [1, 1], 'no duplicate column or index');
  });
});
