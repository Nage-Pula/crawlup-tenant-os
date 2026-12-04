'use strict';

// Strict request validation for the tenant, tenancy and payment routes. Same contract as the property module:
// an unknown field is a 400 "field not allowed: x", every value is checked and cleaned, nothing else reaches the service.

const { propError } = require('../properties/errors');
const { normalizePhone } = require('../../utils/phone');
const { normalizeGstin, isValidGstin } = require('../../utils/gstin');
const { isValidDate } = require('../../utils/ist');
const { UUID } = require('../../middleware/requestId');

const ID_PROOF_TYPES = ['aadhaar', 'pan', 'passport', 'driving_licence', 'voter_id', 'other'];
const PAYMENT_METHODS = ['upi', 'cash', 'bank', 'other'];
const PAYMENT_INPUT_KINDS = ['rent', 'deposit'];
const GST_MAX_BPS = 2800;
const ESCALATION_MAX_BPS = 5000;
const MAX_PAISE = Number.MAX_SAFE_INTEGER;
const EMAIL = /^[^\s@]{1,100}@[^\s@]{1,80}\.[^\s@]{2,20}$/;
const REFERENCE = /^[A-Za-z0-9 ._/#:-]{1,40}$/;

function reqString(max) {
  return (val, name) => {
    if (typeof val !== 'string' || val.trim().length === 0) throw propError(400, `${name} is required and must be a non-empty string`);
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
    if (!Number.isInteger(val) || val < min || val > max) throw propError(400, `${name} must be an integer between ${min} and ${max}`);
    return val;
  };
}

// Whole paise. Zero allowed or not, never negative, never a fraction, never a string.
function paise({ min }) {
  return (val, name) => {
    if (!Number.isSafeInteger(val) || val < min || val > MAX_PAISE) {
      throw propError(400, `${name} must be an integer number of paise${min > 0 ? ' above 0' : ', 0 or more'}`);
    }
    return val;
  };
}

function bool(val, name) {
  if (typeof val !== 'boolean') throw propError(400, `${name} must be true or false`);
  return val;
}

function date(val, name) {
  if (typeof val !== 'string' || !isValidDate(val)) throw propError(400, `${name} must be a calendar date like 2026-04-01`);
  return val;
}

function nullableDate(val, name) {
  return val === null ? null : date(val, name);
}

function publicId(val, name) {
  if (typeof val !== 'string' || !UUID.test(val)) throw propError(400, `${name} is invalid`);
  return val.toLowerCase();
}

function phone(val, name) {
  const out = typeof val === 'string' ? normalizePhone(val) : null;
  if (!out) throw propError(400, `${name} must be a valid Indian mobile number`);
  return out;
}

function optPhone(val, name) {
  return val === null ? null : phone(val, name);
}

function email(val, name) {
  if (val === null) return null;
  if (typeof val !== 'string') throw propError(400, `${name} must be a string`);
  const out = val.trim().toLowerCase();
  if (out.length === 0) return null;
  if (out.length > 190 || !EMAIL.test(out)) throw propError(400, `${name} must be a valid email address`);
  return out;
}

function last4(val, name) {
  if (val === null) return null;
  if (typeof val !== 'string' || !/^[A-Za-z0-9]{4}$/.test(val.trim())) throw propError(400, `${name} must be exactly 4 letters or digits (never the full ID number)`);
  return val.trim().toUpperCase();
}

function gstin(val, name) {
  if (val === null) return null;
  if (typeof val !== 'string') throw propError(400, `${name} must be a string`);
  if (val.trim() === '') return null;
  if (!isValidGstin(val)) throw propError(400, `${name} is not a valid GSTIN`);
  return normalizeGstin(val);
}

function nullableEnum(allowed) {
  const check = enumOf(allowed);
  return (val, name) => (val === null ? null : check(val, name));
}

function reference(val, name) {
  if (val === null) return null;
  if (typeof val !== 'string') throw propError(400, `${name} must be a string`);
  const out = val.trim();
  if (out.length === 0) return null;
  if (!REFERENCE.test(out)) throw propError(400, `${name} must be 1 to 40 letters, digits, spaces or . _ / # : -`);
  return out;
}

// A nested object with its own strict field list.
function objectWith(map, { required = [] } = {}) {
  return (val, name) => {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) throw propError(400, `${name} must be an object`);
    return parse(map, required, val, name);
  };
}

function arrayOf(item, max) {
  return (val, name) => {
    if (!Array.isArray(val)) throw propError(400, `${name} must be a list`);
    if (val.length > max) throw propError(400, `${name} can hold at most ${max} items`);
    return val.map((v, i) => item(v, `${name}[${i}]`));
  };
}

function parse(rules, required, body, label) {
  const keys = Object.keys(body);
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(rules, key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
  }
  for (const name of required) {
    if (body[name] === undefined) rules[name](undefined, label ? `${label}.${name}` : name);
  }
  const out = {};
  for (const key of keys) {
    if (body[key] === undefined) continue;
    out[key] = rules[key](body[key], label ? `${label}.${key}` : key);
  }
  return out;
}

const EXTRA_CREATE = {
  name:         reqString(80),
  amount_paise: paise({ min: 1 }),
  prorate:      bool,
  start_date:   date,
  end_date:     nullableDate,
};

