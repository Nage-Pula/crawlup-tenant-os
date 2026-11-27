'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const { UUID } = require('../../middleware/requestId');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { parseBody, queryEnum, queryUuid, queryDate, queryLimit, single } = require('./validate');
const { n, notFound, pathId, iso, rupees, unitLabel, today } = require('./common');
const ledger = require('./ledger');

const MAX_MULTIPLE = 12;

const PAYMENT_SELECT = `
  SELECT pay.*, ty.public_id AS tenancy_public_id,
         te.public_id AS tenant_public_id, te.name AS tenant_name, te.phone AS tenant_phone,
         p.public_id AS property_public_id, p.name AS property_name,
         r.name AS room_name, b.label AS bed_label,
         u.public_id AS recorded_by_public_id, u.name AS recorded_by_name
    FROM \`payment\` pay
    JOIN \`tenancy\` ty  ON ty.id = pay.tenancy_id AND ty.owner_account_id = pay.owner_account_id
    JOIN \`tenant\` te   ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
    JOIN \`property\` p  ON p.id = pay.property_id AND p.owner_account_id = pay.owner_account_id
    JOIN \`room\` r      ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
    LEFT JOIN \`bed\` b  ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id
    LEFT JOIN \`user\` u ON u.id = pay.recorded_by_user_id AND u.owner_account_id = pay.owner_account_id`;

function serializePayment(row) {
  return {
    public_id:   row.public_id,
    receipt_no:  n(row.receipt_no),
    kind:        row.kind,
    amount_paise: n(row.amount_paise),
    method:      row.method,
    reference:   row.reference || null,
    paid_on:     row.paid_on,
    status:      row.status,
    note:        row.note || null,
    tenancy_id:  row.tenancy_public_id,
    tenant:      { public_id: row.tenant_public_id, name: row.tenant_name, phone: row.tenant_phone },
    property:    { public_id: row.property_public_id, name: row.property_name },
    unit_label:  unitLabel(row.room_name, row.bed_label),
    recorded_by: row.recorded_by_public_id ? { public_id: row.recorded_by_public_id, name: row.recorded_by_name } : null,
    created_at:  iso(row.created_at),
  };
}

function snapshotOf(row) {
  const s = row.receipt_snapshot;
  if (s === null || s === undefined) return null;
  return typeof s === 'string' ? JSON.parse(s) : s;
}

// Everything a receipt prints that is not on the payment row. Frozen into receipt_snapshot when the payment is made.
async function receiptInfo(conn, ownerAccountId, t) {
  const [[row]] = await conn.query(
    `SELECT te.name AS tenant_name, te.business_name, te.gstin, p.name AS property_name, r.name AS room_name, b.label AS bed_label
       FROM \`tenancy\` ty
       JOIN \`tenant\` te  ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
       JOIN \`property\` p ON p.id = ty.property_id AND p.owner_account_id = ty.owner_account_id
       JOIN \`room\` r     ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
       LEFT JOIN \`bed\` b ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id
      WHERE ty.id = ? AND ty.owner_account_id = ? LIMIT 1`,
    [t.id, ownerAccountId]
  );
  return {
    tenant_name: row.tenant_name, business_name: row.business_name || null, gstin: row.gstin || null,
    property_name: row.property_name, unit_label: unitLabel(row.room_name, row.bed_label),
  };
}

// Inserts the payment row with its receipt number and snapshot, then its allocations. The caller holds the tenancy lock and the transaction.
async function insertPayment(conn, ownerAccountId, t, { kind, amount, method, reference, paidOn, note, userId, plan, info }) {
  const receiptNo = await ledger.nextReceiptNo(conn, ownerAccountId);
  const allocatedBase = plan.lines.reduce((s, l) => s + l.base_paise, 0);
  const allocatedGst = plan.lines.reduce((s, l) => s + l.gst_paise, 0);
  const snapshot = {
    receipt_no: receiptNo, kind, amount_paise: amount, method, paid_on: paidOn,
    property_name: info.property_name, unit_label: info.unit_label,
    tenant_name: info.tenant_name, business_name: info.business_name, gstin: info.gstin,
    rent_base_paise: allocatedBase, gst_paise: allocatedGst, advance_credit_paise: kind === 'rent' ? plan.credit : 0,
    lines: plan.lines.map((l) => ({ description: l.charge.description, period_start: l.charge.period_start, amount_paise: l.amount_paise, base_paise: l.base_paise, gst_paise: l.gst_paise })),
  };
  const publicId = newPublicId();
  const [res] = await conn.query(
    `INSERT INTO \`payment\`
       (\`public_id\`, \`owner_account_id\`, \`tenancy_id\`, \`property_id\`, \`kind\`, \`amount_paise\`, \`method\`, \`reference\`, \`paid_on\`,
        \`receipt_no\`, \`receipt_snapshot\`, \`note\`, \`status\`, \`recorded_by_user_id\`)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', ?)`,
    [publicId, ownerAccountId, t.id, t.property_id, kind, amount, method, reference || null, paidOn, receiptNo, JSON.stringify(snapshot), note || null, userId || null]
  );
  await ledger.writePlan(conn, ownerAccountId, res.insertId, plan);
  return { id: res.insertId, public_id: publicId, receipt_no: receiptNo };
}

