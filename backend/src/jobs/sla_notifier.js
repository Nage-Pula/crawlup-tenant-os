'use strict';

// Job sla_notifier: every 15 minutes (deploy/aws/systemd/crawlup-sla_notifier.timer). Nudges the host and the tenant about open tickets on the interval of
// the ticket's priority (P1 every hour, P2 every 3 hours, P3 every 6 hours), flags tickets past their SLA, and leaves resolved and closed ones alone.
// Safe to run twice: each ticket's nudge is claimed with one UPDATE. No name, phone number or message text is logged.

const tickets = require('../modules/tenantapp/ticket.service');

async function run(ctx) {
  const r = await tickets.runSlaNotifier({ now: ctx.now || new Date(), deadline: ctx.deadline, batchSize: ctx.batchSize, maxRows: ctx.maxRows });
  return { rows: r.tickets, truncated: r.truncated, extra: { messages: r.sent, breached: r.breached } };
}

module.exports = { run };
