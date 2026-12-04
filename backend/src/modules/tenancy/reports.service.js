'use strict';

const pool = require('../../db/pool');
const { UUID } = require('../../middleware/requestId');
const { propError } = require('../properties/errors');
const ist = require('../../utils/ist');
const { percentHalfUp } = require('../../utils/rentMath');
const { single, queryLimit } = require('./validate');
const { n, TENANCY_SELECT, serializeTenancy, today } = require('./common');
const ledger = require('./ledger');

// property_id is "all" (the default) or the public id of one property of the account. Anything else is the same 404 as on the dashboard.
async function resolveScope(ownerAccountId, raw) {
  if (raw !== undefined && typeof raw !== 'string') throw propError(404, 'property not found');
  const scope = raw === undefined || raw === '' || raw === 'all' ? 'all' : raw;
  if (scope === 'all') return { scope, propertyId: null };
  if (!UUID.test(scope)) throw propError(404, 'property not found');
  const [[p]] = await pool.query('SELECT `id` FROM `property` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [scope.toLowerCase(), ownerAccountId]);
  if (!p) throw propError(404, 'property not found');
  return { scope: scope.toLowerCase(), propertyId: p.id };
}

// GET /dues. One row per tenancy that still owes anything, ended tenancies included (their unpaid charges stay dues).
// overdue: due before IST today. pending: due today or later. Worst first.
async function listDues(ownerAccountId, query) {
  const { scope, propertyId } = await resolveScope(ownerAccountId, query.property_id);
  const limit = queryLimit(query.limit, { def: 100, max: 100 });
  const todayDate = today();

  const [rows] = await pool.query(
    `SELECT c.tenancy_id, c.public_id, c.kind, c.description, c.period_start, c.due_date, c.amount_paise,
            CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS paid
       FROM \`rent_charge\` c
       JOIN \`tenancy\` t ON t.id = c.tenancy_id AND t.owner_account_id = c.owner_account_id
       LEFT JOIN \`payment_allocation\` a ON a.charge_id = c.id
      WHERE c.owner_account_id = ?${propertyId ? ' AND t.property_id = ?' : ''}
      GROUP BY c.id
     HAVING paid < c.amount_paise
      ORDER BY c.due_date, c.period_start, c.id`,
    propertyId ? [ownerAccountId, propertyId] : [ownerAccountId]
  );

  const byTenancy = new Map();
  for (const r of rows) {
    const amount = n(r.amount_paise);
    const outstanding = amount - n(r.paid);
    const item = byTenancy.get(r.tenancy_id) || { overdue_paise: 0, pending_paise: 0, charges: [] };
    if (r.due_date < todayDate) item.overdue_paise += outstanding;
    else item.pending_paise += outstanding;
    item.charges.push({
      public_id: r.public_id, kind: r.kind, description: r.description || null, period_start: r.period_start, due_date: r.due_date,
      amount_paise: amount, outstanding_paise: outstanding,
      status: ledger.chargeStatus({ amount_paise: amount, outstanding, due_date: r.due_date }, todayDate),
    });
    byTenancy.set(r.tenancy_id, item);
  }

  const totals = { overdue_paise: 0, pending_paise: 0, overdue_tenancies: 0, pending_tenancies: 0 };
  for (const item of byTenancy.values()) {
    totals.overdue_paise += item.overdue_paise;
    totals.pending_paise += item.pending_paise;
    if (item.overdue_paise > 0) totals.overdue_tenancies += 1;
    if (item.pending_paise > 0) totals.pending_tenancies += 1;
  }

  const ids = [...byTenancy.keys()];
  let tenancyRows = [];
  if (ids.length > 0) {
    [tenancyRows] = await pool.query(`${TENANCY_SELECT} WHERE t.owner_account_id = ? AND t.id IN (${ids.map(() => '?').join(',')})`, [ownerAccountId, ...ids]);
  }
  const perRoom = new Map();
  for (const r of tenancyRows) if (r.status === 'active') perRoom.set(r.room_id, (perRoom.get(r.room_id) || 0) + 1);
  const dues = tenancyRows.map((r) => {
    const item = byTenancy.get(r.id);
    return {
      tenancy: serializeTenancy(r),
      last_reminded_at: r.last_reminded_at ? new Date(r.last_reminded_at).toISOString() : null,
      // Everyone in this room who owes rent gets the message when the host presses Remind on any one of them.
      room_unpaid_count: r.status === 'active' ? perRoom.get(r.room_id) || 1 : 1,
      overdue_paise: item.overdue_paise,
      pending_paise: item.pending_paise,
      total_due_paise: item.overdue_paise + item.pending_paise,
      oldest_due_date: item.charges[0].due_date,
      charges: item.charges,
    };
  });
  dues.sort((a, b) => (b.overdue_paise > 0) - (a.overdue_paise > 0) || (a.oldest_due_date < b.oldest_due_date ? -1 : a.oldest_due_date > b.oldest_due_date ? 1 : 0));

  return { property_id: scope, today: todayDate, ...totals, dues: dues.slice(0, limit), truncated: dues.length > limit };
}

// The money figures of the dashboard, for the whole account (propertyId null) or one property.
//   collected_paise  rent payments (kind rent, not reversed) with paid_on in the current IST month. Cash basis: an advance counts in the month it was paid,
//                    deposits and refunds are not rent.
//   overdue_paise    what is still unpaid on charges due before today. pending_paise: unpaid on charges due today or later.
//   collection_rate_percent  collected over (collected + pending + overdue), whole percent, half up, 0 when all three are 0.
//   advance_credit_paise     payments not yet applied to a charge, less advance refunds, over all tenancies.
//   trend_6m         the current and five earlier IST months: collected (cash) and due (charges of that period), oldest first.
async function financeSummary(ownerAccountId, propertyId, todayDate) {
  const propPay = propertyId ? ' AND pay.property_id = ?' : '';
  const propTen = propertyId ? ' AND t.property_id = ?' : '';
  const extra = propertyId ? [propertyId] : [];
  const monthFirst = ist.monthStart(todayDate);
  const monthLast = ist.monthEnd(todayDate);
  const firstTrend = ist.addMonths(monthFirst, -5);

  const [[col]] = await pool.query(
    `SELECT CAST(COALESCE(SUM(pay.amount_paise), 0) AS SIGNED) AS total FROM \`payment\` pay
      WHERE pay.owner_account_id = ? AND pay.kind = 'rent' AND pay.status = 'recorded' AND pay.paid_on BETWEEN ? AND ?${propPay}`,
    [ownerAccountId, monthFirst, monthLast, ...extra]
  );

  const [[owed]] = await pool.query(
    `SELECT CAST(COALESCE(SUM(CASE WHEN x.due_date < ? THEN x.owed ELSE 0 END), 0) AS SIGNED) AS overdue,
            CAST(COALESCE(SUM(CASE WHEN x.due_date >= ? THEN x.owed ELSE 0 END), 0) AS SIGNED) AS pending,
            COUNT(DISTINCT CASE WHEN x.due_date < ? THEN x.tenancy_id END) AS overdue_count,
            COUNT(DISTINCT CASE WHEN x.due_date >= ? THEN x.tenancy_id END) AS pending_count
       FROM (SELECT c.tenancy_id, c.due_date, CAST(c.amount_paise AS SIGNED) - CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS owed
               FROM \`rent_charge\` c
               JOIN \`tenancy\` t ON t.id = c.tenancy_id AND t.owner_account_id = c.owner_account_id
               LEFT JOIN \`payment_allocation\` a ON a.charge_id = c.id
              WHERE c.owner_account_id = ?${propTen}
              GROUP BY c.id) x
      WHERE x.owed > 0`,
    [todayDate, todayDate, todayDate, todayDate, ownerAccountId, ...extra]
  );

  const [[unallocated]] = await pool.query(
    `SELECT CAST(COALESCE(SUM(y.un), 0) AS SIGNED) AS total
       FROM (SELECT CAST(pay.amount_paise AS SIGNED) - CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS un
               FROM \`payment\` pay LEFT JOIN \`payment_allocation\` a ON a.payment_id = pay.id
              WHERE pay.owner_account_id = ? AND pay.kind = 'rent' AND pay.status = 'recorded'${propPay}
              GROUP BY pay.id) y`,
    [ownerAccountId, ...extra]
  );
  const [[refunds]] = await pool.query(
    `SELECT CAST(COALESCE(SUM(pay.amount_paise), 0) AS SIGNED) AS total FROM \`payment\` pay
      WHERE pay.owner_account_id = ? AND pay.kind = 'rent_refund' AND pay.status = 'recorded'${propPay}`,
    [ownerAccountId, ...extra]
  );

  const [collectedByMonth] = await pool.query(
    `SELECT DATE_FORMAT(pay.paid_on, '%Y-%m') AS month, CAST(SUM(pay.amount_paise) AS SIGNED) AS total FROM \`payment\` pay
      WHERE pay.owner_account_id = ? AND pay.kind = 'rent' AND pay.status = 'recorded' AND pay.paid_on BETWEEN ? AND ?${propPay}
      GROUP BY month`,
    [ownerAccountId, firstTrend, monthLast, ...extra]
  );
  const [dueByMonth] = await pool.query(
    `SELECT DATE_FORMAT(c.period_start, '%Y-%m') AS month, CAST(SUM(c.amount_paise) AS SIGNED) AS total
       FROM \`rent_charge\` c JOIN \`tenancy\` t ON t.id = c.tenancy_id AND t.owner_account_id = c.owner_account_id
      WHERE c.owner_account_id = ? AND c.period_start BETWEEN ? AND ?${propTen}
      GROUP BY month`,
    [ownerAccountId, firstTrend, monthLast, ...extra]
  );
  const collectedMap = new Map(collectedByMonth.map((r) => [r.month, n(r.total)]));
  const dueMap = new Map(dueByMonth.map((r) => [r.month, n(r.total)]));
  const trend = ist.listMonthStarts(firstTrend, monthFirst).map((m) => {
    const key = ist.monthKey(m);
    return { month: key, collected_paise: collectedMap.get(key) || 0, due_paise: dueMap.get(key) || 0 };
  });

  // Payment claims from tenants that still wait for a decision (Brick P1).
  const [[waiting]] = await pool.query(
    `SELECT COUNT(*) AS cnt FROM \`payment_submission\` s WHERE s.owner_account_id = ? AND s.status = 'pending_verification'${propertyId ? ' AND s.property_id = ?' : ''}`,
    [ownerAccountId, ...extra]
  );

  // Utility bills that wait for the owner to review them (Brick E1).
  const [[billsWaiting]] = await pool.query(
    `SELECT COUNT(*) AS cnt FROM \`utility_bill\` b WHERE b.owner_account_id = ? AND b.status = 'to_review'${propertyId ? ' AND b.property_id = ?' : ''}`,
    [ownerAccountId, ...extra]
  );

  const collected = n(col.total);
  const overdue = n(owed.overdue);
  const pending = n(owed.pending);
  return {
    collected_paise: collected,
    pending_paise: pending,
    overdue_paise: overdue,
    collection_rate_percent: percentHalfUp(collected, collected + pending + overdue),
    advance_credit_paise: Math.max(0, n(unallocated.total) - n(refunds.total)),
    overdue_count: n(owed.overdue_count),
    pending_count: n(owed.pending_count),
    pending_verifications: n(waiting.cnt),
    pending_utility_bills: n(billsWaiting.cnt),
    trend_6m: trend,
  };
}

module.exports = { listDues, financeSummary, resolveScope, single };
