'use strict';

// Job rent_generation: for every active tenancy, makes the rent and extra charges that are missing up to the current IST month,
// applies due rent changes and escalations on the way, and applies advance credit to the new charges. It replaces the old
// invoice_generation stub.
//
// Safe to run twice: charges are keyed by (tenancy, kind, extra, period), so a second run makes nothing. Safe next to a payment:
// every tenancy is handled in its own transaction under the same row lock a payment takes.
// Run it once a day, AFTER 00:05 IST, so the new month is already "today" in India (see docs/DEPLOY_MILESWEB.md).
//
// ctx.today (a 'YYYY-MM-DD' IST date) is for tests: it replaces "today". Without it the job uses the IST date of now.
// ctx.ownerAccountId limits the run to one account (tests run files in parallel on one database, and an operator can use it too).

const pool = require('../db/pool');
const { withTransaction } = require('../db/tx');
const ledger = require('../modules/tenancy/ledger');
const ist = require('../utils/ist');

async function run(ctx) {
  const today = ctx.today || ist.todayIST();
  const horizon = ist.monthEnd(today);
  const deadline = ctx.deadline || Infinity;
  const batchSize = ctx.batchSize || 500;
  const maxRows = ctx.maxRows || 10000;
  const accountFilter = ctx.ownerAccountId ? ' AND `owner_account_id` = ?' : '';

  let tenancies = 0;
  let created = 0;
  let escalations = 0;
  let failed = 0;
  let truncated = false;
  let lastId = 0;

  outer: for (;;) {
    const [batch] = await pool.query(
      `SELECT \`id\`, \`owner_account_id\` FROM \`tenancy\` WHERE \`status\` = 'active' AND \`start_date\` <= ? AND \`id\` > ?${accountFilter} ORDER BY \`id\` LIMIT ?`,
      ctx.ownerAccountId ? [horizon, lastId, ctx.ownerAccountId, batchSize] : [horizon, lastId, batchSize]
    );
    if (batch.length === 0) break;
    for (const b of batch) {
      lastId = b.id;
      if (tenancies >= maxRows || Date.now() > deadline) { truncated = true; break outer; }
      tenancies += 1;
      try {
        await withTransaction(async (conn) => {
          const t = await ledger.lockTenancy(conn, b.owner_account_id, 'id', b.id);
          if (!t || t.status !== 'active') return;
          const actor = { ownerAccountId: b.owner_account_id, actorUserId: null, actorRole: 'system', ip: null, userAgent: null, requestId: null };
          const r = await ledger.generateCharges(conn, actor, t, today);
          await ledger.settleCredit(conn, b.owner_account_id, t.id);
          created += r.created;
          escalations += r.escalations;
        });
      } catch (err) {
        // One bad tenancy must not stop the others. Only the error code is logged, never the values.
        failed += 1;
        console.error(`rent_generation tenancy failed code=${err.code || err.name}`);
      }
    }
  }

  if (failed > 0) {
    const err = new Error('some tenancies failed');
    err.code = 'tenancies_failed';
    throw err;
  }
  return { rows: created, truncated, extra: { tenancies, escalations } };
}

module.exports = { run };
