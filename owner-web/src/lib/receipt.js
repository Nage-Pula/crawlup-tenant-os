import { formatPaise } from './money.js';
import { formatDay } from './ist.js';

const METHOD_LABEL = { upi: 'UPI', cash: 'Cash', bank: 'Bank transfer', other: 'Other' };
const KIND_LABEL = { rent: 'Rent', deposit: 'Deposit', deposit_refund: 'Deposit refund', rent_refund: 'Advance rent refund' };

export const methodLabel = (m) => METHOD_LABEL[m] || m;
export const kindLabel = (k) => KIND_LABEL[k] || k;

// The receipt as plain text, for Copy and for WhatsApp. Built only from what the API sends.
export function receiptText(payment) {
  const r = payment.receipt || {};
  const lines = [
    `Receipt no. ${payment.receipt_no}`,
    `${r.property_name || payment.property.name}, ${r.unit_label || payment.unit_label}`,
    `Received from ${r.tenant_name || payment.tenant.name}`,
  ];
  if (r.business_name) lines.push(r.business_name);
  if (r.gstin) lines.push(`GSTIN ${r.gstin}`);
  lines.push(`${kindLabel(payment.kind)}: ${formatPaise(payment.amount_paise)} on ${formatDay(payment.paid_on)} by ${methodLabel(payment.method)}`);
  if (payment.reference) lines.push(`Reference ${payment.reference}`);
  if (r.gst_paise > 0) lines.push(`Rent ${formatPaise(r.rent_base_paise)} and GST ${formatPaise(r.gst_paise)}`);
  if (r.advance_credit_paise > 0) lines.push(`Advance kept for later months: ${formatPaise(r.advance_credit_paise)}`);
  if (payment.status === 'reversed') lines.push('This payment was reversed.');
  lines.push('Thank you.');
  return lines.join('\n');
}

// A wa.me link. The owner sends it from their own WhatsApp. With a phone it opens that chat, without one the owner picks a chat.
export function whatsappUrl(phone, text) {
  const digits = String(phone || '').replace(/\D/g, '');
  const base = digits ? `https://wa.me/${digits}` : 'https://wa.me/';
  return `${base}?text=${encodeURIComponent(text)}`;
}

export function reminderText({ name, unit, amountPaise, dueDate, upi }) {
  const parts = [
    `Hello ${name}, this is a reminder that rent of ${formatPaise(amountPaise)} for ${unit} ${dueDate ? `was due on ${formatDay(dueDate)}` : 'is pending'}.`,
    'Please pay at your earliest.',
  ];
  if (upi) parts.push(`UPI: ${upi}`);
  parts.push('Thank you.');
  return parts.join(' ');
}