const TENANT_RULES = {
  name:          reqString(120),
  phone,
  email,
  id_proof_type: nullableEnum(ID_PROOF_TYPES),
  id_last4:      last4,
  business_name: optString(150),
  gstin,
  notes:         optString(500),
  external_ref:  optString(80),
  // Sprint 3: what the onboarding form collects. The host can edit all of it; the tenant app shows it.
  gender:                 nullableEnum(['male', 'female', 'other']),
  date_of_birth:          nullableDate,
  emergency_contact_name: optString(120),
  emergency_contact_phone: optPhone,
  occupation:             optString(120),
  company_or_college:     optString(150),
  work_shift:             nullableEnum(['day', 'night', 'flexible']),
  vehicle_number:         optString(20),
  home_address:           optString(300),
  // Primary Contact (POC) and the state of the ID proof. A person with no stay (a parent, a guardian) can be the POC too.
  is_primary_contact:     bool,
  id_proof_status:        enumOf(['pending', 'uploaded', 'verified']),
};

const FIELD_MAPS = {
  tenant: {
    create: { rules: TENANT_RULES, required: ['name', 'phone'] },
    update: { rules: TENANT_RULES, required: [] },
  },
  tenancy: {
    create: {
      rules: {
        tenant_id:               publicId,
        room_id:                 publicId,
        bed_id:                  publicId,
        start_date:              date,
        rent_paise:              paise({ min: 1 }),
        due_day:                 intRange(1, 28),
        deposit_expected_paise:  paise({ min: 0 }),
        opening_deposit_paise:   paise({ min: 0 }),
        opening_due_paise:       paise({ min: 0 }),
        proration_enabled:       bool,
        gst_enabled:             bool,
        gst_rate_bps:            intRange(1, GST_MAX_BPS),
        escalation_enabled:      bool,
        escalation_pct_bps:      intRange(1, ESCALATION_MAX_BPS),
        escalation_cycle_months: intRange(1, 60),
        notes:                   optString(500),
        extras:                  arrayOf(objectWith(EXTRA_CREATE, { required: ['name', 'amount_paise'] }), 10),
      },
      required: ['tenant_id', 'start_date'],
    },
    // Money terms are never patched: a rent change goes through rent-change, the deposit and snapshots are fixed at creation.
    update: { rules: { due_day: intRange(1, 28), notes: optString(500) }, required: [] },
  },
  rentChange: {
    create: { rules: { new_rent_paise: paise({ min: 1 }), effective_from: date }, required: ['new_rent_paise', 'effective_from'] },
  },
  end: {
    create: {
      rules: {
        end_date:              date,
        preview:               bool,
        end_reason:            optString(255),
        credit_refund_paise:   paise({ min: 0 }),
        deposit_refund_paise:  paise({ min: 0 }),
        deposit_deductions:    arrayOf(objectWith({ reason: reqString(120), amount_paise: paise({ min: 1 }) }, { required: ['reason', 'amount_paise'] }), 20),
        refund_method:         enumOf(PAYMENT_METHODS),
        refund_reference:      reference,
      },
      required: ['end_date'],
    },
  },
  occupant: {
    create: { rules: { name: reqString(120), relation: optString(40), id_last4: last4, phone: optPhone }, required: ['name'] },
  },
  extra: {
    create: { rules: EXTRA_CREATE, required: ['name', 'amount_paise'] },
    update: {
      rules: { name: reqString(80), amount_paise: paise({ min: 1 }), prorate: bool, end_date: nullableDate },
      required: [],
    },
  },
  payment: {
    create: {
      rules: {
        kind:          enumOf(PAYMENT_INPUT_KINDS),
        amount_paise:  paise({ min: 1 }),
        method:        enumOf(PAYMENT_METHODS),
        paid_on:       date,
        reference,
        note:          optString(255),
        confirm_large: bool,
      },
      required: ['kind', 'amount_paise', 'method'],
    },
  },
  reverse: {
    create: { rules: { reason: reqString(255) }, required: ['reason'] },
  },
};

// Returns a new object holding only validated, cleaned fields. Throws a 400 for anything else.
function parseBody(entity, mode, body) {
  const map = FIELD_MAPS[entity] && FIELD_MAPS[entity][mode];
  if (!map) throw new Error(`No field map for ${entity} ${mode}`);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  return parse(map.rules, map.required, body, '');
}

// Query string helpers. A value given twice (an array) or as an object is refused, never guessed.
function single(value, name) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw propError(400, `${name} must be a single value`);
  return value;
}

function queryUuid(value, name) {
  const raw = single(value, name);
  if (raw === undefined) return undefined;
  if (name === 'property_id' && raw === 'all') return undefined;
  if (!UUID.test(raw)) throw propError(400, `${name} is invalid`);
  return raw.toLowerCase();
}

function queryEnum(value, name, allowed) {
  const raw = single(value, name);
  if (raw === undefined || raw === '') return undefined;
  if (!allowed.includes(raw)) throw propError(400, `${name} must be one of: ${allowed.join(', ')}`);
  return raw;
}

function queryDate(value, name) {
  const raw = single(value, name);
  if (raw === undefined || raw === '') return undefined;
  if (!isValidDate(raw)) throw propError(400, `${name} must be a calendar date like 2026-04-01`);
  return raw;
}

function queryText(value, name, max) {
  const raw = single(value, name);
  if (raw === undefined) return undefined;
  const out = raw.trim();
  if (out.length === 0) return undefined;
  if (out.length > max) throw propError(400, `${name} must be at most ${max} characters`);
  return out;
}

// A limit above 100 is cut to 100, a limit that is not a whole number of 1 or more is a 400.
function queryLimit(value, { def = 50, max = 100 } = {}) {
  const raw = single(value, 'limit');
  if (raw === undefined || raw === '') return def;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < 1) throw propError(400, 'limit must be a whole number of 1 or more');
  return Math.min(Number(raw), max);
}

module.exports = {
  parseBody, single, queryUuid, queryEnum, queryDate, queryText, queryLimit,
  ID_PROOF_TYPES, PAYMENT_METHODS, PAYMENT_INPUT_KINDS, GST_MAX_BPS, ESCALATION_MAX_BPS,
};
