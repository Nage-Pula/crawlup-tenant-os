'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { UUID } = require('../../middleware/requestId');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const ledger = require('../tenancy/ledger');
const payments = require('../tenancy/payments.service');
const { n, notFound, pathId, iso, rupees, unitLabel, dueTotals, emptyDue, today } = require('../tenancy/common');
const { queryEnum, queryUuid, queryLimit, single } = require('../tenancy/validate');
const { istDateOf } = require('../../utils/ist');
const { getStorage } = require('../../storage');
const { sendPaymentReceiptConfirmation } = require('../auth/whatsapp.sender');

const STATUSES = ['pending_verification', 'verified', 'rejected'];
const CONTENT_TYPE = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

const SELECT = `
  SELECT s.*, ty.public_id AS tenancy_public_id, ty.rent_paise AS tenancy_rent_paise, ty.status AS tenancy_status,
         te.public_id AS tenant_public_id, te.name AS tenant_name,
         p.public_id AS property_public_id, p.name AS property_name,
         r.name AS room_name, b.label AS bed_label,
         pay.public_id AS payment_public_id, pay.receipt_no AS payment_receipt_no
    FROM \`payment_submission\` s
    JOIN \`tenancy\` ty  ON ty.id = s.tenancy_id AND ty.owner_account_id = s.owner_account_id
    JOIN \`tenant\` te   ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
    JOIN \`property\` p  ON p.id = s.property_id AND p.owner_account_id = s.owner_account_id
    JOIN \`room\` r      ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
    LEFT JOIN \`bed\` b  ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id
    LEFT JOIN \`payment\` pay ON pay.id = s.payment_id AND pay.owner_account_id = s.owner_account_id`;

function serialize(row, due) {
  return {
    public_id:      row.public_id,
    status:         row.status,
    channel:        row.channel,
    utr_number:     row.utr_number,
    amount_paise:   n(row.amount_paise),
    has_screenshot: Boolean(row.screenshot_key),
    submitted_at:   iso(row.submitted_at),
    decided_at:     row.decided_at ? iso(row.decided_at) : null,
    decided_via:    row.decided_via || null,
    reject_reason:  row.reject_reason || null,
    tenant:         { public_id: row.tenant_public_id, name: row.tenant_name },
    tenancy:        { public_id: row.tenancy_public_id, rent_paise: n(row.tenancy_rent_paise), status: row.tenancy_status, outstanding_paise: due ? due.overdue_paise + due.pending_paise : 0 },
    property:       { public_id: row.property_public_id, name: row.property_name },
    unit_label:     unitLabel(row.room_name, row.bed_label),
    payment:        row.payment_public_id ? { public_id: row.payment_public_id, receipt_no: n(row.payment_receipt_no) } : null,
  };
}

async function propertyScope(ownerAccountId, propertyPublicId) {
  if (!propertyPublicId) return null;
  const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyPublicId, ownerAccountId]);
  if (!p) throw notFound('property');
  return p.id;
}

// GET /payment-submissions?status=&property_id=&limit=&before=. Newest first. Default status pending_verification.
async function listSubmissions(ownerAccountId, query) {
  const status = queryEnum(query.status, 'status', STATUSES) || 'pending_verification';
  const propertyId = await propertyScope(ownerAccountId, queryUuid(query.property_id, 'property_id'));
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');
  const where = ['s.`owner_account_id` = ?', 's.`status` = ?'];
  const params = [ownerAccountId, status];
  if (propertyId) { where.push('s.`property_id` = ?'); params.push(propertyId); }
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[cursor]] = await pool.query('SELECT `id` FROM `payment_submission` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), ownerAccountId]);
    if (!cursor) throw propError(400, 'before is not a valid cursor');
    where.push('s.`id` < ?'); params.push(cursor.id);
  }
  const [rows] = await pool.query(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY s.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  const dues = await dueTotals(ownerAccountId, [...new Set(page.map((r) => r.tenancy_id))], today());
  return {
    submissions: page.map((r) => serialize(r, dues.get(r.tenancy_id) || emptyDue())),
    next_cursor: rows.length > limit ? page[page.length - 1].public_id : null,
  };
}

