'use strict';

const { isBedBasis } = require('./rentBasis');

// Whole percent of occupied out of total, rounded half up with integer maths only. 0 when there is nothing to count.
function percentOf(occupied, total) {
  if (!Number.isInteger(occupied) || !Number.isInteger(total) || occupied < 0 || total < 0) {
    throw new RangeError('counts must be non negative integers');
  }
  if (total === 0) return 0;
  return Math.floor((200 * occupied + total) / (2 * total));
}

// Beds are counted only for bed based units (per_bed, per_desk) and units only for whole units. The two are never added together.
// rooms: [{id, rent_basis, occupancy_status?}]   beds: [{room_id, status}]
function buildOccupancy(rooms, beds) {
  const bedRoomIds = new Set(rooms.filter((r) => isBedBasis(r.rent_basis)).map((r) => r.id));
  const b = { total: 0, occupied: 0, vacant: 0, reserved: 0 };
  for (const bed of beds) {
    if (!bedRoomIds.has(bed.room_id)) continue;
    b.total += 1;
    if (bed.status === 'occupied') b.occupied += 1;
    else if (bed.status === 'reserved') b.reserved += 1;
    else b.vacant += 1;
  }

  const flats = rooms.filter((r) => !isBedBasis(r.rent_basis));
  const unitsOccupied = flats.filter((r) => r.occupancy_status === 'occupied' || r.occupancy_status === 'notice').length;
  const u = { total: flats.length, occupied: unitsOccupied, vacant: flats.length - unitsOccupied };

  return {
    beds: { ...b, percent: percentOf(b.occupied, b.total) },
    units: { ...u, percent: percentOf(u.occupied, u.total) },
  };
}

// Dashboard groups, kept apart and never added together. A group with nothing in it is left out.
//   beds           beds of per_bed units          desks          beds (desks) of per_desk units
//   flats          whole flats and houses         shops_offices  shops, offices and cabins
// units: [{id, unit_category, rent_basis, occupancy_status?}]   beds: [{room_id, status}]
function buildDashboardOccupancy(units, beds) {
  const kindOfBedUnit = new Map();
  const wholeUnits = { flats: [], shops_offices: [] };
  for (const u of units) {
    if (isBedBasis(u.rent_basis)) kindOfBedUnit.set(u.id, u.rent_basis === 'per_desk' ? 'desks' : 'beds');
    else if (['shop', 'office', 'cabin'].includes(u.unit_category)) wholeUnits.shops_offices.push(u);
    else wholeUnits.flats.push(u);
  }

  const bedGroups = { beds: { total: 0, occupied: 0, vacant: 0, reserved: 0 }, desks: { total: 0, occupied: 0, vacant: 0, reserved: 0 } };
  for (const bed of beds) {
    const kind = kindOfBedUnit.get(bed.room_id);
    if (!kind) continue;
    const g = bedGroups[kind];
    g.total += 1;
    if (bed.status === 'occupied') g.occupied += 1;
    else if (bed.status === 'reserved') g.reserved += 1;
    else g.vacant += 1;
  }

  const out = {};
  const withPercent = (g) => ({ ...g, percent: percentOf(g.occupied, g.total) });
  if (bedGroups.beds.total > 0) out.beds = withPercent(bedGroups.beds);
  const whole = (list) => {
    const occupied = list.filter((u) => u.occupancy_status === 'occupied' || u.occupancy_status === 'notice').length;
    return withPercent({ total: list.length, occupied, vacant: list.length - occupied });
  };
  if (wholeUnits.flats.length > 0) out.flats = whole(wholeUnits.flats);
  if (wholeUnits.shops_offices.length > 0) out.shops_offices = whole(wholeUnits.shops_offices);
  if (bedGroups.desks.total > 0) out.desks = withPercent(bedGroups.desks);
  return out;
}

module.exports = { percentOf, buildOccupancy, buildDashboardOccupancy };
