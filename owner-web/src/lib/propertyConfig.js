// Shared logic of the Add property wizard (step 3) and the Property settings screen.
// The rules mirror the backend (T0b): the server is the judge, these checks only save a round trip.

export const GST_RATES = [500, 1200, 1800, 2800];
export const DEFAULT_GST_BPS = 1800;
export const MAX_ESCALATION_BPS = 5000;
export const VPA_PATTERN = /^[A-Za-z0-9.\-_]{2,256}@[A-Za-z]{2,64}$/;
export const VPA_MAX = 100;
export const LABEL_MAX = 30;
export const LABEL_PLURAL_MAX = 40;

// The six cards of step 1. hostel stays a legacy type that is not offered.
export const WIZARD_TYPES = [
  { type: 'pg', title: 'PG or hostel', text: 'Rooms with beds, rent for each bed', icon: 'bed' },
  { type: 'residential', title: 'Apartments', text: 'Flats rented as a whole', icon: 'building' },
  { type: 'commercial', title: 'Commercial', text: 'Shops and offices', icon: 'rent' },
  { type: 'independent_house', title: 'Independent house', text: 'A house or its portions', icon: 'home' },
  { type: 'mixed_use', title: 'Mixed use', text: 'Shops, flats and rooms in one building', icon: 'rooms' },
  { type: 'coworking', title: 'Co-working', text: 'Desks, cabins and offices', icon: 'users' },
];

export const UNIT_LABEL_SUGGESTIONS = {
  pg: ['Room', 'Bed'],
  hostel: ['Room', 'Bed'],
  residential: ['Flat', 'Portion'],
  independent_house: ['Portion', 'Flat'],
  commercial: ['Shop', 'Shutter', 'Cabin'],
  mixed_use: ['Shop', 'Flat', 'Room'],
  coworking: ['Desk', 'Cabin'],
};

// Start values. Nothing that changes a bill switches on by itself, for any property type: every setting is a visible toggle.
// 18 percent is only the rate that is pre selected the moment GST is turned on. Part months are charged by the day, the agreed default.
export function defaultsFor() {
  return {
    gstOn: false,
    gstRate: DEFAULT_GST_BPS,
    escOn: false,
    escPct: '5',
    escCycle: '12',
    label: '',
    labelPlural: '',
    upiOverride: false,
    upiVpa: '',
    proration: true,
  };
}

