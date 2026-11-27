'use strict';

// Job import_cleanup (Brick IM1): a draft import that was never committed is deleted after IMPORT_DRAFT_DAYS (default 7), with all of its rows.
// An upload is parsed in memory and never kept as a file, so the stored rows are all there is to remove. Committed and undone batches stay as the record.
// Safe to run twice. ctx.ownerAccountId limits the run to one account (tests).

const pool = require('../db/pool');

async function run(ctx) {
  const days = Math.max(1, parseInt(process.env.IMPORT_DRAFT_DAYS, 10) || 7);
  const olderThan = ctx.olderThanDays !== undefined ? ctx.olderThanDays : days;
  const params = [olderThan];
  let filter = '';
  if (ctx.ownerAccountId) { filter = ' AND `owner_account_id` = ?'; params.push(ctx.ownerAccountId); }
  const [res] = await pool.query(`DELETE FROM \`import_batch\` WHERE \`status\` = 'draft' AND \`created_at\` < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)${filter}`, params);
  return { rows: res.affectedRows };
}

module.exports = { run };
