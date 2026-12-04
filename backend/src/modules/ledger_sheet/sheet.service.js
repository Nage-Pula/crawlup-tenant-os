'use strict';

// The Master Sheet: one property, one month, one row per unit (tenancy), one cell per active charge head.
//
// It is a view over the real ledger (rent_charge + payment_allocation), not a second ledger. Every cell is the sum of the charges that belong to
// a head, its paid part is the sum of the allocations on those charges, so a partial payment, advance credit, a reversal or a move out shows up
// here exactly as it is on the tenant's page. The Paid pill records a normal rent payment (with a receipt) that is allocated to that column only.
//
// How a charge finds its column:
//   kind rent                  the head with code "rent"
//   kind extra                 tenancy_extra.charge_head_id, else the head whose label or code equals the extra's name (older extras from the rate card)
//   kind utility               the head whose code is the utility type (electricity, water, gas)
//   kind opening               "Prev pending" (money owed from before the app)
//   anything else of the month the extra column "Other", shown only when it has an amount, so the row total always adds up
// Charges of earlier months that are still unpaid are "Prev pending".
// unit_monthly_charge_item is rebuilt from this on every read and every write (syncItems): it keeps the itemised amount, is_paid and paid_at per
// unit, month and head for reports, and is never read back as the source of money.

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const ist = require('../../utils/ist');
const { gstOn, allocationSplit } = require('../../utils/rentMath');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { PAYMENT_METHODS } = require('../tenancy/validate');
const { n, notFound, pathId, rupees, unitLabel, today } = require('../tenancy/common');
const ledger = require('../tenancy/ledger');
const payments = require('../tenancy/payments.service');
const heads = require('./heads.service');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NOTE_PREFIX = 'Master sheet';
const MAX_TREND = 12;

function cleanMonth(value) {
  const month = value === undefined || value === null || value === '' ? today().slice(0, 7) : value;
  if (typeof month !== 'string' || !MONTH.test(month)) throw propError(400, 'month must look like 2026-04');
  if (month > ist.addMonths(ist.monthStart(today()), 1).slice(0, 7)) throw propError(400, 'month is too far in the future');
  return month;
}

// Every charge of the given tenancies that starts on or before upTo, with what it belongs to and what is paid.
async function loadCharges(db, owner, tenancyIds, upTo) {
  if (tenancyIds.length === 0) return [];
  const [rows] = await db.query(
    `SELECT c.id, c.tenancy_id, c.kind, c.extra_id, c.period_start, c.due_date, c.amount_paise, c.gst_paise, c.description,
            x.charge_head_id AS x_head_id, x.name AS x_name, ua.utility_type,
            CAST(COALESCE((SELECT SUM(a.amount_paise) FROM payment_allocation a WHERE a.charge_id = c.id), 0) AS SIGNED) AS paid,
            (SELECT MAX(p.paid_on) FROM payment_allocation a JOIN payment p ON p.id = a.payment_id WHERE a.charge_id = c.id) AS last_paid_on
       FROM \`rent_charge\` c
       LEFT JOIN \`tenancy_extra\` x ON x.id = c.extra_id AND x.owner_account_id = c.owner_account_id
       LEFT JOIN \`utility_bill\` ub ON ub.id = c.utility_bill_id AND ub.owner_account_id = c.owner_account_id
       LEFT JOIN \`utility_account\` ua ON ua.id = ub.utility_account_id AND ua.owner_account_id = ub.owner_account_id
      WHERE c.owner_account_id = ? AND c.tenancy_id IN (${tenancyIds.map(() => '?').join(',')}) AND c.period_start <= ?`,
    [owner, ...tenancyIds, upTo]
  );
  return rows.map((r) => ({ ...r, amount_paise: n(r.amount_paise), gst_paise: n(r.gst_paise), paid: n(r.paid), outstanding: n(r.amount_paise) - n(r.paid) }));
}

