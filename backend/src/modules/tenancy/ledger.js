'use strict';

// The rent ledger of one tenancy: charges, advance credit, allocation of payments, deposit and receipt numbers.
// Every function takes the transaction connection (conn). The caller has locked the tenancy row (lockTenancy) first,
// so two requests for the same tenancy can never interleave. Money is integer paise, dates are IST 'YYYY-MM-DD' text.
//
// Model in one paragraph. A tenancy gets one rent charge per month (and one per extra per month). A rent payment is
// allocated to the oldest due charges first. Whatever is left of a payment is its advance credit: payment amount minus
// its allocations. New charges (and charges freed by a reversal) consume available credit at once, oldest payment first,
// so "credit above 0" and "a charge still unpaid" never exist together. A rent_refund payment takes credit back out.

const { newPublicId } = require('../../utils/ids');
const ist = require('../../utils/ist');
const { prorate, gstOn, increaseBy, allocationSplit } = require('../../utils/rentMath');
const audit = require('../audit/audit.service');
const { ACTIONS } = require('../audit/actions');

const n = (v) => Number(v);

// Locks the tenancy row and returns it with the property it belongs to. null when it is not in the account.
async function lockTenancy(conn, ownerAccountId, column, value) {
  if (column !== 'public_id' && column !== 'id') throw new Error('unsafe column');
  const [[t]] = await conn.query(
    `SELECT * FROM \`tenancy\` WHERE \`${column}\` = ? AND \`owner_account_id\` = ? LIMIT 1 FOR UPDATE`,
    [value, ownerAccountId]
  );
  if (!t) return null;
  const [[p]] = await conn.query('SELECT `public_id`, `name` FROM `property` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [t.property_id, ownerAccountId]);
  t.property_public_id = p ? p.public_id : null;
  t.property_name = p ? p.name : null;
  return t;
}

function dueDateIn(periodStart, dueDay) {
  return ist.addDays(periodStart, dueDay - 1);
}

async function insertCharge(conn, ownerAccountId, c) {
  const [res] = await conn.query(
    `INSERT INTO \`rent_charge\`
       (\`public_id\`, \`owner_account_id\`, \`tenancy_id\`, \`extra_id\`, \`kind\`, \`period_start\`, \`period_end\`, \`due_date\`,
        \`days_in_period\`, \`days_charged\`, \`full_paise\`, \`base_paise\`, \`gst_paise\`, \`amount_paise\`, \`description\`)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE \`id\` = \`id\``,
    [newPublicId(), ownerAccountId, c.tenancy_id, c.extra_id || null, c.kind, c.period_start, c.period_end, c.due_date,
      c.days_in_period, c.days_charged, c.full_paise, c.base_paise, c.gst_paise, c.amount_paise, c.description || null]
  );
  return res.affectedRows === 1;
}

// Makes every charge that is missing, from the month of the move in to the current IST month (or the month of the move out).
// Applies due rent changes and escalations on the way, in period order, and keeps the tenancy row in step.
// Existing charges are never rewritten here. Idempotent: a second call creates nothing.
// actorCtx is the audit context (the request, or a system context for the job).
async function generateCharges(conn, actorCtx, t, today) {
  const ownerAccountId = t.owner_account_id;
  const startMonth = ist.monthStart(t.start_date);
  let lastMonth = ist.monthStart(today);
  if (t.end_date) lastMonth = ist.minDate(lastMonth, ist.monthStart(t.end_date));
  const result = { created: 0, escalations: 0 };
  if (startMonth > lastMonth) return result;

  const [extras] = await conn.query('SELECT * FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `owner_account_id` = ? ORDER BY `id`', [t.id, ownerAccountId]);
  const [existingRows] = await conn.query('SELECT `kind`, `extra_key`, `period_start` FROM `rent_charge` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [t.id, ownerAccountId]);
  const existing = new Set(existingRows.map((r) => `${r.kind}|${n(r.extra_key)}|${r.period_start}`));
  const [changes] = await conn.query(
    'SELECT * FROM `tenancy_rent_change` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `applied_at` IS NULL ORDER BY `effective_period`, `id`',
    [t.id, ownerAccountId]
  );

  let rent = n(t.rent_paise);
  let nextEscalation = t.next_escalation_on || null;
  const escalationOn = n(t.escalation_enabled) === 1 && n(t.escalation_pct_bps) > 0;
  const cycle = Math.max(1, n(t.escalation_cycle_months));
  const gstRate = n(t.gst_enabled) === 1 ? n(t.gst_rate_bps) : 0;
  const prorationOn = n(t.proration_enabled) === 1;
  const appliedChangeIds = [];

  for (const ps of ist.listMonthStarts(startMonth, lastMonth)) {
    const pe = ist.monthEnd(ps);
    const dim = ist.daysInMonthOf(ps);
    const from = ist.maxDate(ps, t.start_date);
    const to = t.end_date ? ist.minDate(pe, t.end_date) : pe;
    if (from > to) continue;
    const dueBase = dueDateIn(ps, n(t.due_day));

    if (!existing.has(`rent|0|${ps}`)) {
      for (const ch of changes) {
        if (!ch.done && ch.effective_period <= ps) {
          rent = n(ch.new_rent_paise);
          ch.done = true;
          appliedChangeIds.push(ch.id);
        }
      }
      if (escalationOn && nextEscalation) {
        while (nextEscalation <= ps) {
          const before = rent;
          rent += increaseBy(rent, n(t.escalation_pct_bps));
          const due = nextEscalation;
          nextEscalation = ist.addMonths(nextEscalation, cycle);
          result.escalations += 1;
          await audit.recordStrict(actorCtx, {
            action: ACTIONS.TENANCY_RENT_ESCALATED, entityType: 'tenancy', entityPublicId: t.public_id, propertyPublicId: t.property_public_id,
            summary: `Rent raised automatically by ${n(t.escalation_pct_bps) / 100} percent from the period starting ${ps} (escalation due ${due})`,
            changes: { rent_paise: { from: before, to: rent }, next_escalation_on: { from: due, to: nextEscalation } },
          }, conn);
        }
      }
      const days = prorationOn ? ist.diffDays(from, to) + 1 : dim;
      const base = prorate(rent, days, dim);
      const gst = gstOn(base, gstRate);
      const made = await insertCharge(conn, ownerAccountId, {
        tenancy_id: t.id, kind: 'rent', period_start: ps, period_end: pe, due_date: ist.maxDate(dueBase, from),
        days_in_period: dim, days_charged: days, full_paise: rent, base_paise: base, gst_paise: gst, amount_paise: base + gst, description: 'Rent',
      });
      if (made) result.created += 1;
    }

    for (const x of extras) {
      if (existing.has(`extra|${x.id}|${ps}`)) continue;
      const xEnd = x.end_date || null;
      if (n(x.active) !== 1 && !xEnd) continue;
      if (x.start_date > pe || (xEnd && xEnd < ps)) continue;
      const wFrom = ist.maxDate(from, x.start_date);
      const wTo = xEnd ? ist.minDate(to, xEnd) : to;
      if (wFrom > wTo) continue;
      const prorated = prorationOn && n(x.prorate) === 1;
      const days = prorated ? ist.diffDays(wFrom, wTo) + 1 : dim;
      const base = prorate(n(x.amount_paise), days, dim);
      const gst = gstOn(base, gstRate);
      const made = await insertCharge(conn, ownerAccountId, {
        tenancy_id: t.id, extra_id: x.id, kind: 'extra', period_start: ps, period_end: pe, due_date: ist.maxDate(dueBase, wFrom),
        days_in_period: dim, days_charged: days, full_paise: n(x.amount_paise), base_paise: base, gst_paise: gst, amount_paise: base + gst, description: x.name,
      });
      if (made) result.created += 1;
    }
  }

  if (rent !== n(t.rent_paise) || nextEscalation !== (t.next_escalation_on || null)) {
    await conn.query('UPDATE `tenancy` SET `rent_paise` = ?, `next_escalation_on` = ? WHERE `id` = ? AND `owner_account_id` = ?', [rent, nextEscalation, t.id, ownerAccountId]);
    t.rent_paise = rent;
    t.next_escalation_on = nextEscalation;
  }
  if (appliedChangeIds.length > 0) {
    await conn.query(`UPDATE \`tenancy_rent_change\` SET \`applied_at\` = UTC_TIMESTAMP() WHERE \`id\` IN (${appliedChangeIds.map(() => '?').join(',')})`, appliedChangeIds);
  }
  return result;
}

// Charges with something still to pay, oldest first. outstanding = amount minus every allocation on the charge.
async function outstandingCharges(conn, ownerAccountId, tenancyId) {
  const [rows] = await conn.query(
    `SELECT c.\`id\`, c.\`public_id\`, c.\`kind\`, c.\`description\`, c.\`period_start\`, c.\`due_date\`, c.\`amount_paise\`, c.\`gst_paise\`,
            CAST(COALESCE(SUM(a.\`amount_paise\`), 0) AS SIGNED) AS paid
       FROM \`rent_charge\` c
       LEFT JOIN \`payment_allocation\` a ON a.\`charge_id\` = c.\`id\`
      WHERE c.\`tenancy_id\` = ? AND c.\`owner_account_id\` = ?
      GROUP BY c.\`id\`
     HAVING paid < c.\`amount_paise\`
      ORDER BY c.\`due_date\`, c.\`period_start\`, c.\`id\``,
    [tenancyId, ownerAccountId]
  );
  return rows.map((r) => ({ ...r, amount_paise: n(r.amount_paise), gst_paise: n(r.gst_paise), paid: n(r.paid), outstanding: n(r.amount_paise) - n(r.paid) }));
}

// The advance credit, payment by payment, oldest first: what each recorded rent payment has not yet been applied to,
// less the rent refunds already paid out (taken from the oldest credit first). total is the net credit of the tenancy.
async function creditPool(conn, ownerAccountId, tenancyId) {
  const [rows] = await conn.query(
    `SELECT p.\`id\`, CAST(p.\`amount_paise\` AS SIGNED) - CAST(COALESCE(SUM(a.\`amount_paise\`), 0) AS SIGNED) AS unallocated
       FROM \`payment\` p
       LEFT JOIN \`payment_allocation\` a ON a.\`payment_id\` = p.\`id\`
      WHERE p.\`tenancy_id\` = ? AND p.\`owner_account_id\` = ? AND p.\`kind\` = 'rent' AND p.\`status\` = 'recorded'
      GROUP BY p.\`id\`
      ORDER BY p.\`paid_on\`, p.\`id\``,
    [tenancyId, ownerAccountId]
  );
  const [[refund]] = await conn.query(
    `SELECT CAST(COALESCE(SUM(\`amount_paise\`), 0) AS SIGNED) AS total FROM \`payment\`
      WHERE \`tenancy_id\` = ? AND \`owner_account_id\` = ? AND \`kind\` = 'rent_refund' AND \`status\` = 'recorded'`,
    [tenancyId, ownerAccountId]
  );
  let refundLeft = n(refund.total);
  const pool = [];
  let total = 0;
  for (const r of rows) {
    const un = n(r.unallocated);
    const take = Math.min(un, refundLeft);
    refundLeft -= take;
    const available = un - take;
    total += available;
    if (available > 0) pool.push({ payment_id: r.id, available });
  }
  return { pool, total: total - refundLeft };
}

async function writeAllocation(conn, ownerAccountId, paymentId, charge, amount) {
  const split = allocationSplit(amount, charge.gst_paise, charge.amount_paise);
  await conn.query(
    `INSERT INTO \`payment_allocation\` (\`owner_account_id\`, \`payment_id\`, \`charge_id\`, \`amount_paise\`, \`base_paise\`, \`gst_paise\`)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE \`amount_paise\` = \`amount_paise\` + VALUES(\`amount_paise\`),
                             \`base_paise\` = \`base_paise\` + VALUES(\`base_paise\`), \`gst_paise\` = \`gst_paise\` + VALUES(\`gst_paise\`)`,
    [ownerAccountId, paymentId, charge.id, amount, split.base_paise, split.gst_paise]
  );
  return split;
}

// Applies available advance credit to unpaid charges, oldest charge first, oldest payment first. Returns the paise applied.
async function settleCredit(conn, ownerAccountId, tenancyId) {
  const { pool } = await creditPool(conn, ownerAccountId, tenancyId);
  if (pool.length === 0) return 0;
  const charges = await outstandingCharges(conn, ownerAccountId, tenancyId);
  let applied = 0;
  let ci = 0;
  for (const credit of pool) {
    let left = credit.available;
    while (left > 0 && ci < charges.length) {
      const charge = charges[ci];
      const amount = Math.min(left, charge.outstanding);
      await writeAllocation(conn, ownerAccountId, credit.payment_id, charge, amount);
      charge.outstanding -= amount;
      left -= amount;
      applied += amount;
      if (charge.outstanding === 0) ci += 1;
    }
    if (ci >= charges.length) break;
  }
  return applied;
}

// A new rent payment: allocates to the oldest unpaid charges first and returns the plan. Nothing is written here,
// because the payment row (with its receipt snapshot) must exist before the allocation rows that point at it.
async function planAllocation(conn, ownerAccountId, tenancyId, amount) {
  const charges = await outstandingCharges(conn, ownerAccountId, tenancyId);
  const lines = [];
  let left = amount;
  for (const charge of charges) {
    if (left === 0) break;
    const take = Math.min(left, charge.outstanding);
    const split = allocationSplit(take, charge.gst_paise, charge.amount_paise);
    lines.push({ charge, amount_paise: take, base_paise: split.base_paise, gst_paise: split.gst_paise });
    left -= take;
  }
  return { lines, allocated: amount - left, credit: left };
}

async function writePlan(conn, ownerAccountId, paymentId, plan) {
  for (const line of plan.lines) {
    await conn.query(
      `INSERT INTO \`payment_allocation\` (\`owner_account_id\`, \`payment_id\`, \`charge_id\`, \`amount_paise\`, \`base_paise\`, \`gst_paise\`) VALUES (?, ?, ?, ?, ?, ?)`,
      [ownerAccountId, paymentId, line.charge.id, line.amount_paise, line.base_paise, line.gst_paise]
    );
  }
}

// Master Sheet: sets the amount of one extra charge (a typed bill such as water) of a month. The caller has checked that nothing paid on it
// is more than the new amount. Only the amount columns change; period, due date and the link to the extra stay.
async function setExtraChargeAmount(conn, ownerAccountId, chargeId, base, gst) {
  await conn.query('UPDATE `rent_charge` SET `full_paise` = ?, `base_paise` = ?, `gst_paise` = ?, `amount_paise` = ? WHERE `id` = ? AND `owner_account_id` = ? AND `kind` = \'extra\'', [base, base, gst, base + gst, chargeId, ownerAccountId]);
}

// Deposit: paid in, refunded out, kept as deductions at move out. held = paid minus refunded minus deducted.
async function depositState(conn, ownerAccountId, tenancyId) {
  const [rows] = await conn.query(
    `SELECT \`kind\`, CAST(COALESCE(SUM(\`amount_paise\`), 0) AS SIGNED) AS total FROM \`payment\`
      WHERE \`tenancy_id\` = ? AND \`owner_account_id\` = ? AND \`status\` = 'recorded' AND \`kind\` IN ('deposit', 'deposit_refund')
      GROUP BY \`kind\``,
    [tenancyId, ownerAccountId]
  );
  const [[ded]] = await conn.query(
    'SELECT CAST(COALESCE(SUM(`amount_paise`), 0) AS SIGNED) AS total FROM `tenancy_deposit_deduction` WHERE `tenancy_id` = ? AND `owner_account_id` = ?',
    [tenancyId, ownerAccountId]
  );
  // A deposit already held from before the app (Brick IM1) counts as held, never as a payment: no receipt, not collected.
  const [[opening]] = await conn.query(
    'SELECT CAST(COALESCE(SUM(`amount_paise`), 0) AS SIGNED) AS total FROM `opening_entry` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `kind` = \'deposit_held\'',
    [tenancyId, ownerAccountId]
  );
  const by = Object.fromEntries(rows.map((r) => [r.kind, n(r.total)]));
  const paid = (by.deposit || 0) + n(opening.total);
  const refunded = by.deposit_refund || 0;
  const deducted = n(ded.total);
  return { paid_paise: paid, refunded_paise: refunded, deducted_paise: deducted, held_paise: paid - refunded - deducted };
}

// The next receipt number of the account. The counter row is locked FOR UPDATE until the transaction ends, so numbers are
// strictly increasing, and a rollback gives the number back (no gaps).
async function nextReceiptNo(conn, ownerAccountId) {
  await conn.query('INSERT INTO `receipt_counter` (`owner_account_id`, `last_no`) VALUES (?, 0) ON DUPLICATE KEY UPDATE `last_no` = `last_no`', [ownerAccountId]);
  const [[row]] = await conn.query('SELECT `last_no` FROM `receipt_counter` WHERE `owner_account_id` = ? FOR UPDATE', [ownerAccountId]);
  const next = n(row.last_no) + 1;
  await conn.query('UPDATE `receipt_counter` SET `last_no` = ? WHERE `owner_account_id` = ?', [next, ownerAccountId]);
  return next;
}

// What a person sees for one charge. due before today and unpaid is overdue, due today or later and unpaid is pending,
// part paid but not yet due is partial, a charge restated to 0 on move out is void.
function chargeStatus({ amount_paise: amount, outstanding, due_date: due }, today) {
  if (amount === 0) return 'void';
  if (outstanding === 0) return 'paid';
  if (due < today) return 'overdue';
  return outstanding < amount ? 'partial' : 'pending';
}

// Move out. Charges of the month the tenant leaves are cut to the days lived (when proration is on), charges of later months
// go to 0. Only ever lowers a charge. Allocations that no longer fit are taken back from the newest payment first and
// become advance credit, which must then be refunded or applied. Returns how many charges changed.
async function restateForMoveOut(conn, t, endDate) {
  const ownerAccountId = t.owner_account_id;
  const prorationOn = n(t.proration_enabled) === 1;
  const gstRate = n(t.gst_enabled) === 1 ? n(t.gst_rate_bps) : 0;
  const [charges] = await conn.query('SELECT * FROM `rent_charge` WHERE `tenancy_id` = ? AND `owner_account_id` = ? ORDER BY `period_start`, `id`', [t.id, ownerAccountId]);
  const [extras] = await conn.query('SELECT * FROM `tenancy_extra` WHERE `tenancy_id` = ? AND `owner_account_id` = ?', [t.id, ownerAccountId]);
  const extraById = new Map(extras.map((x) => [x.id, x]));
  let changed = 0;
  for (const c of charges) {
    // A utility charge is what was really used, whatever day the tenant leaves: it is never cut to the days lived (Brick E1).
    if (c.kind === 'utility' || c.kind === 'opening') continue;
    let days;
    if (c.period_start > endDate) {
      days = 0;
    } else {
      const x = c.extra_id ? extraById.get(c.extra_id) : null;
      const prorated = prorationOn && (!x || n(x.prorate) === 1);
      if (!prorated || endDate >= c.period_end) continue;
      const from = ist.maxDate(c.period_start, ist.maxDate(t.start_date, x ? x.start_date : t.start_date));
      let to = ist.minDate(c.period_end, endDate);
      if (x && x.end_date) to = ist.minDate(to, x.end_date);
      days = to < from ? 0 : ist.diffDays(from, to) + 1;
    }
    if (days >= n(c.days_charged)) continue;
    const base = prorate(n(c.full_paise), days, n(c.days_in_period));
    const gst = gstOn(base, gstRate);
    const amount = base + gst;
    if (amount >= n(c.amount_paise)) continue;
    await conn.query(
      'UPDATE `rent_charge` SET `days_charged` = ?, `base_paise` = ?, `gst_paise` = ?, `amount_paise` = ? WHERE `id` = ? AND `owner_account_id` = ?',
      [days, base, gst, amount, c.id, ownerAccountId]
    );
    changed += 1;

    const [allocs] = await conn.query('SELECT `id`, `amount_paise` FROM `payment_allocation` WHERE `charge_id` = ? AND `owner_account_id` = ? ORDER BY `payment_id` DESC', [c.id, ownerAccountId]);
    let over = allocs.reduce((s, a) => s + n(a.amount_paise), 0) - amount;
    for (const a of allocs) {
      if (over <= 0) break;
      const cut = Math.min(over, n(a.amount_paise));
      const keep = n(a.amount_paise) - cut;
      over -= cut;
      if (keep === 0) {
        await conn.query('DELETE FROM `payment_allocation` WHERE `id` = ? AND `owner_account_id` = ?', [a.id, ownerAccountId]);
      } else {
        const split = allocationSplit(keep, gst, amount);
        await conn.query('UPDATE `payment_allocation` SET `amount_paise` = ?, `base_paise` = ?, `gst_paise` = ? WHERE `id` = ? AND `owner_account_id` = ?', [keep, split.base_paise, split.gst_paise, a.id, ownerAccountId]);
      }
    }
  }
  return changed;
}

// Puts the opening balance of a tenancy (Brick POL1) into the ledger: a deposit already held (opening_entry, no receipt) and money still
// owed (a rent_charge of kind opening on the start date). Safe to run again and to run twice at once: the tenancy row is locked, and both
// rows have a unique key, so a second run finds them and makes nothing. Returns what exists after the run.
async function applyOpening(conn, ownerAccountId, tenancyId) {
  const [[t]] = await conn.query('SELECT * FROM `tenancy` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1 FOR UPDATE', [tenancyId, ownerAccountId]);
  if (!t) return null;
  const deposit = n(t.opening_deposit_paise || 0);
  const due = n(t.opening_due_paise || 0);
  let created = 0;
  // The tenancy row is locked, so looking first and then writing can not race (the looks are locking reads, so they see what a waiting twin just wrote). The unique keys stay as a second guard.
  if (deposit > 0) {
    const [[have]] = await conn.query('SELECT 1 AS x FROM `opening_entry` WHERE `tenancy_id` = ? AND `kind` = \'deposit_held\' LIMIT 1 FOR UPDATE', [t.id]);
    if (!have) {
      await conn.query('INSERT INTO `opening_entry` (`public_id`, `owner_account_id`, `tenancy_id`, `kind`, `amount_paise`) VALUES (?, ?, ?, \'deposit_held\', ?)', [newPublicId(), ownerAccountId, t.id, deposit]);
      created += 1;
    }
  }
  if (due > 0) {
    const [[have]] = await conn.query('SELECT 1 AS x FROM `rent_charge` WHERE `tenancy_id` = ? AND `kind` = \'opening\' LIMIT 1 FOR UPDATE', [t.id]);
    if (!have) {
      await conn.query(
        `INSERT INTO \`rent_charge\` (\`public_id\`, \`owner_account_id\`, \`tenancy_id\`, \`kind\`, \`period_start\`, \`period_end\`, \`due_date\`, \`days_in_period\`, \`days_charged\`, \`full_paise\`, \`base_paise\`, \`gst_paise\`, \`amount_paise\`, \`description\`)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, 0, ?, 'Opening balance, before CrawlUP')`,
        [newPublicId(), ownerAccountId, t.id, 'opening', t.start_date, t.start_date, t.start_date, due, due, due]);
      created += 1;
    }
  }
  const wasPending = !t.opening_applied_at;
  if (wasPending && (deposit > 0 || due > 0)) await conn.query('UPDATE `tenancy` SET `opening_applied_at` = UTC_TIMESTAMP() WHERE `id` = ?', [t.id]);
  return { deposit_paise: deposit, due_paise: due, created, already: !wasPending || created === 0 };
}

module.exports = {
  applyOpening,
  lockTenancy, generateCharges, outstandingCharges, creditPool, settleCredit, planAllocation, writePlan, writeAllocation,
  setExtraChargeAmount, depositState, nextReceiptNo, chargeStatus, restateForMoveOut, dueDateIn,
};