async function loadPayment(db, ownerAccountId, internalId) {
  const [[row]] = await db.query(`${PAYMENT_SELECT} WHERE pay.id = ? AND pay.owner_account_id = ? LIMIT 1`, [internalId, ownerAccountId]);
  return row;
}

// The work of recording one payment, inside a transaction the caller already holds, with the tenancy row already locked (t).
// Used by POST /tenancies/:id/payments and by the approval of a payment submission (Brick P1), so both make exactly the same payment:
// the typo guard, the oldest charge first allocation, advance credit, the receipt number and the strict audit row.
async function recordPaymentInTx(conn, ownerAccountId, t, data, paidOn, ctx) {
  let plan = { lines: [], allocated: 0, credit: 0 };
  if (data.kind === 'rent') {
    if (!data.confirm_large && data.amount_paise > MAX_MULTIPLE * n(t.rent_paise)) throw propError(400, 'amount looks too high');
    if (t.status === 'ended') {
      const owed = (await ledger.outstandingCharges(conn, ownerAccountId, t.id)).reduce((s, c) => s + c.outstanding, 0);
      if (data.amount_paise > owed) throw propError(409, `this tenancy has ended, a payment can only settle what is still owed (${owed} paise)`);
    }
    plan = await ledger.planAllocation(conn, ownerAccountId, t.id, data.amount_paise);
  } else {
    if (t.status === 'ended') throw propError(409, 'this tenancy has ended, a deposit can no longer be taken');
    const dep = await ledger.depositState(conn, ownerAccountId, t.id);
    // With a deposit agreed, the cap is that amount. With none agreed a deposit is still welcome, capped at 12 months of rent.
    const cap = n(t.deposit_expected_paise) > 0 ? n(t.deposit_expected_paise) : MAX_MULTIPLE * n(t.rent_paise);
    if (!data.confirm_large && dep.paid_paise + data.amount_paise > cap) throw propError(400, 'amount looks too high');
  }

  const info = await receiptInfo(conn, ownerAccountId, t);
  const row = await insertPayment(conn, ownerAccountId, t, {
    kind: data.kind, amount: data.amount_paise, method: data.method, reference: data.reference, paidOn, note: data.note,
    userId: ctx.actorUserId, plan, info,
  });
  await audit.recordStrict(ctx, {
    action: ACTIONS.RENT_PAYMENT_RECORDED, entityType: 'payment', entityPublicId: row.public_id, propertyPublicId: t.property_public_id,
    summary: `Recorded ${data.kind} payment of ${rupees(data.amount_paise)} from ${audit.quote(info.tenant_name)} (receipt ${row.receipt_no})`,
    changes: {
      kind: { from: null, to: data.kind }, amount_paise: { from: null, to: data.amount_paise }, method: { from: null, to: data.method },
      paid_on: { from: null, to: paidOn }, receipt_no: { from: null, to: row.receipt_no }, reference: { from: null, to: data.reference || null },
    },
  }, conn);

  const credit = (await ledger.creditPool(conn, ownerAccountId, t.id)).total;
  const saved = await loadPayment(conn, ownerAccountId, row.id);
  return {
    payment: serializePayment(saved),
    allocated_paise: plan.allocated,
    credit_added_paise: data.kind === 'rent' ? plan.credit : 0,
    credit_balance_paise: credit,
    row,
  };
}