function makeClassifier(headRows) {
  const byId = new Map(headRows.map((h) => [h.id, h]));
  const byCode = new Map(headRows.map((h) => [h.code, h]));
  const byLabel = new Map(headRows.map((h) => [h.label.toLowerCase(), h]));
  // Returns the head id, 'prev' for an opening balance, or 'other'.
  return (c) => {
    if (c.kind === 'opening') return 'prev';
    if (c.kind === 'rent') return byCode.has('rent') ? byCode.get('rent').id : 'other';
    if (c.kind === 'utility') return c.utility_type && byCode.has(c.utility_type) ? byCode.get(c.utility_type).id : 'other';
    if (c.x_head_id && byId.has(c.x_head_id)) return c.x_head_id;
    const name = String(c.x_name || c.description || '').toLowerCase();
    if (byLabel.has(name)) return byLabel.get(name).id;
    if (byCode.has(name)) return byCode.get(name).id;
    return 'other';
  };
}

function cellStatus(amount, paid) {
  if (amount === 0) return 'none';
  if (paid >= amount) return 'paid';
  return paid > 0 ? 'partial' : 'due';
}

// Rebuilds the itemised rows of the given tenancies and month from the ledger.
async function syncItems(db, owner, month, entries) {
  for (const e of entries) {
    await db.query(
      `INSERT INTO \`unit_monthly_charge_item\` (\`owner_account_id\`, \`tenancy_id\`, \`charge_head_id\`, \`month_key\`, \`rent_charge_id\`, \`amount_paise\`, \`is_paid\`, \`paid_at\`)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE \`rent_charge_id\` = VALUES(\`rent_charge_id\`), \`amount_paise\` = VALUES(\`amount_paise\`), \`is_paid\` = VALUES(\`is_paid\`), \`paid_at\` = VALUES(\`paid_at\`)`,
      [owner, e.tenancy_id, e.head_id, month, e.charge_id, e.amount, e.paid ? 1 : 0, e.paid && e.last_paid_on ? `${e.last_paid_on} 00:00:00` : null]
    );
  }
}

