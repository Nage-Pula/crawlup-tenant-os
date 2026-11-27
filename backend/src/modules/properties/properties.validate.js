'use strict';

const { propError } = require('./errors');
const { UUID_PATTERN } = require('../../utils/ids');
const { PROPERTY_TYPES, UNIT_CATEGORIES } = require('./unitRules');
const { RENT_BASES } = require('../../utils/rentBasis');
const { parseUpiVpa } = require('../../utils/upiVpa');

const GST_MAX_BPS       = 2800;
const ESCALATION_MAX_BPS = 5000;
const GENDER_POLICIES   = ['male', 'female', 'coliving', 'family', 'any'];
const SHARING_TYPES     = ['single', 'double', 'triple', 'four', 'custom'];
const SPLIT_METHODS     = ['equal', 'occupancy_weighted', 'sub_meter'];
const BED_STATUSES      = ['vacant', 'occupied', 'reserved'];
const ENTITY_STATUSES   = ['active', 'inactive'];
const BED_LABEL_STYLES  = ['alpha', 'numeric'];

const FURNISHINGS       = ['unfurnished', 'semi_furnished', 'fully_furnished', 'bare_shell', 'warm_shell'];
// Details of a whole unit. Refused on bed based units (per_bed, per_desk), allowed on every whole unit basis.
const WHOLE_UNIT_DETAIL_FIELDS = ['bhk', 'area_sqft', 'furnishing'];

const MAX_CAPACITY      = 100;
const FLAT_MAX_OCCUPANTS = 20;
const MAX_AMENITIES     = 50;

// Rules take (value, fieldName) and return the cleaned value or throw a 400.

function reqString(max) {
  return (val, name) => {
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw propError(400, `${name} is required and must be a non-empty string`);
    }
    const out = val.trim();
    if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
    return out;
  };
}

function optString(max) {
  return (val, name) => {
    if (val === null) return null;
    if (typeof val !== 'string') throw propError(400, `${name} must be a string`);
    const out = val.trim();
    if (out.length === 0) return null;
    if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
    return out;
  };
}

function enumOf(allowed) {
  return (val, name) => {
    if (!allowed.includes(val)) throw propError(400, `${name} must be one of: ${allowed.join(', ')}`);
    return val;
  };
}

function intRange(min, max) {
  return (val, name) => {
    if (!Number.isInteger(val) || val < min || val > max) {
      throw propError(400, max === Number.MAX_SAFE_INTEGER
        ? `${name} must be an integer >= ${min}`
        : `${name} must be an integer between ${min} and ${max}`);
    }
    return val;
  };
}

function paise(val, name) {
  if (!Number.isInteger(val) || val < 0) {
    throw propError(400, `${name} must be a non-negative integer (paise)`);
  }
  return val;
}

function numberRange(min, max) {
  return (val, name) => {
    if (val === null) return null;
    const n = typeof val === 'string' && val.trim() !== '' ? Number(val) : val;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
      throw propError(400, `${name} must be a number between ${min} and ${max}`);
    }
    return n;
  };
}

function pincode(val) {
  if (val === null) return null;
  if ((typeof val !== 'string' && typeof val !== 'number') || !/^\d{6}$/.test(String(val))) {
    throw propError(400, 'pincode must be exactly 6 digits');
  }
  return String(val);
}

function amenities(val) {
  if (val === null) return null;
  if (!Array.isArray(val) || val.length > MAX_AMENITIES || val.some((a) => typeof a !== 'string' || a.length > 100)) {
    throw propError(400, 'amenities must be an array of strings');
  }
  return val;
}

function nullablePaise(val, name) {
  if (val === null) return null;
  return paise(val, name);
}

function nullablePositivePaise(val, name) {
  if (val === null) return null;
  if (!Number.isInteger(val) || val < 1) throw propError(400, `${name} must be a whole number of paise above 0`);
  return val;
}

function nullableEnum(allowed) {
  const check = enumOf(allowed);
  return (val, name) => (val === null ? null : check(val, name));
}

function nullableInt(min, max) {
  const check = intRange(min, max);
  return (val, name) => (val === null ? null : check(val, name));
}

