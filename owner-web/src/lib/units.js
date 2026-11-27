import { isBedBasis } from './rentBasis.js';

// How a unit is drawn follows its category and rent basis, never a guess from the name.
//   bed rooms    per_bed  : beds with their own state
//   desk halls   per_desk : desks with their own state
//   whole units  flat, house, shop, office, cabin : one rent, no sharing type, no beds
export const UNIT_WORD = { flat: 'Flat', house: 'House', shop: 'Shop', office: 'Office', cabin: 'Cabin', room: 'Room' };

export function unitWord(room) {
  if (room.rent_basis === 'per_desk') return 'Desk hall';
  return UNIT_WORD[room.unit_category] || 'Unit';
}

export function isWholeUnit(room) {
  return !isBedBasis(room.rent_basis);
}

// Occupancy groups of a list of rooms. A group never mixes kinds (beds are not added to flats).
//   beds / desks : counted by bed rows       flats : flat and house       shops : shop, office and cabin
export const GROUP_META = {
  beds: { label: 'Beds', totalLabel: 'Total beds', unit: 'bed' },
  desks: { label: 'Desks', totalLabel: 'Total desks', unit: 'desk' },
  flats: { label: 'Flats', totalLabel: 'Total flats', unit: 'flat' },
  shops_offices: { label: 'Shops and offices', totalLabel: 'Total units', unit: 'unit' },
};

export function groupOfRoom(room) {
  if (room.rent_basis === 'per_bed') return 'beds';
  if (room.rent_basis === 'per_desk') return 'desks';
  if (room.unit_category === 'shop' || room.unit_category === 'office' || room.unit_category === 'cabin') return 'shops_offices';
  return 'flats';
}

export function groupsOfRooms(rooms) {
  const groups = {};
  const ensure = (key) => {
    if (!groups[key]) groups[key] = { total: 0, occupied: 0, vacant: 0, reserved: 0 };
    return groups[key];
  };
  for (const r of rooms) {
    // A unit marked inactive is out of the counts (it is hidden from the lists a tenant is assigned from).
    if (r.status === 'inactive') continue;
    const key = groupOfRoom(r);
    if (key === 'beds' || key === 'desks') {
      for (const b of r.beds ?? []) {
        const g = ensure(key);
        g.total += 1;
        if (b.status === 'occupied') g.occupied += 1;
        else if (b.status === 'reserved') g.reserved += 1;
        else g.vacant += 1;
      }
    } else {
      const g = ensure(key);
      g.total += 1;
      if (r.occupancy_status === 'occupied' || r.occupancy_status === 'notice') g.occupied += 1;
      else g.vacant += 1;
    }
  }
  return ['beds', 'desks', 'flats', 'shops_offices'].filter((k) => groups[k]).map((k) => ({ key: k, ...GROUP_META[k], stats: groups[k] }));
}
