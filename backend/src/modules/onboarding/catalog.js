'use strict';

// The field catalog of the onboarding form builder: every tenant, tenancy and unit value a host may ask for, grouped for the builder.
// One place, used by the builder (GET /onboarding-forms/catalog), by the public form (which fields to show) and by the submit (what to accept).
//   key       the name inside the submitted answers
//   locked    always on and always required (the form is useless without it)
//   hostOnly  the host sets the value in the builder; the person sees it but cannot change it (the agreed rent)
//   target    where the value lands: a tenant column, the stay, or only the host's review copy (notes)

const { propError } = require('../properties/errors');
const { normalizePhone } = require('../../utils/phone');
const { isValidDate } = require('../../utils/ist');

const GROUPS = Object.freeze([
  { key: 'identity', label: 'Identity and contact' },
  { key: 'kyc', label: 'KYC, work and study' },
  { key: 'stay', label: 'Property and stay' },
]);

const ID_TYPES = Object.freeze([
  { value: 'aadhaar', label: 'Aadhaar' }, { value: 'pan', label: 'PAN' }, { value: 'passport', label: 'Passport' }, { value: 'driving_licence', label: 'Driving Licence' },
]);
const GENDERS = Object.freeze([{ value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }, { value: 'other', label: 'Other' }]);
const YES_NO = Object.freeze([{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]);
// A person can only say their ID is ready (uploaded) or not yet. Verified is set by the host after checking it.
const ID_STATUS = Object.freeze([{ value: 'pending', label: 'Pending, will share it' }, { value: 'uploaded', label: 'Ready, shared with the host' }]);
const SHIFTS = Object.freeze([{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }, { value: 'flexible', label: 'Flexible' }]);

const FIELDS = Object.freeze([
  { key: 'full_name', group: 'identity', label: 'Full name', type: 'text', max: 120, locked: true, target: 'tenant.name' },
  { key: 'mobile', group: 'identity', label: 'Mobile number (+91)', type: 'phone', locked: true, target: 'tenant.phone' },
  { key: 'email', group: 'identity', label: 'Email', type: 'email', max: 190, target: 'tenant.email' },
  { key: 'emergency_name', group: 'identity', label: 'Emergency contact name', type: 'text', max: 120, target: 'tenant.emergency_contact_name' },
  { key: 'emergency_phone', group: 'identity', label: 'Emergency contact phone', type: 'phone', target: 'tenant.emergency_contact_phone' },
  { key: 'gender', group: 'identity', label: 'Gender', type: 'select', options: GENDERS, target: 'tenant.gender' },
  { key: 'primary_contact', group: 'identity', label: 'Primary Contact (POC) for this stay', type: 'select', options: YES_NO, target: 'tenant.is_primary_contact' },
  { key: 'dob', group: 'identity', label: 'Date of birth', type: 'date', target: 'tenant.date_of_birth' },

  { key: 'id_proof_type', group: 'kyc', label: 'ID proof type', type: 'select', options: ID_TYPES, target: 'tenant.id_proof_type' },
  { key: 'id_number', group: 'kyc', label: 'ID number', type: 'text', max: 30, target: 'tenant.id_last4', note: 'Only the last 4 digits are kept.' },
  { key: 'id_proof_status', group: 'kyc', label: 'ID proof status', type: 'select', options: ID_STATUS, target: 'tenant.id_proof_status' },
  { key: 'occupation', group: 'kyc', label: 'Occupation', type: 'text', max: 120, target: 'tenant.occupation' },
  { key: 'company_or_college', group: 'kyc', label: 'Company or college name', type: 'text', max: 150, target: 'tenant.company_or_college' },
  { key: 'work_shift', group: 'kyc', label: 'Work shift', type: 'select', options: SHIFTS, target: 'tenant.work_shift' },
  { key: 'vehicle_number', group: 'kyc', label: 'Vehicle number', type: 'text', max: 20, target: 'tenant.vehicle_number' },
  { key: 'home_address', group: 'kyc', label: 'Permanent home address', type: 'textarea', max: 300, target: 'tenant.home_address' },

  { key: 'property', group: 'stay', label: 'Property', type: 'locked_property', locked: true, readonly: true, target: 'stay.property' },
  { key: 'unit', group: 'stay', label: 'Room / bed', type: 'unit', target: 'stay.unit' },
  { key: 'move_in_date', group: 'stay', label: 'Move-in date', type: 'date', target: 'stay.start_date' },
  { key: 'agreed_rent', group: 'stay', label: 'Agreed rent (set by you)', type: 'host_rupees', hostOnly: true, target: 'stay.rent_paise' },
  { key: 'deposit_paid', group: 'stay', label: 'Security deposit paid (Rs)', type: 'rupees', target: 'notes' },
  { key: 'deposit_utr', group: 'stay', label: 'Deposit UTR', type: 'text', max: 40, target: 'notes' },
  { key: 'notes', group: 'stay', label: 'Notes', type: 'textarea', max: 300, target: 'notes' },
]);

const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));