// BHK is stored upper case: 1RK, 2BHK, 3 BHK. Letters, digits, spaces, dot and plus only.
function bhk(val, name) {
  if (val === null) return null;
  if (typeof val !== 'string') throw propError(400, `${name} must be 1 to 20 characters: letters, digits, spaces, dot or plus`);
  const out = val.trim();
  if (out.length < 1 || out.length > 20 || !/^[A-Za-z0-9 .+]+$/.test(out)) {
    throw propError(400, `${name} must be 1 to 20 characters: letters, digits, spaces, dot or plus`);
  }
  return out.toUpperCase();
}

function boolean(val, name) {
  if (typeof val !== 'boolean') throw propError(400, `${name} must be true or false`);
  return val;
}

function nullableBoolean(val, name) {
  if (val === null) return null;
  return boolean(val, name);
}

// A display label: trimmed, 1 to max characters, no angle brackets. An empty string or null clears it.
function label(max) {
  return (val, name) => {
    if (val === null) return null;
    if (typeof val !== 'string') throw propError(400, `${name} must be a string`);
    const out = val.trim();
    if (out.length === 0) return null;
    if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
    if (/[<>]/.test(out)) throw propError(400, `${name} must not contain angle brackets`);
    return out;
  };
}

const upiVpa = (val, name) => parseUpiVpa(val, name, (message) => propError(400, message));

function publicIdOrNull(val, name) {
  if (val === null) return null;
  if (!UUID_PATTERN.test(String(val))) throw propError(400, `${name} is invalid`);
  return val.toLowerCase();
}

// Per property settings. Cross field rules (a switched on GST or escalation needs a rate above 0) live in checkConfig.
const configRules = {
  unit_label:              label(30),
  unit_label_plural:       label(40),
  upi_vpa:                 upiVpa,
  upi_payee_name:          optString(100),
  gst_enabled:             boolean,
  gst_rate_bps:            intRange(0, GST_MAX_BPS),
  escalation_enabled:      boolean,
  escalation_pct_bps:      intRange(0, ESCALATION_MAX_BPS),
  escalation_cycle_months: intRange(1, 60),
  proration_enabled:       boolean,
  // Rate card (Brick D1). Nothing here has a value until the owner sets it. null clears a value.
  deposit_mode:            nullableEnum(['months', 'fixed']),
  deposit_months:          nullableInt(1, 24),
  deposit_fixed_paise:     nullablePositivePaise,
  due_day_default:         nullableInt(1, 28),
  late_fee_enabled:        boolean,
  late_fee_paise_per_day:  paise,
  late_fee_grace_days:     intRange(0, 30),
};

// The same rules the table CHECK constraints enforce, so a bad combination is a clear 400 and never a database error.
function checkConfig(c) {
  if (c.gst_enabled && !(c.gst_rate_bps > 0)) throw propError(400, 'gst_rate_bps must be above 0 when gst_enabled is true');
  if (c.escalation_enabled && !(c.escalation_pct_bps > 0)) throw propError(400, 'escalation_pct_bps must be above 0 when escalation_enabled is true');
  if (c.deposit_mode === 'months' && !(c.deposit_months > 0)) throw propError(400, 'deposit_months is required when deposit_mode is months');
  if (c.deposit_mode === 'fixed' && !(c.deposit_fixed_paise > 0)) throw propError(400, 'deposit_fixed_paise is required when deposit_mode is fixed');
  if (c.late_fee_enabled && !(c.late_fee_paise_per_day > 0)) throw propError(400, 'late_fee_paise_per_day must be above 0 when late_fee_enabled is true');
}

function configObject(val, name) {
  if (val === null || typeof val !== 'object' || Array.isArray(val)) throw propError(400, `${name} must be an object`);
  return parseBody('config', 'update', val);
}

const propertyRules = {
  name:          reqString(191),
  type:          enumOf(PROPERTY_TYPES),
  gender_policy: enumOf(GENDER_POLICIES),
  address_line:  optString(255),
  area:          optString(191),
  city:          optString(191),
  state:         optString(191),
  pincode,
  latitude:      numberRange(-90, 90),
  longitude:     numberRange(-180, 180),
  description:   optString(10000),
  amenities,
  status:        enumOf(ENTITY_STATUSES),
};

