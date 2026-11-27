// Bed based units have bed rows (per_bed, per_desk). Every other basis is a whole unit with no beds.
export const BED_BASES = ['per_bed', 'per_desk'];

export function isBedBasis(rentBasis) {
  return BED_BASES.includes(rentBasis);
}
