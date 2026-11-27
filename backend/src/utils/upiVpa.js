'use strict';

// The one rule for a UPI VPA, used for the per property config and for the account default.
// Trimmed, name@bank, at most 100 characters. null or an empty string clears it.
const VPA_PATTERN = /^[A-Za-z0-9.\-_]{2,256}@[A-Za-z]{2,64}$/;
const VPA_MAX = 100;

// fail(message) must return the error to throw, so each module keeps its own 400 style.
function parseUpiVpa(val, name, fail) {
  if (val === null) return null;
  if (typeof val !== 'string') throw fail(`${name} must be a string`);
  const out = val.trim();
  if (out.length === 0) return null;
  if (out.length > VPA_MAX || !VPA_PATTERN.test(out)) {
    throw fail(`${name} must look like name@bank and be at most ${VPA_MAX} characters`);
  }
  return out;
}

module.exports = { VPA_PATTERN, VPA_MAX, parseUpiVpa };
