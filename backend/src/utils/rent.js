'use strict';

// Rent of one bed for a month, in integer paise. Resolution order used by tenancies:
//   1. an explicit rent agreed on the tenancy (applied by the caller, not here)
//   2. the bed's own rent_paise override
//   3. the room's base_rent_paise (the rent per bed for a per_bed room)
function effectiveBedRentPaise(bed, room) {
  const own = bed ? bed.rent_paise : null;
  const value = own !== null && own !== undefined ? Number(own) : Number(room && room.base_rent_paise);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('rent must be a non negative integer number of paise');
  }
  return value;
}

module.exports = { effectiveBedRentPaise };
