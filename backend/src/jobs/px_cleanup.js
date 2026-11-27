'use strict';

const pool = require('../db/pool');

// Prunes raw px_analytics_event rows older than 180 days, in small batches, in UTC. Safe to run twice.
const SQL = 'DELETE FROM `px_analytics_event` WHERE `created_at` < UTC_TIMESTAMP() - INTERVAL 180 DAY LIMIT ?';

async function run(ctx) {
  let rows = 0;
  let truncated = false;
  while (true) {
    if (rows >= ctx.maxRows || Date.now() >= ctx.deadline) { truncated = true; break; }
    const limit = Math.min(ctx.batchSize, ctx.maxRows - rows);
    const [result] = await pool.query(SQL, [limit]);
    rows += result.affectedRows;
    if (result.affectedRows < limit) break;
  }
  return { rows, truncated };
}

module.exports = { run };
