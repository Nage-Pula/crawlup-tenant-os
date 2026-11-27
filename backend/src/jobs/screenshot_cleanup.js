'use strict';

// Job screenshot_cleanup: a payment screenshot is kept 90 days after the owner decided (approved), 30 days for a rejected claim.
// After that the file is deleted and screenshot_key is set to NULL. The submission row itself (UTR, amount, decision) stays.
// Safe to run twice: a row whose key is already NULL is not selected, and deleting a file that is already gone is not an error.
// ctx.ownerAccountId limits the run to one account (tests run files in parallel on one database).

const pool = require('../db/pool');
const { getStorage } = require('../storage');

const KEEP_DAYS_DECIDED = 90;
const KEEP_DAYS_REJECTED = 30;

async function run(ctx) {
  const deadline = ctx.deadline || Infinity;
  const batchSize = ctx.batchSize || 500;
  const maxRows = ctx.maxRows || 10000;
  const accountFilter = ctx.ownerAccountId ? ' AND `owner_account_id` = ?' : '';
  const storage = getStorage();

  let deleted = 0;
  let failed = 0;
  let truncated = false;
  let lastId = 0;

  outer: for (;;) {
    const params = [lastId, KEEP_DAYS_REJECTED, KEEP_DAYS_DECIDED];
    if (ctx.ownerAccountId) params.push(ctx.ownerAccountId);
    params.push(batchSize);
    const [batch] = await pool.query(
      `SELECT \`id\`, \`owner_account_id\`, \`screenshot_key\` FROM \`payment_submission\`
        WHERE \`id\` > ? AND \`screenshot_key\` IS NOT NULL AND \`decided_at\` IS NOT NULL
          AND \`decided_at\` < DATE_SUB(UTC_TIMESTAMP(), INTERVAL IF(\`status\` = 'rejected', ?, ?) DAY)${accountFilter}
        ORDER BY \`id\` LIMIT ?`,
      params
    );
    if (batch.length === 0) break;
    for (const row of batch) {
      lastId = row.id;
      if (deleted >= maxRows || Date.now() > deadline) { truncated = true; break outer; }
      try {
        await storage.delete(row.screenshot_key);
        await pool.query('UPDATE `payment_submission` SET `screenshot_key` = NULL WHERE `id` = ? AND `owner_account_id` = ?', [row.id, row.owner_account_id]);
        deleted += 1;
      } catch (err) {
        failed += 1;
        console.error(`screenshot_cleanup failed code=${err.code || err.name}`);
      }
    }
  }

  if (failed > 0) {
    const err = new Error('some screenshots could not be deleted');
    err.code = 'deletes_failed';
    throw err;
  }
  return { rows: deleted, truncated };
}

module.exports = { run, KEEP_DAYS_DECIDED, KEEP_DAYS_REJECTED };