// "7.5" becomes 750 with integer maths only. Returns null for anything that is not a percent with at most 2 decimals.
export function pctToBps(text) {
  const t = String(text).trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

export function bpsToPct(bps) {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}

export function gstLabel(bps) {
  return `${bpsToPct(bps)}%`;
}

// Returns { fieldName: message } for the form fields that are not valid. Empty object means fine.
export function validateConfig(v) {
  const errors = {};
  if (v.escOn) {
    const bps = pctToBps(v.escPct);
    if (bps === null || bps < 1 || bps > MAX_ESCALATION_BPS) errors.escPct = 'Enter a percent from 0.01 to 50, for example 5.';
    const cycle = /^\d+$/.test(String(v.escCycle).trim()) ? Number(v.escCycle) : null;
    if (cycle === null || cycle < 1 || cycle > 60) errors.escCycle = 'Enter a number of months from 1 to 60.';
  }
  const label = v.label.trim();
  if (label.length > LABEL_MAX) errors.label = `Use at most ${LABEL_MAX} characters.`;
  else if (/[<>]/.test(label)) errors.label = 'Do not use angle brackets.';
  const plural = v.labelPlural.trim();
  if (plural.length > LABEL_PLURAL_MAX) errors.labelPlural = `Use at most ${LABEL_PLURAL_MAX} characters.`;
  else if (/[<>]/.test(plural)) errors.labelPlural = 'Do not use angle brackets.';
  if (v.upiOverride && v.upiVpa.trim() !== '') {
    const vpa = v.upiVpa.trim();
    if (vpa.length > VPA_MAX || !VPA_PATTERN.test(vpa)) errors.upiVpa = 'Use the form name@bank, up to 100 characters.';
  }
  return errors;
}

// Body for POST /properties (config) or PATCH /properties/:id/config.
// create: leave out what has no value (the server defaults apply, everything starts off). patch: send null to clear a value.
// GST: a rate is only sent while GST is on, so turning it off keeps the rate stored before.
export function toApiConfig(v, { patch = false } = {}) {
  const out = {};
  if (v.gstOn) {
    out.gst_enabled = true;
    out.gst_rate_bps = v.gstRate;
  } else if (patch) {
    out.gst_enabled = false;
  }
  out.escalation_enabled = v.escOn;
  if (v.escOn) {
    out.escalation_pct_bps = pctToBps(v.escPct);
    out.escalation_cycle_months = Number(v.escCycle);
  }
  const label = v.label.trim();
  const plural = v.labelPlural.trim();
  if (label || patch) out.unit_label = label || null;
  if (plural || patch) out.unit_label_plural = plural || null;
  const vpa = v.upiOverride ? v.upiVpa.trim() : '';
  if (vpa || patch) out.upi_vpa = vpa || null;
  out.proration_enabled = v.proration;
  return out;
}

// The form values of a property that already has a config (Property settings).
export function fromApiConfig(c) {
  return {
    gstOn: c.gst_enabled,
    gstRate: c.gst_rate_bps > 0 ? c.gst_rate_bps : DEFAULT_GST_BPS,
    escOn: c.escalation_enabled,
    escPct: c.escalation_pct_bps > 0 ? bpsToPct(c.escalation_pct_bps) : '5',
    escCycle: String(c.escalation_cycle_months),
    label: c.unit_label || '',
    labelPlural: c.unit_label_plural || '',
    upiOverride: Boolean(c.upi_vpa),
    upiVpa: c.upi_vpa || '',
    proration: c.proration_enabled,
  };
}

// The API names the field first ("pincode must be exactly 6 digits"). This maps it to the form field and to the wizard step.
const API_FIELD = {
  name: { field: 'name', step: 2 },
  city: { field: 'city', step: 2 },
  pincode: { field: 'pincode', step: 2 },
  address_line: { field: 'address', step: 2 },
  type: { field: 'type', step: 1 },
  unit_label: { field: 'label', step: 3 },
  unit_label_plural: { field: 'labelPlural', step: 3 },
  upi_vpa: { field: 'upiVpa', step: 3 },
  gst_rate_bps: { field: 'gstRate', step: 3 },
  gst_enabled: { field: 'gstRate', step: 3 },
  escalation_pct_bps: { field: 'escPct', step: 3 },
  escalation_cycle_months: { field: 'escCycle', step: 3 },
  escalation_enabled: { field: 'escPct', step: 3 },
};

export function fieldErrorFromApi(message) {
  const first = String(message || '').replace(/^field not allowed(?: for [^:]+)?: /, '').split(/[ :]/)[0];
  const hit = API_FIELD[first];
  return hit ? { ...hit, message } : null;
}

// GST on one amount, in integer paise, rounded half up: amount times rate in basis points over 10000.
export function gstAmountPaise(amountPaise, rateBps) {
  return Math.floor((2 * amountPaise * rateBps + 10000) / 20000);
}

// The choices of "Charge GST on this unit". inherit follows the property switch, on and off decide for this unit only.
export const UNIT_GST_CHOICES = [
  { key: 'inherit', label: 'Use property setting' },
  { key: 'on', label: 'On' },
  { key: 'off', label: 'Off' },
];

// Body fields for a unit. inherit sends nothing (the unit follows the property), on sends the override with its own rate.
export function unitGstFields(choice, rateBps) {
  if (choice === 'on') return { gst_override: true, gst_rate_bps_override: rateBps };
  if (choice === 'off') return { gst_override: false };
  return {};
}

// What GST resolves to for the new unit: null when it is off. propertyConfig is the property's config (or undefined while loading).
export function resolvedUnitGst(choice, rateBps, propertyConfig) {
  if (choice === 'on') return { rate_bps: rateBps };
  if (choice === 'off') return null;
  if (propertyConfig && propertyConfig.gst_enabled && propertyConfig.gst_rate_bps > 0) return { rate_bps: propertyConfig.gst_rate_bps };
  return null;
}
