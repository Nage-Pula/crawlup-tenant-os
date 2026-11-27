'use strict';

const { DB_NAME } = require('../config/env');

// MySQL named locks are server wide, so the database name is part of the lock name (max 64 chars).
function lockName(job) {
  return `${DB_NAME}:job:${job}`.slice(0, 64);
}

async function withJobLock(pool, job, fn) {
  const name = lockName(job);
  const conn = await pool.getConnection();
  try {
    const [[row]] = await conn.query('SELECT GET_LOCK(?, 0) AS got', [name]);
    if (Number(row.got) !== 1) return { locked: true };
    try {
      const result = await fn();
      return { locked: false, result };
    } finally {
      try {
        await conn.query('SELECT RELEASE_LOCK(?)', [name]);
      } catch (_err) {
        // the lock is also released when the connection closes
      }
    }
  } finally {
    conn.release();
  }
}

module.exports = { withJobLock, lockName };
