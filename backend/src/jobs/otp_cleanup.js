'use strict';

const pool = require('../db/pool');

// Deletes expired data in small batches, in UTC. Safe to run twice: a second run finds nothing left.
//   otp_code        rows created more than 24 hours ago
//   auth_otp_code   rows created more than 24 hours ago (the WhatsApp codes)
//   login_throttle  rows with no active lock whose failure window started more than 24 hours ago
// rows in the log line is the total of both. The row and time limits are shared.
const STEPS = [
  'DELETE FROM `otp_code` WHERE `created_at` < UTC_TIMESTAMP() - INTERVAL 24 HOUR LIMIT ?',
  'DELETE FROM `auth_otp_code` WHERE `created_at` < UTC_TIMESTAMP() - INTERVAL 24 HOUR LIMIT ?',
  'DELETE FROM `login_throttle` WHERE (`locked_until` IS NULL OR `locked_until` <= UTC_TIMESTAMP()) AND `window_started_at` < UTC_TIMESTAMP() - INTERVAL 24 HOUR LIMIT ?',
];

async function run(ctx) {
  let rows = 0;
  let truncated = false;

  for (const sql of STEPS) {
    while (true) {
      if (rows >= ctx.maxRows || Date.now() >= ctx.deadline) {
        truncated = true;
        break;
      }
      const limit = Math.min(ctx.batchSize, ctx.maxRows - rows);
      const [result] = await pool.query(sql, [limit]);
      rows += result.affectedRows;
      if (result.affectedRows < limit) break;
    }
    if (truncated) break;
  }

  return { rows, truncated };
}

module.exports = { run };
