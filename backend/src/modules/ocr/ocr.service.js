'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { UUID } = require('../../middleware/requestId');
const { sniffFile } = require('../../utils/fileSniff');
const { dueTotals, today, notFound } = require('../tenancy/common');
const client = require('./ocrClient');
const { maskIds, last4 } = require('./mask');

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 100000;
const ID_TYPES = { aadhaar: 'aadhaar', pan: 'pan', driving_licence: 'driving_licence' };

// OCR only prefills. Nothing here creates a payment, a tenant or a bill. The user confirms every value.

function bodyField(body) {
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

// An optional id in the body: absent is fine, anything else must be a UUID ("<field> is invalid") and one of this account's ("not found").
function optionalId(body, field) {
  const v = bodyField(body)[field];
  if (v === undefined) return null;
  if (typeof v !== 'string' || !UUID.test(v)) throw propError(400, `${field} is invalid`);
  return v.toLowerCase();
}

function checkFile(file, { allowPdf }) {
  if (!file) throw propError(400, 'a file is required (send it as "file")');
  const kind = sniffFile(file.buffer, { allowPdf });
  if (!kind) throw propError(400, allowPdf ? 'the file must be a jpeg, png or webp picture, or a PDF' : 'the file must be a jpeg, png or webp picture');
  if (kind !== 'pdf' && file.size > MAX_IMAGE_BYTES) throw propError(413, 'the picture is too large (5 MB at most)');
}

const unavailable = (extra = {}) => ({ ocr_available: false, ...extra });
const num = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);
const str = (v, max) => (typeof v === 'string' && v.trim() ? maskIds(v.trim()).slice(0, max) : null);
const ymd = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const conf = (c) => {
  if (!c || typeof c !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(c)) if (typeof v === 'number' && v >= 0 && v <= 1) out[k] = v;
  return out;
};

async function ownedTenancy(owner, publicId, db = pool) {
  const [[row]] = await db.query(
    'SELECT t.`id`, t.`rent_paise`, t.`status`, p.`public_id` AS property_public_id FROM `tenancy` t JOIN `property` p ON p.`id` = t.`property_id` AND p.`owner_account_id` = t.`owner_account_id` WHERE t.`public_id` = ? AND t.`owner_account_id` = ? LIMIT 1',
    [publicId, owner]
  );
  if (!row) throw notFound('tenancy');
  return row;
}

// POST /ocr/scan-payment (multipart "file", optional tenancy_id)
async function scanPayment(owner, body, file) {
  const tenancyPublic = optionalId(body, 'tenancy_id');
  const tenancy = tenancyPublic ? await ownedTenancy(owner, tenancyPublic) : null;
  checkFile(file, { allowPdf: false });
  const r = await client.scan('payment', file);
  if (!r.available) return unavailable();
  const d = r.data;
  const utr = typeof d.utr_number === 'string' && /^\d{12}$/.test(d.utr_number) ? d.utr_number : null;
  const amount = num(d.extracted_amount_paise);

  // The same UTR already claimed (pending or verified) or already the reference of a payment that stands, in this account only.
  let duplicate = false;
  if (utr) {
    const [[s]] = await pool.query("SELECT 1 AS x FROM `payment_submission` WHERE `owner_account_id` = ? AND `utr_number` = ? AND `status` <> 'rejected' LIMIT 1", [owner, utr]);
    const [[p]] = await pool.query("SELECT 1 AS x FROM `payment` WHERE `owner_account_id` = ? AND `reference` = ? AND `status` = 'recorded' LIMIT 1", [owner, utr]);
    duplicate = Boolean(s || p);
  }

  // The amount is scored against what is owed now (overdue plus due), or the monthly rent when nothing is owed. Nobody is told it is right: a badge.
  let expected = null;
  if (tenancy) {
    const due = (await dueTotals(owner, [tenancy.id], today())).get(tenancy.id);
    const owed = due ? Number(due.overdue_paise) + Number(due.pending_paise) : 0;
    expected = owed > 0 ? owed : Number(tenancy.rent_paise);
  }
  let amountMatch = 'unknown';
  if (amount && expected) amountMatch = amount === expected ? 'match' : 'mismatch';
  return {
    ocr_available: true,
    utr_number: utr,
    amount_paise: amount,
    status_detected: ['success', 'failed', 'pending', 'unknown'].includes(d.status_detected) ? d.status_detected : 'unknown',
    confidence: conf(d.confidence),
    duplicate,
    amount_match: amountMatch,
    expected_amount_paise: expected,
  };
}

