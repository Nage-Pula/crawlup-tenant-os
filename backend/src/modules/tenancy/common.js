'use strict';

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { UUID } = require('../../middleware/requestId');
const ist = require('../../utils/ist');

const n = (v) => Number(v);

function notFound(what) {
  return propError(404, `${what} not found`);
}

// A path id that is not even a UUID is the same 404 as an id that belongs to nobody (or to another account).
function pathId(value, what) {
  if (typeof value !== 'string' || !UUID.test(value)) throw notFound(what);
  return value.toLowerCase();
}

function iso(value) {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rupees(paise) {
  return `Rs ${(n(paise) / 100).toFixed(2)}`;
}

function unitLabel(roomName, bedLabel) {
  return bedLabel ? `${roomName} / ${bedLabel}` : roomName;
}

// Tenancy with its tenant, property, unit and bed, for lists and for the detail. One shape, used everywhere.
const TENANCY_SELECT = `
  SELECT t.*,
         te.public_id AS tenant_public_id, te.name AS tenant_name, te.phone AS tenant_phone, te.business_name AS tenant_business_name,
         p.public_id AS property_public_id, p.name AS property_name,
         r.public_id AS room_public_id, r.name AS room_name, r.unit_category AS unit_category, r.rent_basis AS rent_basis, r.capacity AS room_capacity,
         b.public_id AS bed_public_id, b.label AS bed_label
    FROM \`tenancy\` t
    JOIN \`tenant\` te   ON te.id = t.tenant_id AND te.owner_account_id = t.owner_account_id
    JOIN \`property\` p  ON p.id = t.property_id AND p.owner_account_id = t.owner_account_id
    JOIN \`room\` r      ON r.id = t.room_id AND r.owner_account_id = t.owner_account_id
    LEFT JOIN \`bed\` b  ON b.id = t.bed_id AND b.owner_account_id = t.owner_account_id`;

function serializeTenancy(row) {
  return {
    public_id:               row.public_id,
    status:                  row.status,
    start_date:              row.start_date,
    end_date:                row.end_date || null,
    rent_paise:              n(row.rent_paise),
    due_day:                 n(row.due_day),
    deposit_expected_paise:  n(row.deposit_expected_paise),
    proration_enabled:       n(row.proration_enabled) === 1,
    gst_enabled:             n(row.gst_enabled) === 1,
    gst_rate_bps:            n(row.gst_rate_bps),
    escalation_enabled:      n(row.escalation_enabled) === 1,
    escalation_pct_bps:      n(row.escalation_pct_bps),
    escalation_cycle_months: n(row.escalation_cycle_months),
    next_escalation_on:      row.next_escalation_on || null,
    end_reason:              row.end_reason || null,
    notes:                   row.notes || null,
    // Money from before the app. pending: the amounts are known but not yet in the ledger (retry applies them, once).
    opening: n(row.opening_deposit_paise || 0) > 0 || n(row.opening_due_paise || 0) > 0
      ? { deposit_paise: n(row.opening_deposit_paise || 0), due_paise: n(row.opening_due_paise || 0), applied: Boolean(row.opening_applied_at), pending: !row.opening_applied_at }
      : null,
    tenant:   { public_id: row.tenant_public_id, name: row.tenant_name, phone: row.tenant_phone, business_name: row.tenant_business_name || null },
    property: { public_id: row.property_public_id, name: row.property_name },
    unit: {
      public_id:     row.room_public_id,
      name:          row.room_name,
      unit_category: row.unit_category,
      rent_basis:    row.rent_basis,
      bed:           row.bed_public_id ? { public_id: row.bed_public_id, label: row.bed_label } : null,
      label:         unitLabel(row.room_name, row.bed_label),
    },
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

// overdue (due before today) and pending (due today or later) amounts still unpaid, per tenancy. Charges at 0 never count.
async function dueTotals(ownerAccountId, tenancyIds, today, db = pool) {
  const out = new Map();
  if (tenancyIds.length === 0) return out;
  const [rows] = await db.query(
    `SELECT x.tenancy_id,
            CAST(COALESCE(SUM(CASE WHEN x.due_date < ? THEN x.owed ELSE 0 END), 0) AS SIGNED) AS overdue,
            CAST(COALESCE(SUM(CASE WHEN x.due_date >= ? THEN x.owed ELSE 0 END), 0) AS SIGNED) AS pending,
            MIN(x.due_date) AS oldest_due
       FROM (SELECT c.tenancy_id, c.due_date,
                    CAST(c.amount_paise AS SIGNED) - CAST(COALESCE(SUM(a.amount_paise), 0) AS SIGNED) AS owed
               FROM \`rent_charge\` c
               LEFT JOIN \`payment_allocation\` a ON a.charge_id = c.id
              WHERE c.owner_account_id = ? AND c.tenancy_id IN (${tenancyIds.map(() => '?').join(',')})
              GROUP BY c.id) x
      WHERE x.owed > 0
      GROUP BY x.tenancy_id`,
    [today, today, ownerAccountId, ...tenancyIds]
  );
  for (const r of rows) out.set(r.tenancy_id, { overdue_paise: n(r.overdue), pending_paise: n(r.pending), oldest_due_date: r.oldest_due });
  return out;
}

function emptyDue() {
  return { overdue_paise: 0, pending_paise: 0, oldest_due_date: null };
}

function today() {
  return ist.todayIST();
}

module.exports = { n, notFound, pathId, iso, rupees, unitLabel, TENANCY_SELECT, serializeTenancy, dueTotals, emptyDue, today };