// GET /payment-submissions/count?property_id=: how many wait for a decision (the badge).
async function countPending(ownerAccountId, query) {
  const propertyId = await propertyScope(ownerAccountId, queryUuid(query.property_id, 'property_id'));
  const [[row]] = await pool.query(
    `SELECT COUNT(*) AS cnt FROM \`payment_submission\` WHERE \`owner_account_id\` = ? AND \`status\` = 'pending_verification'${propertyId ? ' AND `property_id` = ?' : ''}`,
    propertyId ? [ownerAccountId, propertyId] : [ownerAccountId]
  );
  return { count: n(row.cnt) };
}

async function findRow(ownerAccountId, publicId, db = pool, lock = false) {
  const [[row]] = await db.query(`${SELECT} WHERE s.\`public_id\` = ? AND s.\`owner_account_id\` = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`, [publicId, ownerAccountId]);
  return row || null;
}

async function getSubmission(ownerAccountId, submissionPublicId) {
  const row = await findRow(ownerAccountId, pathId(submissionPublicId, 'submission'));
  if (!row) throw notFound('submission');
  const due = (await dueTotals(ownerAccountId, [row.tenancy_id], today())).get(row.tenancy_id) || emptyDue();
  return { submission: serialize(row, due) };
}

// GET /payment-submissions/:id/screenshot. Streams the file through the login, only for the account that owns it.
async function openScreenshot(ownerAccountId, submissionPublicId) {
  const row = await findRow(ownerAccountId, pathId(submissionPublicId, 'submission'));
  // The same 404 as an unknown submission, so a picture that is not there (or not yours) says nothing more.
  if (!row || !row.screenshot_key) throw notFound('submission');
  const stream = await getStorage().openReadStream(row.screenshot_key);
  if (!stream) throw notFound('submission');
  return { stream, contentType: CONTENT_TYPE[row.screenshot_key.split('.').pop()] || 'application/octet-stream' };
}

function parseDecision(body, rules, required) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const key of Object.keys(body)) {
    if (!Object.prototype.hasOwnProperty.call(rules, key)) throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
  }
  const out = {};
  for (const name of required) if (body[name] === undefined) rules[name](undefined, name);
  for (const [k, v] of Object.entries(body)) if (v !== undefined) out[k] = rules[k](v, k);
  return out;
}

const APPROVE_RULES = {
  amount_paise: (v, name) => {
    if (!Number.isSafeInteger(v) || v < 1) throw propError(400, `${name} must be an integer number of paise above 0`);
    return v;
  },
  confirm_large: (v, name) => {
    if (typeof v !== 'boolean') throw propError(400, `${name} must be true or false`);
    return v;
  },
  note: (v, name) => {
    if (v === null) return null;
    if (typeof v !== 'string') throw propError(400, `${name} must be a string`);
    const out = v.trim();
    if (out.length > 255) throw propError(400, `${name} must be at most 255 characters`);
    return out || null;
  },
};

const REJECT_RULES = {
  reason: (v, name) => {
    if (typeof v !== 'string') throw propError(400, `${name} is required, 3 to 200 characters`);
    const out = v.trim();
    if (out.length < 3 || out.length > 200) throw propError(400, `${name} is required, 3 to 200 characters`);
    return out;
  },
};

