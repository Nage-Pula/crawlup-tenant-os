'use strict';

const pool = require('./pool');

const MAX_ATTEMPTS = 3;

function isDeadlock(err) {
  return Boolean(err) && (err.errno === 1213 || err.code === 'ER_LOCK_DEADLOCK');
}

async function attempt(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_rollbackErr) {
      // The original error is the one worth reporting.
    }
    throw err;
  } finally {
    conn.release();
  }
}

// Runs fn(conn) in one transaction. Commits when fn resolves, rolls back and rethrows when it throws.
// When MySQL picks this transaction as the victim of a deadlock (error 1213) the whole attempt has already been rolled back,
// so it is run again from the start, up to 3 attempts in all. fn must therefore only touch the database through conn.
async function withTransaction(fn) {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt(fn);
    } catch (err) {
      if (!isDeadlock(err) || n >= MAX_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20 * n + Math.floor(Math.random() * 30)));
    }
  }
}

module.exports = { withTransaction };
