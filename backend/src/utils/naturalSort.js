'use strict';

// Natural (numeric aware) ordering for floor, flat, room and bed names: 101 before 110, "A-2" before "A-10", "Bed 2" before "Bed 10".
// MySQL/MariaDB can only sort such names as text ("1, 10, 2"), so lists are ordered here after the query.
// "Ground", "G" and "Basement" come before floor 1. The sort is stable, so equal names keep the order the query gave.

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

// Lower rank first. A name like "Ground floor" or "GF" is level 0, "Basement" and "B1" are below it.
function levelRank(text) {
  const t = String(text || '').trim().toLowerCase();
  if (/^(lower )?basement|^b-?\d*$|^cellar/.test(t)) return -1;
  if (/^(g|gf|ground)(\b|\s|$)|^ground/.test(t)) return 0;
  return null;
}

function naturalCompare(a, b) {
  return collator.compare(String(a === null || a === undefined ? '' : a), String(b === null || b === undefined ? '' : b));
}

// Sorts a copy of rows by one or more keys (a property name or a function). Each key is compared naturally.
function sortNatural(rows, ...keys) {
  const get = (k) => (typeof k === 'function' ? k : (r) => r[k]);
  const fns = keys.map(get);
  return rows.map((r, i) => [r, i]).sort((x, y) => {
    for (const f of fns) { const c = naturalCompare(f(x[0]), f(y[0])); if (c !== 0) return c; }
    return x[1] - y[1];
  }).map((p) => p[0]);
}

// Floors: by their numeric sort_order when they have one, then by name with Ground/Basement first and numbers in numeric order.
function sortFloors(floors, orderKey = 'sort_order', labelKey = 'label') {
  return floors.map((f, i) => [f, i]).sort((x, y) => {
    const a = x[0]; const b = y[0];
    const oa = Number(a[orderKey]); const ob = Number(b[orderKey]);
    if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) return oa - ob;
    const ra = levelRank(a[labelKey]); const rb = levelRank(b[labelKey]);
    if (ra !== null || rb !== null) { const d = (ra === null ? 1 : ra) - (rb === null ? 1 : rb); if (d !== 0) return d; }
    const c = naturalCompare(a[labelKey], b[labelKey]);
    return c !== 0 ? c : x[1] - y[1];
  }).map((p) => p[0]);
}

module.exports = { naturalCompare, sortNatural, sortFloors, collator };
