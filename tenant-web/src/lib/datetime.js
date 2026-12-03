const TZ = 'Asia/Kolkata';

function toDate(utcInput) {
  if (!utcInput) return null;
  const text = String(utcInput);
  const hasZone = /([zZ]|[+-]\d{2}:?\d{2})$/.test(text);
  const d = new Date(hasZone ? text : text.replace(' ', 'T') + 'Z');
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatIstDate(utcInput) {
  const d = toDate(utcInput);
  if (!d) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

export function formatIstTime(utcInput) {
  const d = toDate(utcInput);
  if (!d) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(d);
}

export function formatIstDay(utcInput) {
  const d = toDate(utcInput);
  if (!d) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(d);
}

export function istDayKey(utcInput) {
  const d = toDate(utcInput);
  if (!d) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
}
