'use strict';

// The one place that says what a column of an import file can set, in which table, how its text is turned into a typed value,
// and which headers are recognised by name (Brick IM1). The template, the auto mapping, the validation and the commit all read this file.
//
// Coercion is by the TARGET field type, never by guessing per cell: a phone column normalises every Excel form of a phone number,
// a money column reads rupees into integer paise, a date column reads the four accepted date forms into an IST calendar date.
// Every coercer returns { value } or { error } and may add { warn }. A blank cell is { value: undefined }.

const { normalizePhone } = require('../../utils/phone');
const ist = require('../../utils/ist');

const MODES = ['contacts', 'full'];

// field: { type, table (documentation), modes it is read in, required in those modes, aliases (header names, compared without case, spaces or punctuation) }
const FIELDS = {
  // Floor
  floor_name:     { type: 'text',    table: 'floor.label',                   modes: ['full'], aliases: ['floor', 'floorname', 'floorlabel', 'level'] },
  floor_number:   { type: 'int',      table: 'floor.label and sort_order',    modes: ['full'], aliases: ['floorno', 'floornumber', 'floornum'] },
  // Unit
  unit_name:      { type: 'text',    table: 'room.name',                     modes: ['full'], required: ['full'], aliases: ['unit', 'unitname', 'unitno', 'room', 'roomno', 'roomname', 'roomnumber', 'flat', 'flatno', 'shop', 'shopno'] },
  unit_category:  { type: 'text',    table: 'room.unit_category',            modes: ['full'], aliases: ['unittype', 'category', 'unitcategory', 'type'] },
  rent_basis:     { type: 'text',    table: 'room.rent_basis',               modes: ['full'], aliases: ['rentbasis', 'basis'] },
  sharing:        { type: 'sharing', table: 'room.sharing_type',             modes: ['full'], aliases: ['sharing', 'sharingtype', 'occupancy', 'share'] },
  capacity:       { type: 'int',      table: 'room.capacity',                 modes: ['full'], aliases: ['capacity', 'seats', 'desks', 'numberofbeds'] },
  bhk:            { type: 'text',    table: 'room.bhk',                      modes: ['full'], aliases: ['bhk', 'configuration'] },
  area_sqft:      { type: 'int',      table: 'room.area_sqft',                modes: ['full'], aliases: ['area', 'areasqft', 'sqft', 'size'] },
  furnishing:     { type: 'text',    table: 'room.furnishing',               modes: ['full'], aliases: ['furnishing', 'furnished'] },
  gst:            { type: 'bool',     table: 'room.gst_override',             modes: ['full'], aliases: ['gst', 'gstapplicable', 'gstonrent'] },
  // Unit money
  rent:           { type: 'rupees',   table: 'room.base_rent_paise (new unit) or tenancy.rent_paise', modes: ['full'], aliases: ['rent', 'monthlyrent', 'rentpermonth', 'rentamount'] },
  // Bed
  bed:            { type: 'text',    table: 'bed.label',                     modes: ['full'], aliases: ['bed', 'bedlabel', 'bedno', 'bednumber', 'desk', 'seat'] },
  bed_rent:       { type: 'rupees',   table: 'bed.rent_paise',                modes: ['full'], aliases: ['bedrent'] },
  // Tenant
  name:           { type: 'text',    table: 'tenant.name',                   modes: ['contacts', 'full'], required: ['contacts', 'full'], aliases: ['name', 'fullname', 'tenant', 'tenantname', 'customername'] },
  phone:          { type: 'phone',    table: 'tenant.phone',                  modes: ['contacts', 'full'], required: ['contacts', 'full'], aliases: ['phone', 'mobile', 'phoneno', 'phonenumber', 'mobileno', 'mobilenumber', 'contact', 'contactno', 'contactnumber', 'whatsapp'] },
  email:          { type: 'text',    table: 'tenant.email',                  modes: ['contacts', 'full'], aliases: ['email', 'emailid', 'emailaddress', 'mail'] },
  id_type:        { type: 'idtype',   table: 'tenant.id_proof_type',          modes: ['contacts', 'full'], aliases: ['idtype', 'idproof', 'idprooftype', 'proof', 'prooftype', 'documenttype'] },
  id_number:      { type: 'idnumber', table: 'tenant.id_last4 (last 4 only)', modes: ['contacts', 'full'], aliases: ['idnumber', 'idno', 'idproofnumber', 'aadhaar', 'aadhar', 'aadhaarno', 'aadharno', 'aadhaarnumber', 'pan', 'panno', 'pannumber', 'documentnumber'] },
  business_name:  { type: 'text',    table: 'tenant.business_name',          modes: ['contacts', 'full'], aliases: ['businessname', 'business', 'company', 'companyname', 'firm', 'shopname'] },
  gstin:          { type: 'text',    table: 'tenant.gstin',                  modes: ['contacts', 'full'], aliases: ['gstin', 'gstno', 'gstnumber'] },
  notes:          { type: 'text',    table: 'tenant.notes',                  modes: ['contacts', 'full'], aliases: ['notes', 'note', 'remarks', 'remark', 'comments', 'comment'] },
  external_ref:   { type: 'text',    table: 'tenant.external_ref',           modes: ['contacts', 'full'], aliases: ['externalref', 'externalid', 'ref', 'reference', 'tenantid', 'tenantcode', 'code', 'customerid'] },
  // Tenancy
  start_date:     { type: 'date',     table: 'tenancy.start_date',            modes: ['full'], required: ['full'], aliases: ['startdate', 'start', 'join', 'joindate', 'joiningdate', 'joined', 'doj', 'moveindate', 'movein', 'dateofjoining', 'checkin', 'checkindate'] },
  due_day:        { type: 'int',      table: 'tenancy.due_day',               modes: ['full'], aliases: ['dueday', 'rentdueday', 'duedate'] },
  deposit_expected: { type: 'rupees', table: 'tenancy.deposit_expected_paise', modes: ['full'], aliases: ['deposit', 'depositexpected', 'securitydeposit', 'advance', 'depositamount'] },
  // Opening balances
  deposit_held:   { type: 'rupees',   table: 'opening_entry deposit_held',    modes: ['full'], aliases: ['depositpaid', 'depositheld', 'depositreceived', 'securitydepositpaid', 'advancepaid'] },
  opening_due:    { type: 'rupees',   table: 'rent_charge kind opening',      modes: ['full'], aliases: ['due', 'openingdue', 'pendingdue', 'pending', 'balance', 'outstanding', 'balancedue', 'arrears'] },
};