// POST /payment-submissions/:id/approve. One transaction: the submission row is locked, it must still be pending (a second approve
// is a 409), and the payment is made by the same code as a payment typed in by hand (method upi, reference = the UTR, paid on the
// IST day of the submission): oldest charge first, the rest as advance credit, the next receipt number, the typo guard. If anything
// fails the submission stays pending and nothing is written.
async function approve(ownerAccountId, submissionPublicId, body, ctx) {
  const publicId = pathId(submissionPublicId, 'submission');
  const data = parseDecision(body, APPROVE_RULES, []);
  let receipt = null;
  const result = await withTransaction(async (conn) => {
    const sub = await findRow(ownerAccountId, publicId, conn, true);
    if (!sub) throw notFound('submission');
    if (sub.status !== 'pending_verification') throw propError(409, 'this payment has already been decided');
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'id', sub.tenancy_id);
    if (!t) throw notFound('submission');

    const amount = data.amount_paise !== undefined ? data.amount_paise : n(sub.amount_paise);
    let paidOn = istDateOf(sub.submitted_at);
    if (paidOn > today()) paidOn = today();
    const made = await payments.recordPaymentInTx(conn, ownerAccountId, t, {
      kind: 'rent', amount_paise: amount, method: 'upi', reference: sub.utr_number, note: data.note || null, confirm_large: data.confirm_large === true,
    }, paidOn, ctx);

    await conn.query(
      "UPDATE `payment_submission` SET `status` = 'verified', `decided_at` = UTC_TIMESTAMP(), `decided_by_user_id` = ?, `decided_via` = 'web', `payment_id` = ? WHERE `id` = ? AND `owner_account_id` = ?",
      [ctx.actorUserId || null, made.row.id, sub.id, ownerAccountId]
    );
    await audit.recordStrict(ctx, {
      action: ACTIONS.PAYMENT_SUBMISSION_APPROVE, entityType: 'payment_submission', entityPublicId: publicId, propertyPublicId: sub.property_public_id,
      summary: `Approved a payment claim of ${rupees(n(sub.amount_paise))} from ${audit.quote(sub.tenant_name)} as ${rupees(amount)} (UTR ending ${sub.utr_number.slice(-4)}, receipt ${made.row.receipt_no})`,
      changes: { status: { from: 'pending_verification', to: 'verified' }, amount_paise: { from: n(sub.amount_paise), to: amount } },
    }, conn);

    const saved = await findRow(ownerAccountId, publicId, conn);
    const due = (await dueTotals(ownerAccountId, [sub.tenancy_id], today(), conn)).get(sub.tenancy_id) || emptyDue();
    receipt = { tenantId: sub.tenancy_id, tenantName: sub.tenant_name, amountFormatted: rupees(amount), utrNumber: sub.utr_number, propertyName: sub.property_name, receiptNumber: String(made.row.receipt_no) };
    return {
      submission: serialize(saved, due),
      payment: made.payment,
      allocated_paise: made.allocated_paise,
      credit_added_paise: made.credit_added_paise,
      credit_balance_paise: made.credit_balance_paise,
    };
  });
  notifyReceipt(ownerAccountId, receipt, ctx);
  return result;
}

// After the commit, fire and forget: a WhatsApp problem never fails or delays the approval (failures are logged to system_event_log).
function notifyReceipt(ownerAccountId, r, ctx) {
  if (!r) return;
  pool.query('SELECT te.phone FROM `tenancy` ty JOIN `tenant` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id WHERE ty.id = ? AND ty.owner_account_id = ?', [r.tenantId, ownerAccountId])
    .then(([[row]]) => (row && row.phone ? sendPaymentReceiptConfirmation(row.phone, r, { ownerAccountId, requestId: ctx && ctx.requestId }) : null))
    .catch((err) => console.warn(`receipt whatsapp failed name=${err && err.name}`));
}

// POST /payment-submissions/:id/reject { reason }. The UTR is free again for a correct retry.
async function reject(ownerAccountId, submissionPublicId, body, ctx) {
  const publicId = pathId(submissionPublicId, 'submission');
  const data = parseDecision(body, REJECT_RULES, ['reason']);
  return withTransaction(async (conn) => {
    const sub = await findRow(ownerAccountId, publicId, conn, true);
    if (!sub) throw notFound('submission');
    if (sub.status !== 'pending_verification') throw propError(409, 'this payment has already been decided');
    await conn.query(
      "UPDATE `payment_submission` SET `status` = 'rejected', `decided_at` = UTC_TIMESTAMP(), `decided_by_user_id` = ?, `decided_via` = 'web', `reject_reason` = ? WHERE `id` = ? AND `owner_account_id` = ?",
      [ctx.actorUserId || null, data.reason, sub.id, ownerAccountId]
    );
    await audit.recordStrict(ctx, {
      action: ACTIONS.PAYMENT_SUBMISSION_REJECT, entityType: 'payment_submission', entityPublicId: publicId, propertyPublicId: sub.property_public_id,
      summary: `Rejected a payment claim of ${rupees(n(sub.amount_paise))} from ${audit.quote(sub.tenant_name)} (UTR ending ${sub.utr_number.slice(-4)}): ${data.reason}`.slice(0, 250),
      changes: { status: { from: 'pending_verification', to: 'rejected' } },
    }, conn);
    const saved = await findRow(ownerAccountId, publicId, conn);
    return { submission: serialize(saved, emptyDue()) };
  });
}

module.exports = { listSubmissions, countPending, getSubmission, openScreenshot, approve, reject, serialize, SELECT, CONTENT_TYPE };
