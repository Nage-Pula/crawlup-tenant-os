// Natural order for names people type: 101, 102, ... 110 (never 1, 10, 2), A-1, A-2, A-10, Bed 2 before Bed 10.
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

export const naturalCompare = (a, b) => collator.compare(String(a ?? ''), String(b ?? ''));

// A new array sorted by a key (a field name or a function). Ties keep their original order.
export function sortNatural(list, key) {
  const get = typeof key === 'function' ? key : (x) => (x ? x[key] : '');
  return [...(list || [])].map((x, i) => [x, i]).sort((p, q) => naturalCompare(get(p[0]), get(q[0])) || p[1] - q[1]).map((p) => p[0]);
}

// Floors go by their numeric sort_order; floors with the same order (or none) fall back to the natural order of the label.
export const compareFloors = (a, b) => (Number(a.sort_order) - Number(b.sort_order)) || naturalCompare(a.label, b.label);
export const sortFloors = (floors) => [...(floors || [])].sort(compareFloors);