const FIELD_NAMES = Object.keys(FIELDS);

function fieldsFor(mode) {
  return FIELD_NAMES.filter((f) => FIELDS[f].modes.includes(mode));
}

function requiredFor(mode) {
  return FIELD_NAMES.filter((f) => (FIELDS[f].required || []).includes(mode));
}

function headerKey(header) {
  return String(header === undefined || header === null ? '' : header).toLowerCase().replace(/[^a-z0-9]/g, '');
}

// alias -> field, built once. A header that is itself a field name also maps to it.
const ALIAS = new Map();
for (const f of FIELD_NAMES) {
  ALIAS.set(headerKey(f), f);
  for (const a of FIELDS[f].aliases) if (!ALIAS.has(a)) ALIAS.set(a, f);
}

function fieldForHeader(header, mode) {
  const f = ALIAS.get(headerKey(header));
  return f && FIELDS[f].modes.includes(mode) ? f : null;
}

// ---- coercers ----

const BLANK = { value: undefined };
const isBlank = (s) => s === undefined || s === null || String(s).trim() === '';

// An Excel number that arrived as text: 9.87e9, 9876543210.0, 9876543210,
function plainNumberText(text) {
  const s = String(text).trim().replace(/,/g, '');
  if (/^[+-]?\d+(\.\d+)?[eE][+-]?\d+$/.test(s) || /^\d+\.0+$/.test(s)) {
    const num = Number(s);
    if (Number.isFinite(num) && Number.isInteger(num) && Math.abs(num) < 1e21) return num.toLocaleString('fullwide', { useGrouping: false });
  }
  return s;
}

