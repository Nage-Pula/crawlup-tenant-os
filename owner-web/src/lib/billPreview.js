import { addMonthsYmd, daysInMonthOf, diffDaysYmd, formatMonth, monthStartOf, parseYmd } from './ist.js';

// The bill a new tenancy starts with, worked out the way the server does it (whole paise, half up, GST on the part month amount).
// This is only a preview: the server makes the real charges. Money is integer paise.

function halfUpDiv(num, den) {
  const n = BigInt(num);
  const d = BigInt(den);
  return Number((2n * n + d) / (2n * d));
}

export function prorate(amountPaise, days, daysInMonth) {
  return halfUpDiv(BigInt(amountPaise) * BigInt(days), daysInMonth);
}

export function gstOf(basePaise, rateBps) {
  return rateBps > 0 ? halfUpDiv(BigInt(basePaise) * BigInt(rateBps), 10000) : 0;
}

// input: { start, today, rentPaise, proration, gstOn, gstBps, extras: [{ name, amountPaise, prorate }] }
export function firstBill({ start, today, rentPaise, proration, gstOn, gstBps, extras = [] }) {
  if (!parseYmd(start) || !Number.isSafeInteger(rentPaise) || rentPaise <= 0) return null;
  const dim = daysInMonthOf(start);
  const startDay = parseYmd(start).d;
  const daysLeft = dim - startDay + 1;
  const part = proration && daysLeft < dim;
  const rate = gstOn ? gstBps : 0;

  const line = (label, amount, partMonth) => {
    const days = partMonth ? daysLeft : dim;
    const base = partMonth ? prorate(amount, days, dim) : amount;
    const gst = gstOf(base, rate);
    return { label, days, daysInMonth: dim, partMonth, basePaise: base, gstPaise: gst, totalPaise: base + gst };
  };

  const lines = [line('Rent', rentPaise, part)];
  for (const x of extras) lines.push(line(x.name || 'Extra', x.amountPaise, proration && x.prorate && daysLeft < dim));
  const total = lines.reduce((s, l) => s + l.totalPaise, 0);

  // A start date in a past month also gets every full month up to the current one.
  const firstMonth = monthStartOf(start);
  const lastMonth = monthStartOf(today);
  let more = 0;
  for (let m = addMonthsYmd(firstMonth, 1); m && m <= lastMonth; m = addMonthsYmd(m, 1)) more += 1;
  const fullMonth = [{ amount: rentPaise }, ...extras.map((x) => ({ amount: x.amountPaise }))].reduce((s, x) => s + x.amount + gstOf(x.amount, rate), 0);

  return {
    month: formatMonth(firstMonth),
    daysLeft,
    daysInMonth: dim,
    lines,
    totalPaise: total,
    moreMonths: more,
    fullMonthPaise: fullMonth,
    grandTotalPaise: total + more * fullMonth,
    diffFromToday: diffDaysYmd(start, today),
  };
}
