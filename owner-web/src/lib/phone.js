// Mirrors the backend phone rule: an Indian mobile number is 10 digits and the first digit is 6, 7, 8 or 9.
// The two demo phones from the seed data are accepted only in development builds, never in a production build.

export const PHONE_MESSAGE = 'Enter a 10 digit Indian mobile number starting with 6, 7, 8 or 9.';

const DEMO_PHONES = ['0000000001', '0000000002'];

function digitsOnly(input) {
  return String(input ?? '').trim().replace(/[\s()-]/g, '');
}

export function isValidIndianMobile(input, { allowDemo = !import.meta.env.PROD } = {}) {
  const raw = digitsOnly(input);
  if (/^[6-9]\d{9}$/.test(raw)) return true;
  return allowDemo && DEMO_PHONES.includes(raw);
}

// Returns +91XXXXXXXXXX for an acceptable number, otherwise null.
export function normalizePhone(input, options) {
  return isValidIndianMobile(input, options) ? `+91${digitsOnly(input)}` : null;
}

// Message to show under the field while the user types. An unfinished number with a valid start shows nothing yet,
// but a wrong first digit is reported straight away.
export function phoneHint(input, options) {
  const raw = digitsOnly(input);
  if (!raw) return '';
  if (isValidIndianMobile(raw, options)) return '';
  const allowDemo = options && 'allowDemo' in options ? options.allowDemo : !import.meta.env.PROD;
  const demoPrefix = allowDemo && DEMO_PHONES.some((d) => d.startsWith(raw));
  if (raw.length < 10) return /^[6-9]/.test(raw) || demoPrefix ? '' : PHONE_MESSAGE;
  return PHONE_MESSAGE;
}