function coercePhone(text) {
  if (isBlank(text)) return BLANK;
  let s = plainNumberText(text);
  let digits = s.replace(/[\s\-().]/g, '');
  const hadPlus = digits.startsWith('+');
  digits = digits.replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 9 && /^[6-9]/.test(digits)) return { error: 'phone has 9 digits, a leading digit was probably lost by Excel' };
  const phone = normalizePhone(hadPlus && digits.length > 10 ? `+${digits}` : digits);
  if (!phone) return { error: 'phone is not a valid mobile number' };
  return { value: phone };
}

function coerceRupees(text, name, { wholeOnly = true, allowZero = false } = {}) {
  if (isBlank(text)) return BLANK;
  const s = plainNumberText(String(text).replace(/rs\.?|inr|₹|\/-|\s/gi, ''));
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return { error: `${name} must be an amount in rupees like 8500` };
  const paise = Math.round(Number(s) * 100);
  if (wholeOnly && paise % 100 !== 0) return { error: `${name} must be whole rupees` };
  if (!Number.isSafeInteger(paise) || paise > 100000000000) return { error: `${name} is too large` };
  if (paise === 0 && !allowZero) return { error: `${name} must be above 0` };
  return { value: paise };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function twoDigit(n) {
  return String(n).padStart(2, '0');
}

function serialToDate(serial) {
  // Excel day 1 is 1900-01-01 with the 1900 leap year bug, so day 25569 is 1970-01-01.
  const ms = Math.round((serial - 25569) * 86400000);
  return new Date(ms).toISOString().slice(0, 10);
}

function coerceDate(text) {
  if (isBlank(text)) return BLANK;
  const s = String(text).trim();
  let y; let m; let d;
  let match;
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/.exec(s))) { y = +match[1]; m = +match[2]; d = +match[3]; }
  else if ((match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s))) { d = +match[1]; m = +match[2]; y = +match[3]; }
  else if ((match = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -,]*(\d{4})$/.exec(s)) && MONTHS.includes(match[2].toLowerCase())) { d = +match[1]; m = MONTHS.indexOf(match[2].toLowerCase()) + 1; y = +match[3]; }
  else if (/^\d{5}(\.\d+)?$/.test(s) && Number(s) > 20000 && Number(s) < 80000) {
    return { value: serialToDate(Number(s)) };
  } else return { error: 'date is not understood, use yyyy-mm-dd or dd/mm/yyyy' };
  const iso = `${y}-${twoDigit(m)}-${twoDigit(d)}`;
  if (!ist.isValidDate(iso)) return { error: 'date is not a real calendar date' };
  return { value: iso };
}

const SHARING_WORDS = { 1: 'single', 2: 'double', 3: 'triple', 4: 'four', single: 'single', double: 'double', triple: 'triple', four: 'four', quad: 'four', quadruple: 'four' };

function coerceSharing(text) {
  if (isBlank(text)) return BLANK;
  const key = plainNumberText(text).toLowerCase().replace(/sharing|share|[\s-]/g, '');
  const v = SHARING_WORDS[key];
  return v ? { value: v } : { error: 'sharing must be 1, 2, 3, 4 or single, double, triple, four' };
}

function coerceInt(text, name, min, max) {
  if (isBlank(text)) return BLANK;
  const s = plainNumberText(text);
  if (!/^-?\d+$/.test(s)) return { error: `${name} must be a whole number` };
  const v = Number(s);
  if (v < min || v > max) return { error: `${name} must be between ${min} and ${max}` };
  return { value: v };
}

