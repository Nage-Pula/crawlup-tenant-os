import { formatPaise } from './money.js';

// The WhatsApp text that carries a pay link. Short and plain, in the owner's voice.
export function payLinkText({ name, unit, amountPaise, url }) {
  const first = String(name || '').trim().split(/\s+/)[0] || 'there';
  const parts = [`Hello ${first},`];
  parts.push(amountPaise > 0 ? `your rent of ${formatPaise(amountPaise)} for ${unit} is pending.` : `here is the link to pay the rent for ${unit}.`);
  parts.push(`Pay with any UPI app and send the payment number here: ${url}`);
  return parts.join(' ');
}

// The UPI id (the pa part) of a upi://pay link, to show and copy beside the QR.
export function vpaOf(upiUri) {
  const m = /[?&]pa=([^&]+)/.exec(String(upiUri || ''));
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

// One tap links into a specific UPI app, built from the same upi://pay link (same pa, pn, am, cu, tn). Android and iPhone both know these schemes;
// "any" is the plain upi:// link that lets the phone offer every UPI app it has.
const APP_SCHEMES = { any: 'upi://pay?', gpay: 'gpay://upi/pay?', phonepe: 'phonepe://pay?', paytm: 'paytmmp://pay?' };
export function upiAppLink(app, upiUri) {
  const query = String(upiUri || '').replace(/^upi:\/\/pay\?/, '');
  if (!query || query === String(upiUri || '')) return '';
  return `${APP_SCHEMES[app] || APP_SCHEMES.any}${query}`;
}

// A phone or tablet (a UPI app can only open there). Desktop browsers keep the QR and the copy buttons.
export function isMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

// What the API says when a tenant sends a payment claim, in words a tenant understands.
export function friendlySendError(err) {
  if (err.status === 409) return 'This payment number was already sent. Check the 12 digit number, or ask your owner.';
  if (err.status === 429) return err.message && /waiting/.test(err.message)
    ? 'Your owner has not confirmed your earlier payments yet. Please wait for them.'
    : 'Too many tries. Please wait a few minutes and try again.';
  if (err.status === 413) return 'The picture is too big. Use one under 5 MB.';
  if (err.status === 404) return 'This payment link is no longer working. Ask your owner for a new one.';
  if (err.status === 0) return err.message;
  if (err.status === 400 && /too high/.test(err.message || '')) return 'That amount is too high. Check it and try again.';
  return err.status === 400 ? (err.message || 'Check the details and try again.') : 'Something went wrong. Please try again.';
}
