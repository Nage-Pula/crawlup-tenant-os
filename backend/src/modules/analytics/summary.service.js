'use strict';

const pool = require('../../db/pool');
const ist = require('../../utils/ist');
const { n, today } = require('../tenancy/common');
const { resolveScope } = require('../tenancy/reports.service');
const { buildDashboardOccupancy } = require('../../utils/occupancy');
const { dashboardRows } = require('../properties/properties.repo');
const gran = require('./granularity');

// GET /analytics/summary: the owner's graphs, scoped to the account and, when asked, one property.
//   granularity=day|month|year (default month): day = last 30 IST days, month = last 6 IST months, year = last 5 IST years. Each rent_series row
//                        has bucket (the key) and, for compatibility, month (the same key). The verification window follows the range.
//   rent_series          the current and earlier IST buckets, oldest first. due: charges of that month. collected: the part of
//                        those charges that payments have covered. pending: due less collected. (paise)
//   occupancy            percent of beds, desks, flats and shops taken, over every group the property (or account) has.
//   verification         payment claims from tenants submitted in those six months, by status.
async function summary(ownerAccountId, query) {
  const { scope, propertyId } = await resolveScope(ownerAccountId, query.property_id);
  const todayDate = today();
  const unit = gran.parseGranularity(query.granularity);
  const { keys, firstDate: first } = gran.buckets(unit, gran.OWNER_COUNT[unit], todayDate);
  const last = unit === 'day' ? todayDate : unit === 'month' ? ist.monthEnd(todayDate) : `${todayDate.slice(0, 4)}-12-31`;
  const fmt = gran.FORMAT[unit];
  const propTen = propertyId ? ' AND t.property_id = ?' : '';
  const extra = propertyId ? [propertyId] : [];

  const [rows] = await pool.query(
    `SELECT x.bucket, CAST(SUM(x.amount) AS SIGNED) AS due, CAST(SUM(x.paid) AS SIGNED) AS collected
       FROM (SELECT DATE_FORMAT(c.period_start, '${fmt}') AS bucket, CAST(c.amount_paise AS SIGNED) AS amount,
                    CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS paid
               FROM \`rent_charge\` c
               JOIN \`tenancy\` t ON t.id = c.tenancy_id AND t.owner_account_id = c.owner_account_id
               LEFT JOIN \`payment_allocation\` a ON a.charge_id = c.id
              WHERE c.owner_account_id = ? AND c.period_start BETWEEN ? AND ?${propTen}
              GROUP BY c.id) x
      GROUP BY x.bucket`,
    [ownerAccountId, first, last, ...extra]
  );
  const byBucket = new Map(rows.map((r) => [r.bucket, r]));
  const rentSeries = keys.map((key) => {
    const r = byBucket.get(key);
    const due = r ? n(r.due) : 0;
    const collected = r ? Math.min(n(r.collected), due) : 0;
    return { bucket: key, month: key, due_paise: due, collected_paise: collected, pending_paise: due - collected };
  });

  const { units, beds } = await dashboardRows(ownerAccountId, propertyId);
  const groups = buildDashboardOccupancy(units, beds);
  let total = 0; let occupied = 0;
  for (const g of Object.values(groups)) { total += g.total; occupied += g.occupied; }
  const occupancy = { total, occupied, vacant: total - occupied, percent: total ? Math.round((occupied / total) * 100) : 0 };

  const [subs] = await pool.query(
    `SELECT s.status, COUNT(*) AS c FROM \`payment_submission\` s
      WHERE s.owner_account_id = ? AND s.submitted_at >= CONVERT_TZ(?, '+05:30', '+00:00')${propertyId ? ' AND s.property_id = ?' : ''}
      GROUP BY s.status`,
    [ownerAccountId, first, ...extra]
  );
  const count = (st) => n((subs.find((r) => r.status === st) || {}).c);
  const verification = { verified: count('verified'), pending: count('pending_verification'), rejected: count('rejected') };

  return { property_id: scope, granularity: unit, rent_series: rentSeries, occupancy, verification };
}

module.exports = { summary };
