'use strict';

// GSTIN: 15 characters, state code (2 digits), PAN (5 letters, 4 digits, 1 letter), entity number, Z, check character.
const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

// Trims and upper cases. Returns null for anything that is not a string.
function normalizeGstin(value) {
  if (typeof value !== 'string') return null;
  return value.trim().toUpperCase();
}

function isValidGstin(value) {
  const g = normalizeGstin(value);
  return g !== null && g.length === 15 && GSTIN_PATTERN.test(g);
}

module.exports = { GSTIN_PATTERN, normalizeGstin, isValidGstin };