// The words follow the property type (utils/propertyTerms.js): Flat for apartments, Room / bed for PG and hostel, Unit for commercial.
function unitWords(propertyType) {
  const t = require('../../utils/propertyTerms').termsForType(propertyType);
  return { unit: t.field, pick: t.pick, units: t.units, has_beds: t.hasBeds, bed: t.bed || 'Bed', pickBed: t.hasBeds ? 'Choose a bed' : 'Choose a bed' };
}

function catalogFor(propertyType) {
  const w = unitWords(propertyType);
  return {
    groups: GROUPS,
    fields: FIELDS.map((f) => ({ key: f.key, group: f.group, label: f.key === 'unit' ? w.unit : f.label, type: f.type, locked: Boolean(f.locked), host_only: Boolean(f.hostOnly), note: f.note || null, options: f.options || null })),
  };
}

// What the host sent for the form's fields: [{ key, included, required, value? }]. Locked fields are forced on and required. Anything unknown is a 400.
function cleanConfig(input) {
  const rows = Array.isArray(input) ? input : [];
  if (rows.length > FIELDS.length) throw propError(400, 'too many fields');
  const seen = new Map();
  for (const r of rows) {
    if (!r || typeof r !== 'object' || typeof r.key !== 'string') throw propError(400, 'each field needs a key');
    const def = BY_KEY.get(r.key);
    if (!def) throw propError(400, `field not allowed: ${r.key.slice(0, 40)}`);
    for (const k of Object.keys(r)) if (!['key', 'included', 'required', 'value'].includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
    if (seen.has(r.key)) throw propError(400, `${r.key} is listed twice`);
    seen.set(r.key, r);
  }
  const out = [];
  for (const def of FIELDS) {
    const r = seen.get(def.key) || {};
    const included = def.locked ? true : r.included === true;
    const entry = { key: def.key, included, required: def.locked ? true : included && r.required === true };
    if (def.hostOnly) {
      // The agreed rent is a number the host decides, whole rupees, shown to the person read only.
      if (included) {
        const rupees = Number(r.value);
        if (!Number.isInteger(rupees) || rupees < 1 || rupees > 100000000) throw propError(400, 'agreed rent must be a whole number of rupees above 0');
        entry.value = rupees;
        entry.required = false;
      } else entry.value = null;
    }
    out.push(entry);
  }
  return out;
}

function defaultConfig() {
  const on = new Set(['full_name', 'mobile', 'email', 'emergency_name', 'emergency_phone', 'gender', 'id_proof_type', 'id_number', 'occupation', 'company_or_college', 'property', 'unit', 'move_in_date']);
  const req = new Set(['full_name', 'mobile', 'unit', 'move_in_date']);
  return FIELDS.filter((f) => !f.hostOnly).map((f) => ({ key: f.key, included: on.has(f.key) || Boolean(f.locked), required: req.has(f.key) || Boolean(f.locked) }));
}

const text = (def, v) => {
  if (typeof v !== 'string') throw propError(400, `${def.label} must be text`);
  const s = v.trim().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  if (s.length > (def.max || 120)) throw propError(400, `${def.label} must be at most ${def.max || 120} characters`);
  return s;
};

// One answer, checked and cleaned. Returns '' for an empty optional answer.
function cleanAnswer(def, v) {
  if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) return '';
  switch (def.type) {
    case 'text': case 'textarea': return text(def, v);
    case 'email': {
      const s = text(def, v);
      if (!/^[^\s@]{1,100}@[^\s@]{1,80}\.[^\s@]{2,20}$/.test(s)) throw propError(400, 'Email is not valid');
      return s;
    }
    case 'phone': {
      const p = typeof v === 'string' ? normalizePhone(v) : null;
      if (!p) throw propError(400, `${def.label} must be a valid mobile number`);
      return p;
    }
    case 'date': {
      if (typeof v !== 'string' || !isValidDate(v)) throw propError(400, `${def.label} must be a date like 2026-04-01`);
      return v;
    }
    case 'select': {
      if (typeof v !== 'string' || !def.options.some((o) => o.value === v)) throw propError(400, `${def.label} must be one of: ${def.options.map((o) => o.label).join(', ')}`);
      return v;
    }
    case 'rupees': {
      const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
      if (!Number.isInteger(n) || n < 0 || n > 100000000) throw propError(400, `${def.label} must be a whole number of rupees`);
      return String(n);
    }
    case 'unit': return text({ label: 'Room', max: 80 }, v);
    default: throw propError(400, `${def.label} can not be answered`);
  }
}

module.exports = { FIELDS, BY_KEY, GROUPS, catalogFor, cleanConfig, defaultConfig, cleanAnswer, unitWords };
