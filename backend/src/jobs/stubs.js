'use strict';

// Reserved jobs: lease_expiry_alerts. (invoice_generation became rent_generation in Brick T1, see rent_generation.js; rent_reminders is built, see rent_reminders.js.)
// run.js prints "not_implemented" for these and never loads this file or the database.
// When built, each must work in small batches with a hard row and time limit, because shared hosting
// has tight memory limits, and must be idempotent so a repeated cron run never double sends.
module.exports = {};
