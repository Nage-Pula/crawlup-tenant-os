'use strict';

// A second line of defence behind the OCR service: whatever comes back is masked again here, so a full Aadhaar, PAN or licence number
// can never be stored, logged, audited or returned, even if the service (or a mock of it) hands one over.
const AADHAAR = /(?<!\d)(\d{4})[ .-]?(\d{4})[ .-]?(\d{4})(?:[ .-]?(\d{4}))?(?!\d)/g;
const PAN = /\b[A-Z]{5}\d{4}[A-Z]\b/g;
const DL = /\b[A-Z]{2}[- ]?\d{2}[- ]?(?:\d{4}[- ]?)?\d{7}\b/g;

function maskIds(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(DL, (m) => `XXXXXXXX${m.replace(/[^A-Z0-9]/g, '').slice(-4)}`)
    .replace(PAN, (m) => `XXXXXX${m.slice(-4)}`)
    .replace(AADHAAR, (_, a, b, c, d) => `XXXX XXXX ${(d || c)}`);
}

// Exactly the last 4 letters or digits, upper case, or null.
function last4(value) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length >= 4 ? clean.slice(-4) : null;
}

module.exports = { maskIds, last4 };
