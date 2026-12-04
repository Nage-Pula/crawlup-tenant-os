'use strict';

// Job rent_reminders: the automatic rent reminders every host sets up under Account > Rent reminders (days before the due date, how many messages in the
// 72 hours from the due date, an optional daily nudge after that). RUN IT EVERY HOUR: the schedule decides, per tenancy, whether a slot is due now
// (src/modules/tenancy/reminderSchedule.service.js). Idempotent: a slot is written to rent_reminder_slot and never sent twice, and a slot the job missed by
// more than 6 hours is skipped. A Meta failure never stops the batch. With WhatsApp not set up in the vault it sends nothing and says so.
// No name, phone number or message is logged. ctx.now (a Date) and ctx.ownerAccountId are for tests and operators.

const reminders = require('../modules/tenancy/reminders.service');
const schedule = require('../modules/tenancy/reminderSchedule.service');

async function run(ctx) {
  if (!reminders.isConfigured()) return { rows: 0, truncated: false, extra: { skipped: 'not_configured' } };
  const r = await schedule.run({ now: ctx.now || new Date(), ownerAccountId: ctx.ownerAccountId || null, deadline: ctx.deadline || Infinity, batchSize: ctx.batchSize || 200, maxRows: ctx.maxRows || 10000 });
  return { rows: r.sent, truncated: r.truncated, extra: { candidates: r.candidates, failed: r.failed, skipped: r.skipped } };
}

module.exports = { run };