// GET /rent-sheet?property_id=&month=&months=
async function getSheet(owner, query) {
  const propertyId = typeof query.property_id === 'string' ? query.property_id : '';
  if (!propertyId || propertyId === 'all') throw propError(400, 'pick one property for the Master Sheet');
  const month = cleanMonth(query.month);
  let trendMonths = query.months === undefined || query.months === '' ? 6 : Number(query.months);
  if (!Number.isInteger(trendMonths) || trendMonths < 1 || trendMonths > MAX_TREND) throw propError(400, `months must be a whole number from 1 to ${MAX_TREND}`);

  const prop = await heads.findProperty(pool, owner, propertyId);
  await heads.ensureHeads(pool, owner, prop.id);
  const allHeads = await heads.loadHeads(pool, owner, prop.id);
  const active = allHeads.filter((h) => n(h.is_active) === 1);
  const classify = makeClassifier(allHeads);
  const monthStart = `${month}-01`;
  const monthEnd = ist.monthEnd(monthStart);

  const [tenancies] = await pool.query(
    `SELECT ty.id, ty.public_id, ty.status, ty.start_date, ty.end_date, ty.rent_paise,
            te.public_id AS tenant_public_id, te.name AS tenant_name, te.is_primary_contact, te.id_proof_status,
            r.name AS room_name, b.label AS bed_label
       FROM \`tenancy\` ty
       JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
       JOIN \`room\` r ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
       LEFT JOIN \`bed\` b ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id
      WHERE ty.owner_account_id = ? AND ty.property_id = ? AND ty.start_date <= ? AND (ty.end_date IS NULL OR ty.end_date >= ?)
      ORDER BY r.name, b.label, ty.id`,
    [owner, prop.id, monthEnd, monthStart]
  );
  // A tenant who moved out earlier but still owes money stays on the sheet until it is paid.
  const [owing] = await pool.query(
    `SELECT DISTINCT c.tenancy_id FROM \`rent_charge\` c JOIN \`tenancy\` ty ON ty.id = c.tenancy_id AND ty.owner_account_id = c.owner_account_id
      WHERE c.owner_account_id = ? AND ty.property_id = ? AND ty.end_date < ? AND c.period_start <= ?
        AND c.amount_paise > (SELECT COALESCE(SUM(a.amount_paise), 0) FROM payment_allocation a WHERE a.charge_id = c.id)`,
    [owner, prop.id, monthStart, monthEnd]
  );
  const known = new Set(tenancies.map((t) => t.id));
  const extraIds = owing.map((o) => o.tenancy_id).filter((id) => !known.has(id));
  if (extraIds.length > 0) {
    const [more] = await pool.query(
      `SELECT ty.id, ty.public_id, ty.status, ty.start_date, ty.end_date, ty.rent_paise,
              te.public_id AS tenant_public_id, te.name AS tenant_name, te.is_primary_contact, te.id_proof_status, r.name AS room_name, b.label AS bed_label
         FROM \`tenancy\` ty JOIN \`tenant\` te ON te.id = ty.tenant_id AND te.owner_account_id = ty.owner_account_id
         JOIN \`room\` r ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
         LEFT JOIN \`bed\` b ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id
        WHERE ty.owner_account_id = ? AND ty.id IN (${extraIds.map(() => '?').join(',')}) ORDER BY r.name, b.label, ty.id`,
      [owner, ...extraIds]
    );
    tenancies.push(...more);
  }

  const charges = await loadCharges(pool, owner, tenancies.map((t) => t.id), monthEnd);
  const byTenancy = new Map();
  for (const c of charges) { const l = byTenancy.get(c.tenancy_id) || []; l.push(c); byTenancy.set(c.tenancy_id, l); }

  // Unit defaults of the active fixed and variable heads (what a unit is set to pay every month).
  const [defaults] = await pool.query(
    `SELECT x.tenancy_id, x.charge_head_id, x.amount_paise, x.active FROM \`tenancy_extra\` x
      WHERE x.owner_account_id = ? AND x.charge_head_id IS NOT NULL AND x.tenancy_id IN (${tenancies.length ? tenancies.map(() => '?').join(',') : 'NULL'})`,
    [owner, ...tenancies.map((t) => t.id)]
  );
  const defaultOf = new Map(defaults.map((d) => [`${d.tenancy_id}|${d.charge_head_id}`, n(d.amount_paise)]));

  const totals = { heads: {}, other_paise: 0, prev_pending_paise: 0, billed_paise: 0, collected_paise: 0, pending_paise: 0, total_paise: 0, balance_due_paise: 0 };
  for (const h of active) totals.heads[h.public_id] = { billed_paise: 0, collected_paise: 0, pending_paise: 0 };
  const items = [];

  const rows = tenancies.map((t) => {
    const mine = byTenancy.get(t.id) || [];
    const cells = {}; let other = { amount: 0, paid: 0 }; let prev = 0; let rowBilled = 0; let rowPaid = 0;
    const perHead = new Map();
    for (const c of mine) {
      const key = classify(c);
      const inMonth = c.period_start >= monthStart && c.period_start <= monthEnd;
      if (key === 'prev' || c.period_start < monthStart) { prev += c.outstanding; continue; }
      if (!inMonth) continue;
      if (key === 'other') { other.amount += c.amount_paise; other.paid += c.paid; continue; }
      const slot = perHead.get(key) || { amount: 0, paid: 0, charge_id: c.id, last_paid_on: null };
      slot.amount += c.amount_paise; slot.paid += c.paid; slot.charge_id = c.id;
      if (c.last_paid_on && (!slot.last_paid_on || c.last_paid_on > slot.last_paid_on)) slot.last_paid_on = c.last_paid_on;
      perHead.set(key, slot);
    }
    for (const h of active) {
      const slot = perHead.get(h.id) || { amount: 0, paid: 0 };
      const outstanding = Math.max(0, slot.amount - slot.paid);
      const isRent = h.code === 'rent';
      cells[h.public_id] = {
        amount_paise: slot.amount, paid_paise: Math.min(slot.paid, slot.amount), outstanding_paise: outstanding, status: cellStatus(slot.amount, slot.paid),
        default_paise: isRent ? n(t.rent_paise) : (defaultOf.has(`${t.id}|${h.id}`) ? defaultOf.get(`${t.id}|${h.id}`) : null),
        editable: !isRent && h.billing_mode !== 'meter_ocr',
      };
      rowBilled += slot.amount; rowPaid += Math.min(slot.paid, slot.amount);
      const tot = totals.heads[h.public_id];
      tot.billed_paise += slot.amount; tot.collected_paise += Math.min(slot.paid, slot.amount); tot.pending_paise += outstanding;
      if (perHead.has(h.id)) items.push({ tenancy_id: t.id, head_id: h.id, charge_id: slot.charge_id, amount: slot.amount, paid: slot.amount > 0 && slot.paid >= slot.amount, last_paid_on: slot.last_paid_on });
    }
    const otherOut = Math.max(0, other.amount - other.paid);
    rowBilled += other.amount; rowPaid += Math.min(other.paid, other.amount);
    const pendingMonth = rowBilled - rowPaid;
    totals.other_paise += other.amount; totals.prev_pending_paise += prev; totals.billed_paise += rowBilled; totals.collected_paise += rowPaid; totals.pending_paise += pendingMonth;
    totals.total_paise += rowBilled + prev; totals.balance_due_paise += pendingMonth + prev;
    return {
      tenancy_id: t.public_id, status: t.status,
      tenant: { public_id: t.tenant_public_id, name: t.tenant_name, is_primary_contact: n(t.is_primary_contact) === 1, id_proof_status: t.id_proof_status },
      unit_label: unitLabel(t.room_name, t.bed_label),
      cells,
      other: { amount_paise: other.amount, outstanding_paise: otherOut },
      prev_pending_paise: prev,
      total_paise: rowBilled + prev,
      balance_due_paise: pendingMonth + prev,
    };
  });

  await syncItems(pool, owner, month, items.map((i) => ({ ...i, tenancy_id: i.tenancy_id })));

  const trend = await trendFor(owner, prop.id, month, trendMonths);
  const nonEmpty = trend.filter((m) => m.billed_paise > 0);
  const avg = (key) => (nonEmpty.length ? Math.round(nonEmpty.reduce((s, m) => s + m[key], 0) / nonEmpty.length) : 0);

  return {
    property: { public_id: prop.public_id, name: prop.name },
    month,
    columns: active.map((h) => ({ head_id: h.public_id, code: h.code, label: h.label, billing_mode: h.billing_mode, default_amount_paise: h.default_amount_paise === null ? null : n(h.default_amount_paise) })),
    rows,
    show_other: totals.other_paise > 0,
    totals,
    trend: { months: trend, average_billed_paise: avg('billed_paise'), average_collected_paise: avg('collected_paise'), average_pending_paise: avg('pending_paise') },
  };
}

