'use strict';

// What a column of a properties file or a rooms file can set (Part 3). Rooms columns are the unit columns of the tenant import (fieldMap.js),
// so the same header names, the same number, sharing and yes/no readers apply. Property columns are defined here.
// Every coercer returns { value } or { error }; a blank cell is { value: undefined }.

const { FIELDS, coerce, headerKey, isBlank } = require('./fieldMap');
const { PROPERTY_TYPES, GENDER_POLICIES } = require('../properties/properties.validate');

const BLANK = { value: undefined };

const ROOM_FIELD_NAMES = ['floor_name', 'floor_number', 'unit_name', 'unit_category', 'rent_basis', 'sharing', 'capacity', 'bhk', 'area_sqft', 'furnishing', 'gst', 'rent'];
const ROOM_REQUIRED = ['unit_name'];

const PROPERTY_FIELDS = {
  name:          { max: 191, required: true, aliases: ['name', 'propertyname', 'property', 'title', 'buildingname'] },
  type:          { required: true, aliases: ['type', 'propertytype', 'category', 'kind'] },
  gender_policy: { aliases: ['gender', 'genderpolicy', 'genderfor', 'suitablefor'] },
  address_line:  { max: 255, aliases: ['address', 'addressline', 'street', 'addressline1'] },
  area:          { max: 191, aliases: ['area', 'locality', 'neighbourhood', 'neighborhood'] },
  city:          { max: 191, aliases: ['city', 'town'] },
  state:         { max: 191, aliases: ['state'] },
  pincode:       { aliases: ['pincode', 'pin', 'zip', 'zipcode', 'postalcode', 'postcode'] },
  unit_label:    { max: 30, aliases: ['unitlabel', 'unitlabelsingular'] },
  unit_label_plural: { max: 40, aliases: ['unitlabelplural', 'unitslabel'] },
  gst_rate:      { pct: true, aliases: ['gst', 'gstrate', 'gstpercent', 'gstpct', 'gstonrent'] },
  escalation_pct: { pct: true, aliases: ['escalation', 'escalationpct', 'escalationpercent', 'rentincrease', 'annualincrease', 'yearlyincrease'] },
  escalation_cycle_months: { int: [1, 60], aliases: ['escalationcycle', 'escalationcyclemonths', 'cyclemonths', 'increaseeverymonths'] },
  due_day_default: { int: [1, 28], aliases: ['dueday', 'rentdueday', 'defaultdueday', 'duedaydefault'] },
};
const PROPERTY_FIELD_NAMES = Object.keys(PROPERTY_FIELDS);
const PROPERTY_REQUIRED = PROPERTY_FIELD_NAMES.filter((f) => PROPERTY_FIELDS[f].required);

const KINDS = ['properties', 'rooms'];
const fieldNames = (kind) => (kind === 'properties' ? PROPERTY_FIELD_NAMES : ROOM_FIELD_NAMES);
const requiredOf = (kind) => (kind === 'properties' ? PROPERTY_REQUIRED : ROOM_REQUIRED);

const PROPERTY_ALIAS = new Map();
for (const f of PROPERTY_FIELD_NAMES) {
  PROPERTY_ALIAS.set(headerKey(f), f);
  for (const a of PROPERTY_FIELDS[f].aliases) if (!PROPERTY_ALIAS.has(a)) PROPERTY_ALIAS.set(a, f);
}

function fieldForHeader(header, kind) {
  if (kind === 'properties') return PROPERTY_ALIAS.get(headerKey(header)) || null;
  const f = require('./fieldMap').fieldForHeader(header, 'full');
  return f && ROOM_FIELD_NAMES.includes(f) ? f : null;
}

const TYPE_WORDS = {
  pg: 'pg', payingguest: 'pg', paying_guest: 'pg', hostel: 'hostel', residential: 'residential', apartment: 'residential', apartments: 'residential',
  flat: 'residential', flats: 'residential', independent_house: 'independent_house', house: 'independent_house', independenthouse: 'independent_house',
  commercial: 'commercial', shop: 'commercial', office: 'commercial', mixed_use: 'mixed_use', mixeduse: 'mixed_use', mixed: 'mixed_use',
  coworking: 'coworking', co_working: 'coworking', 'co-working': 'coworking',
};

function coerceType(text) {
  const key = String(text).trim().toLowerCase().replace(/[\s-]+/g, '_');
  const v = TYPE_WORDS[key] || TYPE_WORDS[key.replace(/_/g, '')] || (PROPERTY_TYPES.includes(key) ? key : null);
  return v ? { value: v } : { error: `type must be one of: ${PROPERTY_TYPES.join(', ')}` };
}

function coercePercent(text, name) {
  const s = String(text).trim().replace(/%/g, '').trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return { error: `${name} must be a percentage like 18 or 2.5` };
  return { value: Math.round(Number(s) * 100) };
}

