// Calendar days in India, as 'YYYY-MM-DD' text (the same form the API uses). Never built from the browser's own time zone.

const TZ = 'Asia/Kolkata';

export function todayIst(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function parseYmd(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || ''));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  if (mo < 1 || mo > 12 || d < 1 || d > days) return null;
  return { y, m: mo, d };
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function daysInMonthOf(ymd) {
  const p = parseYmd(ymd);
  return p ? new Date(Date.UTC(p.y, p.m, 0)).getUTCDate() : 30;
}

export function monthStartOf(ymd) {
  const p = parseYmd(ymd);
  return p ? `${pad(p.y, 4)}-${pad(p.m)}-01` : '';
}

export function addMonthsYmd(ymd, months) {
  const p = parseYmd(ymd);
  if (!p) return '';
  const index = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  const d = Math.min(p.d, new Date(Date.UTC(y, m, 0)).getUTCDate());
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

export function addDaysYmd(ymd, days) {
  const p = parseYmd(ymd);
  if (!p) return '';
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function diffDaysYmd(a, b) {
  const pa = parseYmd(a);
  const pb = parseYmd(b);
  if (!pa || !pb) return 0;
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / 86400000);
}

// "12 Nov 2026" for a date-only value. Empty for anything that is not a date.
export function formatDay(ymd) {
  const p = parseYmd(ymd);
  if (!p) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(Date.UTC(p.y, p.m - 1, p.d)));
}

// "Nov 2026"
export function formatMonth(ymd) {
  const p = parseYmd(ymd);
  if (!p) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'short', year: 'numeric' }).format(new Date(Date.UTC(p.y, p.m - 1, 1)));
}

// "November 2026"
export function formatMonthLong(ymd) {
  const p = parseYmd(ymd);
  if (!p) return '';
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(p.y, p.m - 1, 1)));
}

// "Nov" from a 'YYYY-MM' key
export function shortMonthOfKey(key) {
  return formatMonth(`${key}-01`).split(' ')[0];
}

// Short axis label for an analytics bucket key: 'YYYY-MM-DD' gives "15 Mar", 'YYYY-MM' gives "Mar", 'YYYY' stays as it is.
export function bucketLabel(key) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(key)) return formatDay(key).split(' ').slice(0, 2).join(' ');
  if (/^\d{4}-\d{2}$/.test(key)) return shortMonthOfKey(key);
  return String(key);
}
