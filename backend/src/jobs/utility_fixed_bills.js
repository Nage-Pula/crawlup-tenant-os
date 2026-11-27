'use strict';

// Job utility_fixed_bills: once a month, for every active utility account charged by a fixed amount, make the month's bill (to review).
// The owner still has to add it to the tenants. Safe to run twice: the month's fixed bill exists once (unique key), so a second run makes nothing.
// ctx.ownerAccountId limits the run to one account (tests, or an operator).

const pool = require('../db/pool');
const { withTransaction } = require('../db/tx');
const ist = require('../utils/ist');
const { createFixedBill } = require('../modules/utilities/bills.service');

async function run(ctx) {
  const deadline = ctx.deadline || Infinity;
  const maxRows = ctx.maxRows || 10000;
  const ym = ist.todayIST().slice(0, 7);
  const [accounts] = await pool.query(
    `SELECT u.*, p.public_id AS property_public_id FROM utility_account u
       JOIN property p ON p.id = u.property_id AND p.owner_account_id = u.owner_account_id
      WHERE u.charge_method = 'fixed' AND u.active = 1 AND p.status = 'active'${ctx.ownerAccountId ? ' AND u.owner_account_id = ?' : ''}
      ORDER BY u.id`,
    ctx.ownerAccountId ? [ctx.ownerAccountId] : []
  );
  let created = 0;
  let truncated = false;
  for (const account of accounts) {
    if (created >= maxRows || Date.now() > deadline) { truncated = true; break; }
    const system = { ownerAccountId: account.owner_account_id, actorUserId: null, actorRole: 'system', ip: null, userAgent: null, requestId: null };
    if (await withTransaction((conn) => createFixedBill(conn, account, ym, system))) created += 1;
  }
  return { rows: created, truncated };
}

module.exports = { run };