// POST /tenancies/:id/payments
async function recordPayment(ownerAccountId, tenancyPublicId, body, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const data = parseBody('payment', 'create', body);
  const todayDate = today();
  const paidOn = data.paid_on || todayDate;
  if (paidOn > todayDate) throw propError(400, 'paid_on can not be in the future');
  if (paidOn < '2000-01-01') throw propError(400, 'paid_on is too far in the past');

  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    const { row: _row, ...result } = await recordPaymentInTx(conn, ownerAccountId, t, data, paidOn, ctx);
    return result;
  });
}

async function listPayments(ownerAccountId, query) {
  const propertyId = queryUuid(query.property_id, 'property_id');
  const tenancyId = queryUuid(query.tenancy_id, 'tenancy_id');
  const kind = queryEnum(query.kind, 'kind', ['rent', 'deposit', 'deposit_refund', 'rent_refund']);
  const status = queryEnum(query.status, 'status', ['recorded', 'reversed']);
  const from = queryDate(query.from, 'from');
  const to = queryDate(query.to, 'to');
  const limit = queryLimit(query.limit);
  const before = single(query.before, 'before');

  const where = ['pay.`owner_account_id` = ?'];
  const params = [ownerAccountId];
  if (propertyId) {
    const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [propertyId, ownerAccountId]);
    if (!p) throw notFound('property');
    where.push('pay.`property_id` = ?'); params.push(p.id);
  }
  if (tenancyId) {
    const [[ty]] = await pool.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [tenancyId, ownerAccountId]);
    if (!ty) throw notFound('tenancy');
    where.push('pay.`tenancy_id` = ?'); params.push(ty.id);
  }
  if (kind) { where.push('pay.`kind` = ?'); params.push(kind); }
  if (status) { where.push('pay.`status` = ?'); params.push(status); }
  if (from) { where.push('pay.`paid_on` >= ?'); params.push(from); }
  if (to) { where.push('pay.`paid_on` <= ?'); params.push(to); }
  if (before !== undefined && before !== '') {
    if (!UUID.test(before)) throw propError(400, 'before is not a valid cursor');
    const [[cursor]] = await pool.query('SELECT `id` FROM `payment` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [before.toLowerCase(), ownerAccountId]);
    if (!cursor) throw propError(400, 'before is not a valid cursor');
    where.push('pay.`id` < ?'); params.push(cursor.id);
  }
  const [rows] = await pool.query(`${PAYMENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY pay.\`id\` DESC LIMIT ?`, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  return { payments: page.map(serializePayment), next_cursor: rows.length > limit ? page[page.length - 1].public_id : null };
}

// GET /payments/:id: the payment, the frozen receipt data, what it was applied to, and the reversal if there is one.
async function getPayment(ownerAccountId, paymentPublicId) {
  const publicId = pathId(paymentPublicId, 'payment');
  const [[row]] = await pool.query(`${PAYMENT_SELECT} WHERE pay.public_id = ? AND pay.owner_account_id = ? LIMIT 1`, [publicId, ownerAccountId]);
  if (!row) throw notFound('payment');
  const [allocs] = await pool.query(
    `SELECT a.amount_paise, a.base_paise, a.gst_paise, c.public_id AS charge_public_id, c.kind, c.description, c.period_start, c.due_date
       FROM \`payment_allocation\` a JOIN \`rent_charge\` c ON c.id = a.charge_id AND c.owner_account_id = a.owner_account_id
      WHERE a.payment_id = ? AND a.owner_account_id = ? ORDER BY c.period_start, c.id`,
    [row.id, ownerAccountId]
  );
  const [[rev]] = await pool.query(
    `SELECT r.reason, r.reversed_at, u.public_id AS user_public_id, u.name AS user_name
       FROM \`payment_reversal\` r LEFT JOIN \`user\` u ON u.id = r.reversed_by_user_id AND u.owner_account_id = r.owner_account_id
      WHERE r.payment_id = ? AND r.owner_account_id = ? LIMIT 1`,
    [row.id, ownerAccountId]
  );
  return {
    payment: {
      ...serializePayment(row),
      receipt: snapshotOf(row),
      allocations: allocs.map((a) => ({
        charge_id: a.charge_public_id, kind: a.kind, description: a.description, period_start: a.period_start, due_date: a.due_date,
        amount_paise: n(a.amount_paise), base_paise: n(a.base_paise), gst_paise: n(a.gst_paise),
      })),
      reversal: rev ? { reason: rev.reason, reversed_at: iso(rev.reversed_at), reversed_by: rev.user_public_id ? { public_id: rev.user_public_id, name: rev.user_name } : null } : null,
    },
  };
}

// POST /payments/:id/reverse (owner only). The payment stays on the books, marked reversed, with its reason. Its allocations are
// taken off the charges (kept in the reversal row), so those charges are unpaid again, and credit is recomputed and re-applied.
async function reversePayment(ownerAccountId, paymentPublicId, body, ctx) {
  const publicId = pathId(paymentPublicId, 'payment');
  const data = parseBody('reverse', 'create', body);
  const [[found]] = await pool.query('SELECT `id`, `tenancy_id` FROM `payment` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!found) throw notFound('payment');

  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'id', found.tenancy_id);
    if (!t) throw notFound('payment');
    const [[pay]] = await conn.query('SELECT * FROM `payment` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [found.id, ownerAccountId]);
    if (!pay) throw notFound('payment');
    if (pay.status === 'reversed') throw propError(409, 'this payment has already been reversed');

    const amount = n(pay.amount_paise);
    const [allocs] = await conn.query(
      `SELECT a.id, a.amount_paise, a.base_paise, a.gst_paise, c.public_id AS charge_public_id, c.period_start
         FROM \`payment_allocation\` a JOIN \`rent_charge\` c ON c.id = a.charge_id AND c.owner_account_id = a.owner_account_id
        WHERE a.payment_id = ? AND a.owner_account_id = ?`,
      [pay.id, ownerAccountId]
    );
    const allocated = allocs.reduce((s, a) => s + n(a.amount_paise), 0);

    if (pay.kind === 'rent') {
      const credit = (await ledger.creditPool(conn, ownerAccountId, t.id)).total;
      if (credit - (amount - allocated) < 0) {
        throw propError(409, 'part of this payment was paid out as an advance refund, reverse the refund first');
      }
    } else if (pay.kind === 'deposit') {
      const dep = await ledger.depositState(conn, ownerAccountId, t.id);
      if (dep.held_paise - amount < 0) throw propError(409, `reversing this deposit would leave a negative deposit held (held ${dep.held_paise} paise, payment ${amount} paise)`);
    }

    await conn.query('DELETE FROM `payment_allocation` WHERE `payment_id` = ? AND `owner_account_id` = ?', [pay.id, ownerAccountId]);
    await conn.query(
      'INSERT INTO `payment_reversal` (`owner_account_id`, `payment_id`, `reason`, `reversed_by_user_id`, `reversed_at`, `removed_allocations`) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), ?)',
      [ownerAccountId, pay.id, data.reason, ctx.actorUserId || null,
        JSON.stringify(allocs.map((a) => ({ charge_id: a.charge_public_id, period_start: a.period_start, amount_paise: n(a.amount_paise), base_paise: n(a.base_paise), gst_paise: n(a.gst_paise) })))]
    );
    await conn.query("UPDATE `payment` SET `status` = 'reversed' WHERE `id` = ? AND `owner_account_id` = ?", [pay.id, ownerAccountId]);
    await ledger.settleCredit(conn, ownerAccountId, t.id);

    await audit.recordStrict(ctx, {
      action: ACTIONS.RENT_PAYMENT_REVERSED, entityType: 'payment', entityPublicId: pay.public_id, propertyPublicId: t.property_public_id,
      summary: `Reversed ${pay.kind} payment of ${rupees(amount)} (receipt ${n(pay.receipt_no)}): ${data.reason}`.slice(0, 250),
      changes: { status: { from: 'recorded', to: 'reversed' }, amount_paise: { from: amount, to: amount }, reference: { from: pay.reference || null, to: pay.reference || null } },
    }, conn);

    const saved = await loadPayment(conn, ownerAccountId, pay.id);
    return { payment: serializePayment(saved), credit_balance_paise: (await ledger.creditPool(conn, ownerAccountId, t.id)).total };
  });
}

module.exports = { recordPayment, recordPaymentInTx, listPayments, getPayment, reversePayment, insertPayment, receiptInfo, serializePayment, PAYMENT_SELECT };