// Billed, collected and still owing for each of the last N months up to month, for the property (rent, extras and utilities, not opening balances).
async function trendFor(owner, propertyId, month, count) {
  const first = ist.addMonths(`${month}-01`, -(count - 1));
  const [rows] = await pool.query(
    `SELECT SUBSTRING(c.period_start, 1, 7) AS m, CAST(SUM(c.amount_paise) AS SIGNED) AS billed,
            CAST(SUM(COALESCE((SELECT SUM(a.amount_paise) FROM payment_allocation a WHERE a.charge_id = c.id), 0)) AS SIGNED) AS collected
       FROM \`rent_charge\` c JOIN \`tenancy\` ty ON ty.id = c.tenancy_id AND ty.owner_account_id = c.owner_account_id
      WHERE c.owner_account_id = ? AND ty.property_id = ? AND c.kind <> 'opening' AND c.period_start BETWEEN ? AND ?
      GROUP BY SUBSTRING(c.period_start, 1, 7)`,
    [owner, propertyId, first, ist.monthEnd(`${month}-01`)]
  );
  const by = new Map(rows.map((r) => [r.m, r]));
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const key = ist.addMonths(first, i).slice(0, 7);
    const r = by.get(key);
    const billed = r ? n(r.billed) : 0; const collected = r ? n(r.collected) : 0;
    out.push({ month: key, billed_paise: billed, collected_paise: collected, pending_paise: billed - collected });
  }
  return out;
}

function cleanBody(body, allowed) {
  heads.onlyFields(body, allowed);
  return body;
}

async function lockSheetTenancy(conn, owner, tenancyPublicId) {
  const t = await ledger.lockTenancy(conn, owner, 'public_id', heads.bodyId(tenancyPublicId, 'tenancy_id'));
  if (!t) throw notFound('tenancy');
  return t;
}