function coerceProperty(field, text) {
  const def = PROPERTY_FIELDS[field];
  if (isBlank(text)) return BLANK;
  const s = String(text).trim().replace(/\s+/g, ' ');
  if (field === 'type') return coerceType(s);
  if (field === 'gender_policy') {
    const v = s.toLowerCase().replace(/[\s_-]+/g, '');
    const hit = GENDER_POLICIES.find((g) => g === v) || ({ boys: 'male', men: 'male', gents: 'male', girls: 'female', women: 'female', ladies: 'female', unisex: 'any', both: 'any' })[v];
    return hit ? { value: hit } : { error: `gender_policy must be one of: ${GENDER_POLICIES.join(', ')}` };
  }
  if (field === 'pincode') return /^\d{6}$/.test(s) ? { value: s } : { error: 'pincode must be 6 digits' };
  if (def.pct) return coercePercent(s, field);
  if (def.int) {
    if (!/^\d{1,3}$/.test(s.replace(/\.0+$/, ''))) return { error: `${field} must be a whole number` };
    const v = Number(s.replace(/\.0+$/, ''));
    return v < def.int[0] || v > def.int[1] ? { error: `${field} must be between ${def.int[0]} and ${def.int[1]}` } : { value: v };
  }
  if (s.length > (def.max || 191)) return { error: `${field} must be at most ${def.max || 191} characters` };
  return { value: s };
}

function coerceCell(kind, field, text) {
  return kind === 'properties' ? coerceProperty(field, text) : coerce(field, text);
}

const HELP = {
  properties: {
    name: 'Property name. Required. A property with the same name that already exists is left as it is.',
    type: 'pg, hostel, residential (apartments), independent_house, commercial, mixed_use or coworking. Required.',
    gender_policy: 'male, female, coliving, family or any. Blank means any.',
    address_line: 'Street address. Optional.', area: 'Locality. Optional.', city: 'Optional.', state: 'Optional.', pincode: '6 digits. Optional.',
    unit_label: 'What you call one unit, for example Room or Flat. Optional.', unit_label_plural: 'Plural of the above. Optional.',
    gst_rate: 'GST on rent in percent, for example 18. A rate switches GST on for the property. Blank leaves it off.',
    escalation_pct: 'Yearly rent increase in percent, for example 5. A rate switches the increase on. Blank leaves it off.',
    escalation_cycle_months: 'Months between increases, 1 to 60. Blank means 12.',
    due_day_default: 'Suggested rent due day, 1 to 28. Optional.',
  },
  rooms: {
    floor_name: 'Floor name. Blank means Ground. A floor that does not exist yet is created.',
    floor_number: 'Alternative to floor_name: 0 is Ground, 1 is Floor 1.',
    unit_name: 'Room, flat, shop or office name. Required. A unit with the same floor and name is left as it is.',
    unit_category: 'room, flat, shop, office, house or cabin, only where the property allows more than one kind.',
    rent_basis: 'Optional. Leave blank to use the default for the unit kind.',
    sharing: 'single, double, triple or four (or 1 to 4). Needed for a bed based room: it decides how many beds are created.',
    capacity: 'Number of desks for a desk hall, or people for a flat.',
    bhk: 'For a flat or house, for example 2BHK.', area_sqft: 'For a flat, shop or office. Needed when rent is per sq ft.',
    furnishing: 'furnished, semi_furnished or unfurnished. Optional.', gst: 'yes or no, commercial properties only.',
    rent: 'Monthly rent in rupees. For a sharing room it is the rent of one bed, and a blank uses the rate card.',
  },
};

function templateColumns(kind, propertyType) {
  if (kind === 'properties') return PROPERTY_FIELD_NAMES.slice();
  const unitRules = require('../properties/unitRules');
  const kinds = Object.keys(unitRules.UNIT_RULES[propertyType] || {});
  const cols = ['floor_name', 'unit_name'];
  if (kinds.length > 1) cols.push('unit_category');
  if (['pg', 'hostel', 'mixed_use'].includes(propertyType)) cols.push('sharing');
  if (propertyType === 'coworking') cols.push('capacity');
  if (propertyType !== 'pg' && propertyType !== 'hostel') cols.push('bhk', 'area_sqft');
  cols.push('rent');
  return cols;
}

function helpRows(kind, propertyType) {
  const rows = [['Column', 'What to put']];
  for (const c of templateColumns(kind, propertyType)) rows.push([c, HELP[kind][c] || '']);
  rows.push([], ['Nothing is saved until you press Import. Importing the same file again adds nothing new. At most 2000 rows.']);
  return rows;
}

module.exports = {
  KINDS, PROPERTY_FIELDS, PROPERTY_FIELD_NAMES, ROOM_FIELD_NAMES, fieldNames, requiredOf, fieldForHeader, coerceCell, templateColumns, helpRows, FIELDS,
};
