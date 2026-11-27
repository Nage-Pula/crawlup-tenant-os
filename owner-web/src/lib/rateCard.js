import { parseRupees } from './money.js';

// The rate card of a property (Brick D1). Nothing here has a value of its own: every figure is whatever the owner typed in
// Property settings, Rate card, and a figure that is not set stays empty. The same few helpers feed the Rate card tab, its preview,
// and the Add room screen.

export const SHARING = [
  { type: 'single', label: 'Single', beds: 1, blurb: 'Private room' },
  { type: 'double', label: 'Double', beds: 2, blurb: '2 sharing' },
  { type: 'triple', label: 'Triple', beds: 3, blurb: '3 sharing' },
  { type: 'four', label: 'Four sharing', beds: 4, blurb: '4 sharing' },
];

export const RATE_CARD_TYPES = ['pg', 'hostel'];
export const isRateCardType = (type) => RATE_CARD_TYPES.includes(type);

export function bedLabels(count, style = 'alpha') {
  return Array.from({ length: count }, (_, i) => (style === 'numeric' ? String(i + 1) : String.fromCharCode(65 + i)));
}

// Turns the form text of the card into the numbers and errors the preview and the save use. Empty means "not set".
export function readCard(form) {
  const errors = {};
  const sharing = {};
  for (const s of SHARING) {
    const text = (form.sharing[s.type] || '').trim();
    if (text === '') continue;
    const r = parseRupees(text, { label: 'rent' });
    if (r.error) errors[`sharing_${s.type}`] = r.error;
    else sharing[s.type] = r.paise;
  }
  let deposit = null;
  if (form.depositMode === 'months') {
    const m = Number(form.depositMonths);
    if (!/^\d{1,2}$/.test(form.depositMonths) || m < 1 || m > 24) errors.depositMonths = 'Enter 1 to 24 months.';
    else deposit = { mode: 'months', months: m };
  } else if (form.depositMode === 'fixed') {
    const r = parseRupees(form.depositFixed, { label: 'deposit' });
    if (r.error) errors.depositFixed = r.error;
    else deposit = { mode: 'fixed', paise: r.paise };
  }
  let dueDay = null;
  if (form.dueDay.trim() !== '') {
    const d = Number(form.dueDay);
    if (!/^\d{1,2}$/.test(form.dueDay.trim()) || d < 1 || d > 28) errors.dueDay = 'Pick a day from 1 to 28, or leave it empty.';
    else dueDay = d;
  }
  let lateFee = null;
  if (form.lateOn) {
    const r = parseRupees(form.latePerDay, { label: 'late fee' });
    if (r.error) errors.latePerDay = r.error;
    const g = form.lateGrace.trim() === '' ? 0 : Number(form.lateGrace);
    if (!/^\d{0,2}$/.test(form.lateGrace.trim()) || g > 30) errors.lateGrace = 'Grace days: 0 to 30.';
    if (!r.error && !errors.lateGrace) lateFee = { paisePerDay: r.paise, graceDays: g };
  }
  return { errors, sharing, deposit, dueDay, lateFee };
}

export function formFromServer(config, sharingRents) {
  const sharing = { single: '', double: '', triple: '', four: '' };
  for (const r of sharingRents || []) sharing[r.sharing_type] = String(r.rent_paise % 100 === 0 ? r.rent_paise / 100 : (r.rent_paise / 100).toFixed(2));
  const rupees = (p) => (p == null ? '' : String(p % 100 === 0 ? p / 100 : (p / 100).toFixed(2)));
  return {
    sharing,
    depositMode: config.deposit_mode || 'none',
    depositMonths: config.deposit_months != null ? String(config.deposit_months) : '',
    depositFixed: rupees(config.deposit_fixed_paise),
    dueDay: config.due_day_default != null ? String(config.due_day_default) : '',
    lateOn: Boolean(config.late_fee_enabled),
    latePerDay: config.late_fee_enabled ? rupees(config.late_fee_paise_per_day) : '',
    lateGrace: config.late_fee_enabled ? String(config.late_fee_grace_days || 0) : '',
  };
}

// The config PATCH for the card. null clears a value, so removing a figure in the form removes it on the server.
export function configPatch(card) {
  return {
    deposit_mode: card.deposit ? card.deposit.mode : null,
    deposit_months: card.deposit && card.deposit.mode === 'months' ? card.deposit.months : null,
    deposit_fixed_paise: card.deposit && card.deposit.mode === 'fixed' ? card.deposit.paise : null,
    due_day_default: card.dueDay,
    late_fee_enabled: Boolean(card.lateFee),
    late_fee_paise_per_day: card.lateFee ? card.lateFee.paisePerDay : 0,
    late_fee_grace_days: card.lateFee ? card.lateFee.graceDays : 0,
  };
}

// What a new room (and its first tenant) would start with, for the preview. Every field is null when the card does not set it.
export function previewFor({ type, card, extras, pgLike }) {
  const s = SHARING.find((x) => x.type === type) || SHARING[2];
  const rent = pgLike ? (card.sharing[s.type] ?? null) : null;
  let deposit = null;
  if (card.deposit && card.deposit.mode === 'fixed') deposit = card.deposit.paise;
  else if (card.deposit && card.deposit.mode === 'months' && rent) deposit = card.deposit.months * rent;
  const perBed = extras.filter((x) => (pgLike ? x.basis === 'per_bed' : x.basis === 'per_unit'));
  return {
    sharing: s, beds: pgLike ? bedLabels(s.beds) : [], rent, deposit, dueDay: card.dueDay,
    extras: perBed, extrasTotal: perBed.reduce((sum, x) => sum + x.amount_paise, 0), lateFee: card.lateFee,
  };
}
