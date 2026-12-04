'use strict';

// Usage: node src/jobs/run.js <jobName>
// Exit code 0 on success (including "skipped, another run holds the lock"), non zero on failure.
// Output is one line per run with the job name, rows handled and duration. No personal data is logged.

const JOBS = {
  otp_cleanup:         { module: './otp_cleanup',         timeLimitSeconds: 50 },
  db_backup:           { module: './db_backup',           timeLimitSeconds: 600 },
  rent_reminders:      { module: './rent_reminders',      timeLimitSeconds: 600 },
  rent_generation:     { module: './rent_generation',     timeLimitSeconds: 300 },
  lease_expiry_alerts: { module: './stubs', stub: true },
  screenshot_cleanup:  { module: './screenshot_cleanup',  timeLimitSeconds: 300 },
  utility_fixed_bills: { module: './utility_fixed_bills', timeLimitSeconds: 300 },
  import_cleanup:      { module: './import_cleanup',      timeLimitSeconds: 120 },
  px_cleanup:          { module: './px_cleanup',          timeLimitSeconds: 120 },
  monthly_statement:   { module: './monthly_statement',   timeLimitSeconds: 600 },
  sla_notifier:        { module: './sla_notifier',        timeLimitSeconds: 300 },
};

function line(fields) {
  const parts = Object.entries(fields).map(([k, v]) => `${k}=${v}`);
  return `${parts.join(' ')} at=${new Date().toISOString()}`;
}

function intFromEnv(name, fallback) {
  const n = parseInt(process.env[name], 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

async function main() {
  const startedAt = Date.now();
  const name = process.argv[2];
  const def = JOBS[name];

  if (!def) {
    console.error(`usage: node src/jobs/run.js <job>. Jobs: ${Object.keys(JOBS).join(', ')}`);
    return 2;
  }

  if (def.stub) {
    console.log(line({ job: name, status: 'not_implemented', rows: 0, durationMs: Date.now() - startedAt }));
    return 0;
  }

  const timeLimitMs = intFromEnv('JOB_TIME_LIMIT_SECONDS', def.timeLimitSeconds) * 1000;
  const ctx = {
    name,
    deadline: startedAt + timeLimitMs,
    timeLimitMs,
    batchSize: intFromEnv('JOB_BATCH_SIZE', 500),
    maxRows: intFromEnv('JOB_MAX_ROWS', 10000),
  };

  const watchdog = setTimeout(() => {
    console.error(line({ job: name, status: 'failed', error: 'time_limit_exceeded', durationMs: Date.now() - startedAt }));
    process.exit(1);
  }, timeLimitMs + 5000);

  const pool = require('../db/pool');
  const { withJobLock } = require('./lock');
  const job = require(def.module);

  let code = 0;
  try {
    const outcome = await withJobLock(pool, name, () => job.run(ctx));
    if (outcome.locked) {
      console.log(line({ job: name, status: 'skipped_locked', rows: 0, durationMs: Date.now() - startedAt }));
    } else {
      const { rows, truncated, extra } = outcome.result;
      console.log(line({ job: name, status: 'ok', rows, truncated: truncated ? 1 : 0, ...(extra || {}), durationMs: Date.now() - startedAt }));
    }
  } catch (err) {
    console.error(line({ job: name, status: 'failed', error: (err && (err.code || err.name)) || 'error', durationMs: Date.now() - startedAt }));
    code = 1;
  } finally {
    clearTimeout(watchdog);
    try {
      await pool.end();
    } catch (_err) {
      // ignore
    }
  }
  return code;
}

main().then((code) => process.exit(code));
