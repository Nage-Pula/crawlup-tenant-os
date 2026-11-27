const inr = new Intl.NumberFormat('en-IN');

// Money is integer paise everywhere. Rupees appear only at the display edge.
export function formatPaise(paise) {
  const n = Number(paise);
  if (!Number.isFinite(n)) return '';
  const negative = n < 0;
  const abs = Math.abs(Math.trunc(n));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const base = inr.format(rupees);
  const text = rem === 0 ? base : `${base}.${String(rem).padStart(2, '0')}`;
  return `${negative ? '-' : ''}₹${text}`;
}

// Parses a whole rupee string into integer paise using integer math only.
// Returns { paise } on success or { error } for empty, decimal, negative or non digit input.
export function rupeesToPaise(input) {
  const text = String(input ?? '').trim();
  if (text === '') return { error: 'Enter the rent amount.' };
  if (text.startsWith('-')) return { error: 'Rent cannot be negative.' };
  if (text.includes('.') || text.includes(',')) return { error: 'Enter whole rupees only, no decimals.' };
  if (!/^\d+$/.test(text)) return { error: 'Use digits only.' };
  const rupees = Number(text);
  if (!Number.isSafeInteger(rupees * 100)) return { error: 'That amount is too large.' };
  return { paise: rupees * 100 };
}

// Parses an amount typed in rupees, with up to 2 decimals ("3333.33", "9000"), into integer paise using integer math only.
// Returns { paise } or { error }. Zero is refused unless allowZero is set.
export function parseRupees(input, { allowZero = false, label = 'amount' } = {}) {
  const text = String(input ?? '').trim().replace(/,/g, '');
  if (text === '') return { error: `Enter the ${label}.` };
  if (text.startsWith('-')) return { error: `The ${label} cannot be negative.` };
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return { error: `Enter the ${label} in rupees, with at most 2 decimals.` };
  const [whole, frac = ''] = text.split('.');
  const paise = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(paise)) return { error: 'That amount is too large.' };
  if (paise === 0 && !allowZero) return { error: `The ${label} must be more than zero.` };
  return { paise };
}

// 333333 becomes "3333.33", 900000 becomes "9000". For prefilling an amount field.
export function paiseToInput(paise) {
  const n = Math.trunc(Number(paise));
  if (!Number.isFinite(n) || n < 0) return '';
  const rem = n % 100;
  return rem === 0 ? String(Math.floor(n / 100)) : `${Math.floor(n / 100)}.${String(rem).padStart(2, '0')}`;
}