// One map per entity, shared by create and update. Anything not listed is rejected with 400,
// including id, public_id, owner_account_id, property_id, building_id, floor_id, room_id,
// is_default, created_at and updated_at.
const FIELD_MAPS = {
  property: {
    create: { rules: { ...propertyRules, config: configObject }, required: ['name', 'type'] },
    update: { rules: propertyRules, required: [] },
  },
  building: {
    create: { rules: { name: reqString(191) }, required: ['name'] },
    update: { rules: { name: reqString(191) }, required: [] },
  },
  floor: {
    create: { rules: { label: reqString(191), sort_order: intRange(0, 10000) }, required: ['label'] },
    update: { rules: { label: reqString(191), sort_order: intRange(0, 10000) }, required: [] },
  },
  meterGroup: {
    create: {
      rules: { name: reqString(191), meter_number: optString(100), split_method: enumOf(SPLIT_METHODS) },
      required: ['name'],
    },
    update: {
      rules: { name: reqString(191), meter_number: optString(100), split_method: enumOf(SPLIT_METHODS) },
      required: [],
    },
  },
  config: {
    update: { rules: configRules, required: [] },
  },
  room: {
    create: {
      rules: {
        name:            reqString(191),
        sharing_type:    enumOf(SHARING_TYPES),
        capacity:        intRange(1, MAX_CAPACITY),
        base_rent_paise: paise,
        status:          enumOf(ENTITY_STATUSES),
        meter_group_id:  publicIdOrNull,
        autoCreateBeds:  boolean,
        bedLabelStyle:   enumOf(BED_LABEL_STYLES),
        unit_category:   enumOf(UNIT_CATEGORIES),
        rent_basis:      enumOf(RENT_BASES),
        bhk,
        area_sqft:       nullableInt(1, 100000),
        furnishing:      nullableEnum(FURNISHINGS),
        gst_override:    nullableBoolean,
        gst_rate_bps_override: nullableInt(1, GST_MAX_BPS),
      },
      // sharing_type and capacity are required for beds in a room only. The service checks them once the rent basis is known,
      // with the same rule functions, so the error messages stay the same.
      // base_rent_paise is checked by the service: for a PG or hostel room it may come from the rate card, for every other unit it is required.
      required: ['name'],
    },
    update: {
      rules: {
        name:            reqString(191),
        sharing_type:    enumOf(SHARING_TYPES),
        capacity:        intRange(1, MAX_CAPACITY),
        base_rent_paise: paise,
        status:          enumOf(ENTITY_STATUSES),
        meter_group_id:  publicIdOrNull,
        unit_category:   enumOf(UNIT_CATEGORIES),
        rent_basis:      enumOf(RENT_BASES),
        bhk,
        area_sqft:       nullableInt(1, 100000),
        furnishing:      nullableEnum(FURNISHINGS),
        gst_override:    nullableBoolean,
        gst_rate_bps_override: nullableInt(1, GST_MAX_BPS),
      },
      required: [],
    },
  },
  bed: {
    create: { rules: { label: reqString(50), status: enumOf(BED_STATUSES), rent_paise: nullablePaise }, required: ['label'] },
    update: { rules: { label: reqString(50), status: enumOf(BED_STATUSES), rent_paise: nullablePaise }, required: [] },
  },
};

// Returns a new object holding only validated, cleaned fields. Throws a 400 for anything else.
function parseBody(entity, mode, body) {
  const map = FIELD_MAPS[entity] && FIELD_MAPS[entity][mode];
  if (!map) throw new Error(`No field map for ${entity} ${mode}`);

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw propError(400, 'request body must be a JSON object');
  }

  const keys = Object.keys(body);
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(map.rules, key)) {
      throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
    }
  }

  for (const name of map.required) {
    if (body[name] === undefined) map.rules[name](undefined, name);
  }

  const out = {};
  for (const key of keys) {
    if (body[key] === undefined) continue;
    out[key] = map.rules[key](body[key], key);
  }
  return out;
}

module.exports = {
  parseBody, checkConfig,
  FIELD_MAPS, configRules,
  PROPERTY_TYPES, UNIT_CATEGORIES, GENDER_POLICIES, SHARING_TYPES,
  SPLIT_METHODS, BED_STATUSES, ENTITY_STATUSES, BED_LABEL_STYLES,
  RENT_BASES, FURNISHINGS, WHOLE_UNIT_DETAIL_FIELDS, FLAT_MAX_OCCUPANTS, GST_MAX_BPS,
};
