'use strict';

const pool = require('../../db/pool');

// Building a upi:// payment link. Pure string work, integer paise only, no floats anywhere.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// 1 becomes "0.01", 9999 becomes "99.99", 10000000 becomes "100000.00".
function paiseToRupeesText(paise) {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError('paise must be a non negative integer');
  return `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`;
}

// The note shown in the UPI app. Short, plain letters and digits, nothing about the person: "Rent Dec 2026".
function noteFor(periodStart) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(periodStart || '');
  return m ? `Rent ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : 'Rent';
}

function encode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// upi://pay?pa=<vpa>&pn=<payee>&am=<rupees>&cu=INR&tn=<note>. The @ of the VPA is kept as it is (UPI apps expect it), everything else is
// URL encoded. am is left out when there is no amount to ask for.
function buildUpiUri({ vpa, payee, amountPaise, note }) {
  const parts = [`pa=${encode(vpa).replace(/%40/g, '@')}`, `pn=${encode(String(payee).slice(0, 60))}`];
  if (amountPaise && amountPaise > 0) parts.push(`am=${paiseToRupeesText(amountPaise)}`);
  parts.push('cu=INR');
  if (note) parts.push(`tn=${encode(String(note).slice(0, 40))}`);
  return `upi://pay?${parts.join('&')}`;
}

// Whose UPI id and name to use for a property: the property's own, else the account default. Null when the owner set none.
async function resolveUpi(ownerAccountId, propertyId, db = pool) {
  const [[row]] = await db.query(
    `SELECT pc.upi_vpa AS pc_vpa, pc.upi_payee_name AS pc_payee, a.default_upi_vpa AS a_vpa, a.payee_name AS a_payee, a.name AS a_name
       FROM \`property\` p
       JOIN \`owner_account\` a ON a.id = p.owner_account_id
       LEFT JOIN \`property_config\` pc ON pc.property_id = p.id AND pc.owner_account_id = p.owner_account_id
      WHERE p.id = ? AND p.owner_account_id = ? LIMIT 1`,
    [propertyId, ownerAccountId]
  );
  if (!row) return null;
  const vpa = row.pc_vpa || row.a_vpa || null;
  if (!vpa) return null;
  return { vpa, vpa_source: row.pc_vpa ? 'property' : 'account', payee: row.pc_payee || row.a_payee || row.a_name };
}

module.exports = { paiseToRupeesText, noteFor, buildUpiUri, resolveUpi };