// The allocation plan for a chosen set of charges, each paid up to what is still outstanding on it.
function planFor(chargeList) {
  const lines = chargeList.map((c) => {
    const split = allocationSplit(c.outstanding, c.gst_paise, c.amount_paise);
    return { charge: { id: c.id, description: c.description, period_start: c.period_start, gst_paise: c.gst_paise, amount_paise: c.amount_paise }, amount_paise: c.outstanding, base_paise: split.base_paise, gst_paise: split.gst_paise };
  });
  const allocated = lines.reduce((s, l) => s + l.amount_paise, 0);
  return { lines, allocated, credit: 0 };
}

// POST /rent-sheet/mark-paid { tenancy_id, month, head_id | "all", method?, paid_on?, reference? }
// head_id: records a payment of what is still unpaid in that column for the month. "all": the whole combined bill, every unpaid charge up to
// and including the month, oldest first (Prev pending included), as one payment with one receipt.
async function markPaid(owner, body, ctx) {
  cleanBody(body, ['tenancy_id', 'month', 'head_id', 'method', 'paid_on', 'reference']);
  const month = cleanMonth(body.month);
  if (month > today().slice(0, 7)) throw propError(400, 'a future month can not be marked paid');
  const method = body.method === undefined ? 'cash' : body.method;
  if (!PAYMENT_METHODS.includes(method)) throw propError(400, `method must be one of: ${PAYMENT_METHODS.join(', ')}`);
  const paidOn = body.paid_on === undefined ? today() : body.paid_on;
  if (typeof paidOn !== 'string' || !ist.isValidDate(paidOn)) throw propError(400, 'paid_on must be a date like 2026-04-01');
  if (paidOn > today()) throw propError(400, 'paid_on can not be in the future');
  if (paidOn < '2000-01-01') throw propError(400, 'paid_on is too far in the past');
  const reference = body.reference === undefined || body.reference === null || body.reference === '' ? null : String(body.reference).trim().slice(0, 40);
  const isAll = body.head_id === 'all';
  if (body.head_id === undefined) throw propError(400, 'head_id is required (a column, or "all")');
  const headPublicId = isAll ? null : heads.bodyId(body.head_id, 'head_id');

  return withTransaction(async (conn) => {
    const t = await lockSheetTenancy(conn, owner, body.tenancy_id);
    const propertyHeads = await heads.loadHeads(conn, owner, t.property_id);
    const classify = makeClassifier(propertyHeads);
    let head = null;
    if (!isAll) {
      head = propertyHeads.find((h) => h.public_id === headPublicId);
      if (!head) throw notFound('charge head');
    }
    const monthStart = `${month}-01`;
    const monthEnd = ist.monthEnd(monthStart);
    const all = await loadCharges(conn, owner, [t.id], monthEnd);
    let pick;
    if (isAll) pick = all.filter((c) => c.outstanding > 0);
    else pick = all.filter((c) => c.outstanding > 0 && c.period_start >= monthStart && classify(c) === head.id);
    pick.sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : a.period_start < b.period_start ? -1 : a.period_start > b.period_start ? 1 : a.id - b.id));
    if (pick.length === 0) throw propError(409, isAll ? 'nothing is unpaid for this unit' : `nothing is unpaid in ${head.label} for ${month}`);
    const plan = planFor(pick);
    const amount = plan.allocated;
    const info = await payments.receiptInfo(conn, owner, t);
    const note = `${NOTE_PREFIX}: ${isAll ? `all dues up to ${month}` : `${head.label} ${month}`}`.slice(0, 250);
    const row = await payments.insertPayment(conn, owner, t, { kind: 'rent', amount, method, reference, paidOn, note, userId: ctx.actorUserId, plan, info });
    await audit.recordStrict(ctx, {
      action: ACTIONS.RENT_PAYMENT_RECORDED, entityType: 'payment', entityPublicId: row.public_id, propertyPublicId: t.property_public_id,
      summary: `Recorded rent payment of ${rupees(amount)} from ${audit.quote(info.tenant_name)} for ${isAll ? 'all dues' : audit.quote(head.label)} on the Master Sheet (receipt ${row.receipt_no})`,
      changes: {
        kind: { from: null, to: 'rent' }, amount_paise: { from: null, to: amount }, method: { from: null, to: method },
        paid_on: { from: null, to: paidOn }, receipt_no: { from: null, to: row.receipt_no }, reference: { from: null, to: reference },
      },
    }, conn);
    return {
      payment: { public_id: row.public_id, receipt_no: row.receipt_no, amount_paise: amount, paid_on: paidOn, method },
      paid: pick.map((c) => ({ kind: c.kind, description: c.description, period_start: c.period_start, amount_paise: c.outstanding })),
    };
  });
}