function coerceBool(text, name) {
  if (isBlank(text)) return BLANK;
  const s = String(text).trim().toLowerCase();
  if (['yes', 'y', 'true', '1'].includes(s)) return { value: true };
  if (['no', 'n', 'false', '0'].includes(s)) return { value: false };
  return { error: `${name} must be yes or no` };
}

const ID_TYPES = [
  [/aadh?aa?r/, 'aadhaar'], [/^pan/, 'pan'], [/passport/, 'passport'], [/driv|licen|^dl$/, 'driving_licence'], [/voter|epic/, 'voter_id'],
];

function coerceIdType(text) {
  if (isBlank(text)) return BLANK;
  const s = String(text).trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  for (const [re, v] of ID_TYPES) if (re.test(s)) return { value: v };
  return { value: 'other' };
}

// A full ID number is reduced to its last 4 characters. Already reduced values (****1234) are read back.
function last4Of(text) {
  const alnum = String(text).replace(/[^A-Za-z0-9]/g, '');
  return alnum.length >= 4 ? alnum.slice(-4).toUpperCase() : null;
}

function coerceIdNumber(text) {
  if (isBlank(text)) return BLANK;
  const l4 = last4Of(plainNumberText(text));
  return l4 ? { value: l4 } : { error: 'id number needs at least 4 characters' };
}

function coerceText(text, name, max) {
  if (isBlank(text)) return BLANK;
  const s = String(text).trim().replace(/\s+/g, ' ');
  if (s.length > max) return { error: `${name} must be at most ${max} characters` };
  return { value: s };
}

const TEXT_MAX = { floor_name: 191, unit_name: 191, unit_category: 20, rent_basis: 20, bhk: 20, furnishing: 30, name: 120, email: 190, business_name: 150, gstin: 15, notes: 500, external_ref: 80, bed: 191 };

function coerce(field, text) {
  const def = FIELDS[field];
  switch (def.type) {
    case 'phone': return coercePhone(text);
    case 'rupees': return coerceRupees(text, field, { wholeOnly: field === 'rent' || field === 'bed_rent' || field === 'deposit_expected', allowZero: field === 'deposit_expected' || field === 'deposit_held' || field === 'opening_due' });
    case 'date': return coerceDate(text);
    case 'sharing': return coerceSharing(text);
    case 'int': return field === 'due_day' ? coerceInt(text, field, 1, 28) : field === 'floor_number' ? coerceInt(text, field, -5, 200) : field === 'capacity' ? coerceInt(text, field, 1, 200) : coerceInt(text, field, 1, 1000000);
    case 'bool': return coerceBool(text, field);
    case 'idtype': return coerceIdType(text);
    case 'idnumber': return coerceIdNumber(text);
    default: return coerceText(text, field, TEXT_MAX[field] || 191);
  }
}

// Values that look like a full ID number are cut to ****last4 before a row is stored, whichever column they sit in:
// a spaced Aadhaar (1234 5678 9012) and a PAN (ABCDE1234F). Columns whose header names an ID number are masked in full by the parser.
const PAN = /^[A-Za-z]{5}\d{4}[A-Za-z]$/;
const AADHAAR_SPACED = /^\d{4}[ -]\d{4}[ -]\d{4}$/;
function maskIdLike(text) {
  const s = String(text).trim();
  if (PAN.test(s) || AADHAAR_SPACED.test(s)) return `****${last4Of(s)}`;
  return text;
}

function maskIdCell(text) {
  if (isBlank(text)) return '';
  const l4 = last4Of(plainNumberText(text));
  return l4 ? `****${l4}` : '';
}

module.exports = {
  MODES, FIELDS, FIELD_NAMES, fieldsFor, requiredFor, headerKey, fieldForHeader, coerce, isBlank, last4Of, maskIdLike, maskIdCell, plainNumberText,
};
