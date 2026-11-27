import { formatMonth } from './ist.js';

// The words and choices of Utilities (Brick E1). Nothing here is a default: every choice starts empty until the owner makes it.
export const TYPES = [
  { type: 'electricity', label: 'Electricity', icon: 'bolt' },
  { type: 'water', label: 'Water', icon: 'droplet' },
  { type: 'gas', label: 'Gas', icon: 'flame' },
  { type: 'other', label: 'Other', icon: 'plug' },
];
export const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.type, t.label]));
export const TYPE_ICON = Object.fromEntries(TYPES.map((t) => [t.type, t.icon]));

export const METHODS = [
  { key: 'submeter', label: 'Submeter', hint: 'You read a meter each month. Units times your rate.' },
  { key: 'fixed', label: 'Fixed', hint: 'The same amount every month.' },
  { key: 'govt', label: 'Govt bill', hint: 'You share the bill of the electricity or water board.' },
  { key: 'off', label: 'Off', hint: 'Not charged to tenants.' },
];

export const ARRIVALS = [
  { key: 'manual', label: 'Type it in', status: { state: 'ready', text: 'Ready. You type the amount from the bill.' } },
  { key: 'upload', label: 'Upload photo or PDF', status: { state: 'ready', text: 'Ready. Attach the bill: it is read for you when the scan service is on. You can always type the amount.' } },
  { key: 'email', label: 'Forward email', status: { state: 'needs_setup', text: 'Needs setup. Forwarding bills by email is not connected yet: type the amount for now.' } },
  { key: 'bbps', label: 'Auto fetch (BBPS)', status: { state: 'needs_setup', text: 'Needs setup. Auto fetch with BBPS is not connected yet: type the amount for now.' } },
];

export const SCOPES = [
  { key: 'property', label: 'One meter for the whole property' },
  { key: 'room', label: 'A meter in each room' },
  { key: 'flat', label: 'A meter in each flat' },
  { key: 'bed', label: 'A meter for each bed' },
];

export const BASES = [
  { key: 'per_bed', label: 'Per bed' },
  { key: 'per_unit', label: 'Per room or unit' },
  { key: 'per_head', label: 'Per person' },
];

export const SPLITS = [
  { key: 'equal', label: 'Equally among the tenants' },
  { key: 'by_head', label: 'By the number of people' },
  { key: 'by_reading', label: 'By each bed reading' },
  { key: 'whole_unit', label: 'The whole bill to the one tenant' },
];

export const SOURCE_LABEL = { submeter: 'Meter reading', fixed: 'Fixed', manual: 'Typed in', upload: 'Uploaded', email: 'Email', bbps: 'BBPS' };
export const SOURCE_ICON = { submeter: 'bolt', fixed: 'clock', manual: 'edit', upload: 'camera', email: 'message', bbps: 'wallet' };

// Which split rules fit a meter scope: a meter of one flat bills that one tenant, a shared meter is shared.
export function splitsFor(scope) {
  return SPLITS.filter((s) => (scope === 'flat' ? s.key === 'whole_unit' : s.key !== 'whole_unit'));
}

export const periodLabel = (ym) => (ym ? formatMonth(`${ym}-01`) : '');
export const currentMonth = (todayYmd) => todayYmd.slice(0, 7);