// POST /ocr/scan-id (multipart "file"). Stores nothing. Only the last 4 and the name leave this function.
async function scanId(owner, body, file) {
  checkFile(file, { allowPdf: false });
  const r = await client.scan('id-card', file);
  if (!r.available) return unavailable();
  const d = r.data;
  return {
    ocr_available: true,
    id_proof_type: ID_TYPES[d.id_type] || null,
    id_proof_last4: last4(d.id_last4),
    full_name: str(d.full_name, 120),
    confidence: conf(d.confidence),
  };
}

// POST /ocr/scan-bill (multipart "file" image or PDF, optional utility_account_id). Creating the bill is the existing E1 create.
async function scanBill(owner, body, file) {
  const accountPublic = optionalId(body, 'utility_account_id');
  if (accountPublic) {
    const [[a]] = await pool.query('SELECT `id` FROM `utility_account` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [accountPublic, owner]);
    if (!a) throw notFound('utility account');
  }
  checkFile(file, { allowPdf: true });
  const r = await client.scan('bill', file);
  if (!r.available) return unavailable();
  const d = r.data;
  const due = ymd(d.due_date);
  return {
    ocr_available: true,
    amount_paise: num(d.amount_paise),
    due_date: due,
    period_ym: due ? due.slice(0, 7) : null,
    units: Number.isSafeInteger(d.units) && d.units >= 0 ? d.units : null,
    consumer_no: str(d.consumer_no, 40),
    biller_guess: str(d.biller_guess, 60),
    confidence: conf(d.confidence),
  };
}

// POST /ocr/scan-document (multipart "file" image or PDF, tenancy_id). Saves the masked text on the tenancy.
async function scanDocument(owner, body, file, ctx) {
  const tenancyPublic = optionalId(body, 'tenancy_id');
  if (!tenancyPublic) throw propError(400, 'tenancy_id is required');
  const tenancy = await ownedTenancy(owner, tenancyPublic);
  checkFile(file, { allowPdf: true });
  const r = await client.scan('document', file);
  if (!r.available) return unavailable();
  const raw = typeof r.data.text === 'string' ? r.data.text : '';
  // Masked again here, whatever the service did, before anything is saved.
  const text = maskIds(raw).replace(/\u0000/g, '').slice(0, MAX_TEXT_CHARS);
  if (!text.trim()) return { ocr_available: true, saved: false, preview: '', characters: 0, confidence: conf(r.data.confidence) };
  await withTransaction(async (conn) => {
    const [[before]] = await conn.query('SELECT `agreement_text` IS NOT NULL AS had FROM `tenancy` WHERE `id` = ? AND `owner_account_id` = ? FOR UPDATE', [tenancy.id, owner]);
    await conn.query('UPDATE `tenancy` SET `agreement_text` = ?, `agreement_text_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [text, tenancy.id, owner]);
    await audit.recordStrict(ctx, {
      action: ACTIONS.TENANCY_DOCUMENT_TEXT, entityType: 'tenancy', entityPublicId: tenancyPublic, propertyPublicId: tenancy.property_public_id,
      summary: `${before && Number(before.had) ? 'Replaced' : 'Saved'} the text of an uploaded agreement (${text.length} characters)`,
      changes: { agreement_text_chars: { from: null, to: text.length } },
    }, conn);
  });
  return { ocr_available: true, saved: true, preview: text.slice(0, 300), characters: text.length, confidence: conf(r.data.confidence) };
}

// GET /tenancies/:id/document-text
async function getDocumentText(owner, tenancyPublicId) {
  if (typeof tenancyPublicId !== 'string' || !UUID.test(tenancyPublicId)) throw notFound('tenancy');
  const [[row]] = await pool.query('SELECT `agreement_text`, `agreement_text_at` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [tenancyPublicId.toLowerCase(), owner]);
  if (!row) throw notFound('tenancy');
  return { text: row.agreement_text || null, saved_at: row.agreement_text_at ? new Date(row.agreement_text_at).toISOString() : null };
}

async function status() {
  return { ocr_available: await client.health() };
}

module.exports = { scanPayment, scanId, scanBill, scanDocument, getDocumentText, status };
