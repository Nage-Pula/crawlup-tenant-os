'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { authError } = require('./errors');

// Password login lockout per phone, independent of the client IP.
// Five failures within 15 minutes lock the phone for 15 minutes. A successful login clears the counter.
// The row is keyed by the normalised phone whether or not an account exists, so the response never reveals which phones exist.
const MAX_FAILURES = 5;
const WINDOW_MINUTES = 15;
const LOCK_MINUTES = 15;

async function assertNotLocked(phone) {
  const [[row]] = await pool.query(
    'SELECT 1 AS locked FROM `login_throttle` WHERE `phone` = ? AND `locked_until` IS NOT NULL AND `locked_until` > UTC_TIMESTAMP() LIMIT 1',
    [phone]
  );
  if (row) throw authError(429, 'too many attempts, try again later');
}

async function recordFailure(phone) {
  await withTransaction(async (conn) => {
    await conn.query(
      'INSERT IGNORE INTO `login_throttle` (`phone`, `failures`, `window_started_at`) VALUES (?, 0, UTC_TIMESTAMP())',
      [phone]
    );
    await conn.query('SELECT `phone` FROM `login_throttle` WHERE `phone` = ? FOR UPDATE', [phone]);
    // failures is assigned first so the window check still sees the old window_started_at.
    await conn.query(
      `UPDATE \`login_throttle\`
          SET \`failures\` = IF(\`window_started_at\` < UTC_TIMESTAMP() - INTERVAL ? MINUTE, 1, \`failures\` + 1),
              \`window_started_at\` = IF(\`window_started_at\` < UTC_TIMESTAMP() - INTERVAL ? MINUTE, UTC_TIMESTAMP(), \`window_started_at\`)
        WHERE \`phone\` = ?`,
      [WINDOW_MINUTES, WINDOW_MINUTES, phone]
    );
    await conn.query(
      'UPDATE `login_throttle` SET `locked_until` = UTC_TIMESTAMP() + INTERVAL ? MINUTE WHERE `phone` = ? AND `failures` >= ?',
      [LOCK_MINUTES, phone, MAX_FAILURES]
    );
  });
}

async function reset(phone) {
  await pool.query('DELETE FROM `login_throttle` WHERE `phone` = ?', [phone]);
}

module.exports = { assertNotLocked, recordFailure, reset, MAX_FAILURES, WINDOW_MINUTES, LOCK_MINUTES };
