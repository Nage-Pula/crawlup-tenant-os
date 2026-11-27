'use strict';

const { propError } = require('./errors');
const { isBedBasis } = require('../../utils/rentBasis');

// The one table that says which unit categories a property type may hold and how each is rented.
// The first basis of a category is its default. Enforced by the service on create AND update, tested row by row.
const FLAT_BASES = ['per_flat', 'per_sqft'];
const SHOP_BASES = ['per_shop', 'per_sqft'];
const OFFICE_BASES = ['per_office', 'per_sqft'];

const UNIT_RULES = Object.freeze({
  pg:                Object.freeze({ room: ['per_bed'] }),
  hostel:            Object.freeze({ room: ['per_bed'] }),
  residential:       Object.freeze({ flat: FLAT_BASES }),
  independent_house: Object.freeze({ house: ['per_house'], flat: ['per_flat'] }),
  commercial:        Object.freeze({ shop: SHOP_BASES, office: OFFICE_BASES }),
  mixed_use:         Object.freeze({ shop: SHOP_BASES, office: OFFICE_BASES, flat: FLAT_BASES, room: ['per_bed'], house: ['per_house'] }),
  coworking:         Object.freeze({ room: ['per_desk'], cabin: ['per_office'], office: OFFICE_BASES }),
});

// When a create body names no category, a property type with an obvious main kind supplies it. mixed_use has none.
const DEFAULT_CATEGORY = Object.freeze({
  pg: 'room', hostel: 'room', residential: 'flat', independent_house: 'house', commercial: 'shop', coworking: 'room',
});

const PROPERTY_TYPES = Object.freeze(['pg', 'residential', 'hostel', 'independent_house', 'commercial', 'mixed_use', 'coworking']);
const UNIT_CATEGORIES = Object.freeze(['room', 'flat', 'shop', 'office', 'house', 'cabin']);

function categoriesFor(propertyType) {
  return UNIT_RULES[propertyType] || {};
}

// What the API reports so a client never copies the table: [{ unit_category, rent_bases, default_rent_basis, has_beds }]
function allowedUnits(propertyType) {
  return Object.entries(categoriesFor(propertyType)).map(([category, bases]) => ({
    unit_category: category,
    rent_bases: [...bases],
    default_rent_basis: bases[0],
    has_beds: bases.some(isBedBasis),
  }));
}

function checkPair(propertyType, category, basis) {
  const allowed = categoriesFor(propertyType)[category];
  if (!allowed) throw propError(400, 'unit_category not allowed for this property type');
  if (!allowed.includes(basis)) throw propError(400, 'rent_basis not allowed for this unit_category');
}

// Create: fills the category and basis the body left out, then validates the pair. Never guesses when it is ambiguous.
function resolveForCreate(propertyType, { unit_category: category, rent_basis: basis }) {
  const rules = categoriesFor(propertyType);
  let cat = category;
  if (!cat) {
    cat = DEFAULT_CATEGORY[propertyType];
    if (basis && !(cat && rules[cat] && rules[cat].includes(basis))) {
      const fits = Object.keys(rules).filter((c) => rules[c].includes(basis));
      cat = fits.length === 1 ? fits[0] : undefined;
    }
  }
  if (!cat) throw propError(400, 'unit_category is required for this property type');
  const allowed = rules[cat];
  if (!allowed) throw propError(400, 'unit_category not allowed for this property type');
  const finalBasis = basis || allowed[0];
  checkPair(propertyType, cat, finalBasis);
  return { unit_category: cat, rent_basis: finalBasis };
}

// Update: only checked when the body touches the category or the basis, so renaming a row never fails.
function checkForUpdate(propertyType, existing, patch) {
  if (patch.unit_category === undefined && patch.rent_basis === undefined) return;
  checkPair(propertyType, patch.unit_category || existing.unit_category, patch.rent_basis || existing.rent_basis);
}

// Units that a property type would no longer allow, for the "change the property type" guard.
function violatingUnits(propertyType, units) {
  return units.filter((u) => {
    const allowed = categoriesFor(propertyType)[u.unit_category];
    return !allowed || !allowed.includes(u.rent_basis);
  });
}

module.exports = {
  UNIT_RULES, PROPERTY_TYPES, UNIT_CATEGORIES, DEFAULT_CATEGORY,
  allowedUnits, checkPair, resolveForCreate, checkForUpdate, violatingUnits,
};
