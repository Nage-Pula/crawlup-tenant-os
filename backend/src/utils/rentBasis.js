'use strict';

// Rent bases whose units have bed rows (and whose tenancies name a bed). Every other basis is a whole unit with no beds.
const BED_BASES = Object.freeze(['per_bed', 'per_desk']);
const WHOLE_UNIT_BASES = Object.freeze(['per_flat', 'per_shop', 'per_office', 'per_house', 'per_sqft']);
const RENT_BASES = Object.freeze([...BED_BASES, ...WHOLE_UNIT_BASES]);

function isBedBasis(rentBasis) {
  return BED_BASES.includes(rentBasis);
}

// Integer division of two non negative integers, rounded half up. Uses BigInt so large paise amounts stay exact.
// roundHalfUpDiv(5, 2) is 3, roundHalfUpDiv(4, 2) is 2. Returns a Number and throws when it would not be a safe integer.
function roundHalfUpDiv(numerator, denominator) {
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  if (n < 0n || d <= 0n) throw new RangeError('numerator must be >= 0 and denominator > 0');
  const q = (2n * n + d) / (2n * d);
  if (q > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount is too large');
  return Number(q);
}

// Monthly rent of a unit in integer paise. For per_sqft, base_rent_paise is the rate per sq ft and the rent is rate times area.
// Rate and area are both integers, so the product is exact and needs no rounding (BigInt keeps it exact for huge values).
// Every other basis returns base_rent_paise as it is. Throws RangeError when the result does not fit a safe integer.
function monthlyRentPaise({ rent_basis: basis, base_rent_paise: base, area_sqft: area }) {
  const rate = BigInt(base);
  if (basis !== 'per_sqft') return Number(rate);
  const total = rate * BigInt(area || 0);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('monthly rent is too large');
  return Number(total);
}

module.exports = { BED_BASES, WHOLE_UNIT_BASES, RENT_BASES, isBedBasis, roundHalfUpDiv, monthlyRentPaise };
