'use strict';

// The words for the units of a property, by property type. One rule everywhere (screens, onboarding form, WhatsApp text):
//   apartment / flat building, independent house   Flat, Flats     (never Bed)
//   PG, hostel                                      Room, Rooms and Bed, Beds
//   commercial, mixed use, coworking                Unit, Units
// A property's own unit_label / unit_label_plural (set by the owner) win over these defaults.

const FLAT = Object.freeze({ unit: 'Flat', units: 'Flats', bed: null, beds: null, hasBeds: false, field: 'Flat', pick: 'Choose a flat' });
const ROOM = Object.freeze({ unit: 'Room', units: 'Rooms', bed: 'Bed', beds: 'Beds', hasBeds: true, field: 'Room / bed', pick: 'Choose room and bed' });
const UNIT = Object.freeze({ unit: 'Unit', units: 'Units', bed: null, beds: null, hasBeds: false, field: 'Unit', pick: 'Choose a unit' });

const BY_TYPE = Object.freeze({
  residential: FLAT, independent_house: FLAT,
  pg: ROOM, hostel: ROOM,
  commercial: UNIT, mixed_use: UNIT, coworking: UNIT,
});

function termsForType(propertyType, labels = {}) {
  const base = BY_TYPE[propertyType] || ROOM;
  const unit = labels.unit_label ? String(labels.unit_label).trim() : base.unit;
  const units = labels.unit_label_plural ? String(labels.unit_label_plural).trim() : (labels.unit_label ? `${unit}s` : base.units);
  return { ...base, unit, units, ...(labels.unit_label && !base.hasBeds ? { field: unit, pick: `Choose ${/^[aeiou]/i.test(unit) ? 'an' : 'a'} ${unit.toLowerCase()}` } : {}) };
}

module.exports = { termsForType, FLAT, ROOM, UNIT };
