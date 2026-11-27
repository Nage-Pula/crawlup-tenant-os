'use strict';

// Job rent_reminders: a WhatsApp rent reminder for every ACTIVE tenancy that has rent unpaid and due today or earlier (IST) and was not
// already reminded today. Intended run: 09:00 Asia/Kolkata (03:30 UTC), see deploy/aws/systemd/rentos-rent_reminders.timer.
//
// Idempotent: rent_reminder_log has one row per tenancy and IST day, and a tenancy with a 'sent' row for today is skipped, so a second
// run (or a manual Remind earlier the same day) never sends twice. A failed send leaves a 'failed' row, which a later run retries.
// A Meta failure never stops the batch (the sender logs whatsapp.reminder_send_failed to system_event_log, then the next tenancy goes on).
// When WhatsApp is not set up in the vault the job sends nothing and says so in its summary line.
// No name, phone number or message is logged. ctx.today ('YYYY-MM-DD') and ctx.ownerAccountId are for tests and operators.

const pool = require('../db/pool');
const ist = require('../utils/ist');
const reminders = require('../modules/tenancy/reminders.service');

async function run(ctx) {
  const today = ctx.today || ist.todayIST();
  const deadline = ctx.deadline || Infinity;
  const batchSize = ctx.batchSize || 500;
  const maxRows = ctx.maxRows || 10000;

  if (!reminders.isConfigured()) return { rows: 0, truncated: false, extra: { skipped: 'not_configured' } };

  const accountFilter = ctx.ownerAccountId ? ' AND x.`owner_account_id` = ?' : '';
  let candidates = 0;
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let truncated = false;
  let lastId = 0;

  outer: for (;;) {
    // x: one row per unpaid charge due by today of an active tenancy. Grouped on the charge primary key, so ONLY_FULL_GROUP_BY holds.
    const [batch] = await pool.query(
      `SELECT DISTINCT x.\`tenancy_id\`, x.\`owner_account_id\`
         FROM (SELECT c.\`id\`, c.\`tenancy_id\`, c.\`owner_account_id\`, CAST(COALESCE(SUM(a.\`amount_paise\`), 0) AS SIGNED) AS paid, c.\`amount_paise\`
                 FROM \`rent_charge\` c
                 JOIN \`tenancy\` t ON t.\`id\` = c.\`tenancy_id\` AND t.\`owner_account_id\` = c.\`owner_account_id\`
                 LEFT JOIN \`payment_allocation\` a ON a.\`charge_id\` = c.\`id\`
                WHERE t.\`status\` = 'active' AND c.\`due_date\` <= ? AND c.\`tenancy_id\` > ?
                GROUP BY c.\`id\`
               HAVING paid < c.\`amount_paise\`) x
        WHERE NOT EXISTS (SELECT 1 FROM \`rent_reminder_log\` l WHERE l.\`tenancy_id\` = x.\`tenancy_id\` AND l.\`reminded_on\` = ? AND l.\`status\` = 'sent')${accountFilter}
        ORDER BY x.\`tenancy_id\` LIMIT ?`,
      ctx.ownerAccountId ? [today, lastId, today, ctx.ownerAccountId, batchSize] : [today, lastId, today, batchSize]
    );
    if (batch.length === 0) break;
    for (const b of batch) {
      lastId = b.tenancy_id;
      if (candidates >= maxRows || Date.now() > deadline) { truncated = true; break outer; }
      candidates += 1;
      try {
        const r = await reminders.remindTenancy(b.owner_account_id, b.tenancy_id, { onlyDue: true, trigger: 'daily_job', today });
        if (r.sent) sent += 1;
        else if (r.reason === 'send_failed') failed += 1;
        else skipped += 1;
      } catch (err) {
        failed += 1;
        console.error(`rent_reminders tenancy failed code=${err.code || err.name}`);
      }
    }
  }

  // Failed sends are already in system_event_log and do not fail the job (the next run retries them), so the exit code stays 0.
  return { rows: sent, truncated, extra: { candidates, failed, skipped } };
}

module.exports = { run };
