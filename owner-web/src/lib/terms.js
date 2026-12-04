// Single source for the wording that depends on the kind of property. Screens never hard code these words.
// The vocabulary follows the property TYPE, and the owner's own unit label (display only) replaces the unit nouns.
// In the All properties view the generic word "Units" is used.

export const PROPERTY_TYPE_LABEL = {
  pg: 'PG',
  hostel: 'Hostel',
  residential: 'Apartments',
  independent_house: 'House',
  commercial: 'Commercial',
  mixed_use: 'Mixed use',
  coworking: 'Co-working',
};

// nav: sidebar and page title. navShort: bottom bar (five columns at 320px, so short). tile: dashboard tile.
// addNoun: "Add room". many: lower case plural used in sentences.
const VOCAB = {
  pg: { nav: 'Rooms and beds', navShort: 'Rooms', tile: 'Rooms', addNoun: 'room', many: 'rooms' },
  residential: { nav: 'Flats', navShort: 'Flats', tile: 'Flats', addNoun: 'flat', many: 'flats' },
  independent_house: { nav: 'Houses', navShort: 'Houses', tile: 'Houses', addNoun: 'house', many: 'houses' },
  commercial: { nav: 'Shops and offices', navShort: 'Units', tile: 'Shops and offices', addNoun: 'shop or office', many: 'units' },
  coworking: { nav: 'Cabins and desks', navShort: 'Units', tile: 'Cabins and desks', addNoun: 'cabin or desk', many: 'units' },
  mixed_use: { nav: 'Units', navShort: 'Units', tile: 'Units', addNoun: 'unit', many: 'units' },
  all: { nav: 'Units', navShort: 'Units', tile: 'Units', addNoun: 'unit', many: 'units' },
};
VOCAB.hostel = VOCAB.pg;

// The noun for one unit and the sub-unit, per type. Flats never have beds. A PG or hostel has rooms with beds. Everything else is "unit".
const NOUNS = {
  pg: { unit: 'Room', units: 'Rooms', bed: 'Bed', beds: 'Beds' },
  residential: { unit: 'Flat', units: 'Flats' },
  independent_house: { unit: 'House', units: 'Houses' },
  commercial: { unit: 'Unit', units: 'Units' },
  coworking: { unit: 'Unit', units: 'Units', bed: 'Desk', beds: 'Desks' },
  mixed_use: { unit: 'Unit', units: 'Units' },
  all: { unit: 'Unit', units: 'Units' },
};
NOUNS.hostel = NOUNS.pg;

const cap = (text) => (text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : text);

function build(v, nouns) {
  const lo = (t) => t.toLowerCase();
  return {
    unit: nouns.unit,
    units: nouns.units,
    unitLower: lo(nouns.unit),
    unitsLower: lo(nouns.units),
    bed: nouns.bed || null,
    beds: nouns.beds || null,
    hasBeds: Boolean(nouns.bed),
    assign: `Assign ${lo(nouns.unit)}`,
    unitNo: `${nouns.unit} no.`,
    chooseUnit: `Choose ${/^[aeiou]/i.test(nouns.unit) ? 'an' : 'a'} ${lo(nouns.unit)}`,
    vacantUnits: `Vacant ${lo(nouns.units)}`,
    manageUnits: `Manage ${lo(nouns.units)}`,
    goTo: `Go to ${nouns.units}`,
    nav: v.nav,
    navShort: v.navShort,
    tile: v.tile,
    add: `Add ${v.addNoun}`,
    addShort: v.navShort === 'Units' ? 'Add unit' : `Add ${v.addNoun}`,
    first: `Add your first ${v.addNoun}`,
    emptyFloorTitle: `No ${v.many} on this floor`,
    emptyFloor: `Add the first ${v.addNoun} on this floor.`,
    noneYet: `No ${v.many} yet. Add one to start tracking occupancy.`,
    needFloor: `${cap(v.many)} live on floors. Add a floor from the ${v.nav} screen.`,
    afterFloor: `Add a floor first, then add ${v.many} to it.`,
    many: v.many,
  };
}

// property: a property from the list (type, unit_label, unit_label_plural), or null for the All properties view.
export function termsForProperty(property) {
  const type = property ? property.type : 'all';
  const base = VOCAB[type] || VOCAB.mixed_use;
  const nouns = NOUNS[type] || NOUNS.mixed_use;
  const label = property && property.unit_label ? property.unit_label : null;
  if (!label) return build(base, nouns);
  const plural = property.unit_label_plural || `${label}s`;
  return build({
    nav: cap(plural),
    navShort: plural.length <= 6 ? cap(plural) : 'Units',
    tile: cap(plural),
    addNoun: label.toLowerCase(),
    many: plural.toLowerCase(),
  }, { ...nouns, unit: cap(label), units: cap(plural) });
}

export const FURNISHING_LABEL = {
  unfurnished: 'Unfurnished',
  semi_furnished: 'Semi furnished',
  fully_furnished: 'Fully furnished',
  bare_shell: 'Bare shell',
  warm_shell: 'Warm shell',
};

const areaFormat = new Intl.NumberFormat('en-IN');

// "2BHK, 1,050 sq ft, Semi furnished". Empty details read "Details not added".
export function flatDetailsText({ bhk, area_sqft: area, furnishing }) {
  const parts = [];
  if (bhk) parts.push(bhk);
  if (area) parts.push(`${areaFormat.format(area)} sq ft`);
  if (furnishing) parts.push(FURNISHING_LABEL[furnishing] || furnishing);
  return parts.length > 0 ? parts.join(', ') : 'Details not added';
}