// POST /rent-sheet/mark-unpaid { tenancy_id, month, head_id } (owner only). Takes a Paid pill back by reversing the payment(s) the sheet made for
// that column. A charge that was paid by another kind of payment, or together with other items, is not touched: the answer says which receipt to
// reverse from the tenant's payment history.
async function markUnpaid(owner, body, ctx) {
  cleanBody(body, ['tenancy_id', 'month', 'head_id']);
  const month = cleanMonth(body.month);
  const headPublicId = heads.bodyId(body.head_id, 'head_id');
  const tenancyPublicId = heads.bodyId(body.tenancy_id, 'tenancy_id');
  const [[t]] = await pool.query('SELECT `id`, `property_id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [tenancyPublicId, owner]);
  if (!t) throw notFound('tenancy');
  const propertyHeads = await heads.loadHeads(pool, owner, t.property_id);
  const head = propertyHeads.find((h) => h.public_id === headPublicId);
  if (!head) throw notFound('charge head');
  const classify = makeClassifier(propertyHeads);
  const monthStart = `${month}-01`;
  const mine = (await loadCharges(pool, owner, [t.id], ist.monthEnd(monthStart))).filter((c) => c.period_start >= monthStart && classify(c) === head.id && c.paid > 0);
  if (mine.length === 0) throw propError(409, `nothing is paid in ${head.label} for ${month}`);
  const chargeIds = new Set(mine.map((c) => c.id));

  const [allocs] = await pool.query(
    `SELECT a.payment_id, a.charge_id, a.amount_paise, p.public_id, p.receipt_no, p.note, p.status
       FROM \`payment_allocation\` a JOIN \`payment\` p ON p.id = a.payment_id AND p.owner_account_id = a.owner_account_id
      WHERE a.owner_account_id = ? AND a.payment_id IN (SELECT DISTINCT payment_id FROM \`payment_allocation\` WHERE charge_id IN (${[...chargeIds].map(() => '?').join(',')}))`,
    [owner, ...chargeIds]
  );
  const byPayment = new Map();
  for (const a of allocs) {
    const e = byPayment.get(a.payment_id) || { public_id: a.public_id, receipt_no: n(a.receipt_no), note: a.note || '', charges: new Set() };
    e.charges.add(a.charge_id); byPayment.set(a.payment_id, e);
  }
  for (const e of byPayment.values()) {
    const onlyThis = [...e.charges].every((id) => chargeIds.has(id));
    if (!e.note.startsWith(NOTE_PREFIX) || !onlyThis) {
      throw propError(409, `${head.label} was paid by receipt ${e.receipt_no}, which was not made from this column alone. Reverse that receipt from the tenant's payment history instead.`, { receipt_no: e.receipt_no });
    }
  }
  const reversed = [];
  for (const e of byPayment.values()) {
    await payments.reversePayment(owner, e.public_id, { reason: `Marked unpaid on the Master Sheet (${head.label} ${month})` }, ctx);
    reversed.push(e.receipt_no);
  }
  return { reversed_receipts: reversed };
}

// POST /rent-sheet/entry { tenancy_id, month, head_id, amount_paise } sets the amount a unit owes for a column in a month: types in a variable
// bill (water), or overrides a fixed one for that month. 0 voids a charge that has nothing paid on it. Never below what is already paid.
async function setEntry(owner, body, ctx) {
  cleanBody(body, ['tenancy_id', 'month', 'head_id', 'amount_paise']);
  const month = cleanMonth(body.month);
  const amount = heads.cleanPaise(body.amount_paise, 'amount_paise', { allowNull: false });
  const headPublicId = heads.bodyId(body.head_id, 'head_id');
  return withTransaction(async (conn) => {
    const t = await lockSheetTenancy(conn, owner, body.tenancy_id);
    const [[head]] = await conn.query('SELECT * FROM `property_charge_head` WHERE `public_id` = ? AND `owner_account_id` = ? AND `property_id` = ? LIMIT 1', [headPublicId, owner, t.property_id]);
    if (!head) throw notFound('charge head');
    if (head.code === 'rent') throw propError(409, 'Rent comes from the tenancy: change it with Change rent');
    if (head.billing_mode === 'meter_ocr') throw propError(409, `${head.label} comes from meter readings in Utilities`);
    if (n(head.is_active) !== 1) throw propError(409, 'this column is switched off');
    const ps = `${month}-01`;
    const pe = ist.monthEnd(ps);
    if (ps > pe || pe < ist.monthStart(t.start_date) || (t.end_date && ps > t.end_date)) throw propError(409, 'this unit has no stay in that month');

    let [[x]] = await conn.query('SELECT * FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `charge_head_id` = ? ORDER BY `id` LIMIT 1 FOR UPDATE', [t.id, owner, head.id]);
    if (!x) {
      if (amount === 0) throw propError(400, 'amount_paise must be above 0');
      const publicId = newPublicId();
      // Kept switched off: the sheet writes this month's charge itself, nothing is billed automatically. Set a monthly default to bill every month.
      await conn.query(
        'INSERT INTO `tenancy_extra` (`public_id`, `owner_account_id`, `tenancy_id`, `name`, `amount_paise`, `prorate`, `active`, `start_date`, `end_date`, `charge_head_id`) VALUES (?, ?, ?, ?, ?, 0, 0, ?, NULL, ?)',
        [publicId, owner, t.id, head.label, amount, ps, head.id]
      );
      [[x]] = await conn.query('SELECT * FROM `tenancy_extra` WHERE `public_id` = ?', [publicId]);
    }
    const [[existing]] = await conn.query('SELECT * FROM `rent_charge` WHERE `tenancy_id` = ? AND `kind` = \'extra\' AND `extra_id` = ? AND `period_start` = ? LIMIT 1 FOR UPDATE', [t.id, x.id, ps]);
    const gstRate = n(t.gst_enabled) === 1 ? n(t.gst_rate_bps) : 0;
    const base = amount;
    const gst = gstOn(base, gstRate);
    let before = 0;
    if (existing) {
      const [[paidRow]] = await conn.query('SELECT CAST(COALESCE(SUM(`amount_paise`), 0) AS SIGNED) AS paid FROM `payment_allocation` WHERE `charge_id` = ?', [existing.id]);
      before = n(existing.amount_paise);
      if (base + gst < n(paidRow.paid)) throw propError(409, `${rupees(n(paidRow.paid))} is already paid on this charge, it can not be lowered below that`);
      await ledger.setExtraChargeAmount(conn, owner, existing.id, base, gst);
    } else {
      if (amount === 0) throw propError(400, 'amount_paise must be above 0');
      const dim = ist.daysInMonthOf(ps);
      await conn.query(
        `INSERT INTO \`rent_charge\` (\`public_id\`, \`owner_account_id\`, \`tenancy_id\`, \`extra_id\`, \`kind\`, \`period_start\`, \`period_end\`, \`due_date\`, \`days_in_period\`, \`days_charged\`, \`full_paise\`, \`base_paise\`, \`gst_paise\`, \`amount_paise\`, \`description\`)
         VALUES (?, ?, ?, ?, 'extra', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newPublicId(), owner, t.id, x.id, ps, pe, ledger.dueDateIn(ps, n(t.due_day)), dim, dim, base, base, gst, base + gst, head.label]
      );
    }
    if (head.billing_mode === 'variable_monthly') await conn.query('UPDATE `tenancy_extra` SET `amount_paise` = ? WHERE `id` = ? AND `owner_account_id` = ?', [amount, x.id, owner]);
    await ledger.settleCredit(conn, owner, t.id);
    await audit.recordStrict(ctx, {
      action: ACTIONS.SHEET_ENTRY, entityType: 'tenancy', entityPublicId: t.public_id, propertyPublicId: t.property_public_id,
      summary: `${audit.quote(head.label)} for ${month} set to ${rupees(base + gst)} on the Master Sheet`,
      changes: { amount_paise: { from: before, to: base + gst } },
    }, conn);
    return { tenancy_id: t.public_id, month, head_id: head.public_id, amount_paise: base + gst };
  });
}

module.exports = { getSheet, markPaid, markUnpaid, setEntry, loadCharges, makeClassifier, syncItems, NOTE_PREFIX };
