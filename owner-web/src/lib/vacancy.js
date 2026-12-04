import { formatPaise } from './money.js';
import { formatDay } from './ist.js';

// "in 3 days", "tomorrow", "today", "2 days overdue"
export function daysText(n) {
  if (n < 0) return `${-n} ${-n === 1 ? 'day' : 'days'} overdue`;
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  return `in ${n} days`;
}

// How urgent: within a week is hot, within 15 days is warm, the rest is calm.
export function urgency(n) {
  if (n <= 7) return 'hot';
  if (n <= 15) return 'warm';
  return 'calm';
}

// The text the owner shares on WhatsApp to find the next tenant. No tenant name, no phone number: only what a new tenant needs.
export function availabilityMessage(items) {
  const lines = items.map((v) => {
    const unit = v.unit.bed ? `${v.unit.label}` : v.unit.label;
    return `- ${unit}, ${v.property.name}: free from ${formatDay(v.expected_vacate_date)}, ${formatPaise(v.monthly_rent_at_risk_paise)} / month`;
  });
  return `Available soon:\n${lines.join('\n')}\nMessage me to book a visit.`;
}

export const whatsappShareUrl = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
