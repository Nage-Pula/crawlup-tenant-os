'use strict';

// Job monthly_statement: on the 1st of every month, 08:00 Asia/Kolkata (02:30 UTC, see deploy/aws/systemd/crawlup-monthly_statement.timer), send each
// owner a WhatsApp summary of the month that just ended. Idempotent: statement_send_log has one row per account and month, and an account with a
// 'sent' row for that month is skipped, so a second run (or a restart) never sends twice. A failed send leaves a 'failed' row that a later run retries.
// One owner's failure never stops the others. When WhatsApp is not set up the job sends nothing and says so in its summary line.
// ctx.month ('YYYY-MM') and ctx.ownerAccountId are for tests and operators. No name, phone number or amount is logged.

const pool = require('../db/pool');
const ist = require('../utils/ist');
const statements = require('../modules/reports/monthlyStatement.service');

async function run(ctx) {
  if (!statements.isConfigured()) return { rows: 0, truncated: false, extra: { skipped: 'not_configured' } };
  const month = ctx.month || ist.addMonths(ist.monthStart(ist.todayIST()), -1).slice(0, 7);
  const deadline = ctx.deadline || Infinity;
  const batchSize = ctx.batchSize || 500;
  const maxRows = ctx.maxRows || 10000;

  let sent = 0; let failed = 0; let skipped = 0; let seen = 0; let truncated = false; let lastId = 0;
  outer: for (;;) {
    const [batch] = await pool.query(
      `SELECT a.\`id\` FROM \`owner_account\` a WHERE a.\`status\` = 'active' AND a.\`id\` > ?${ctx.ownerAccountId ? ' AND a.`id` = ?' : ''}
          AND EXISTS (SELECT 1 FROM \`property\` p WHERE p.\`owner_account_id\` = a.\`id\`) ORDER BY a.\`id\` LIMIT ?`,
      ctx.ownerAccountId ? [lastId, ctx.ownerAccountId, batchSize] : [lastId, batchSize]
    );
    if (batch.length === 0) break;
    for (const a of batch) {
      lastId = a.id;
      if (seen >= maxRows || Date.now() > deadline) { truncated = true; break outer; }
      seen += 1;
      try {
        const r = await statements.sendToOwner(a.id, { month, trigger: 'monthly_job' });
        if (r.sent) sent += 1;
        else if (r.reason === 'send_failed') failed += 1;
        else skipped += 1;
      } catch (err) {
        failed += 1;
        console.error(`monthly_statement account failed code=${err.code || err.name}`);
      }
    }
  }
  return { rows: sent, truncated, extra: { month, accounts: seen, failed, skipped } };
}

module.exports = { run };
