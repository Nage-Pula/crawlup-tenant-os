'use strict';

// Rent due reminders by WhatsApp, at the tenancy level. One path for the daily job (src/jobs/rent_reminders.js) and the manual
// POST /tenancies/:id/send-reminder. The rent_reminder_log row (unique per tenancy and IST day) is what keeps the job from reminding
// the same tenancy twice in a day. Nothing here logs a name, a phone number or a message.

const pool = require('../../db/pool');
const config = require('../../config/env');
const { sendRentDueReminder } = require('../auth/whatsapp.sender');
const { resolveUpi } = require('../payments_p1/upi');
const ledger = require('./ledger');
const { pathId, notFound, rupees, unitLabel, TENANCY_SELECT, today: istToday } = require('./common');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(ymd);
};
const ymd = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

const isConfigured = () => Boolean(config.WHATSAPP.accessToken && config.WHATSAPP.phoneNumberId);

// Sends one reminder for a tenancy (internal id) and writes the log row. Returns { sent, reason? }.
// reason: not_configured | nothing_due | no_phone | send_failed. Only a real attempt (sent or send_failed) writes the log row.
// onlyDue: true counts charges due today or earlier (the daily job), false counts everything unpaid (the Remind button on the Rent screen).
async function remindTenancy(ownerAccountId, tenancyId, { onlyDue, trigger, today = istToday(), requestId = null } = {}) {
  if (!isConfigured()) return { sent: false, reason: 'not_configured' };
  const [[t]] = await pool.query(`${TENANCY_SELECT} WHERE t.id = ? AND t.owner_account_id = ? LIMIT 1`, [tenancyId, ownerAccountId]);
  if (!t) return { sent: false, reason: 'not_found' };

  const open = (await ledger.outstandingCharges(pool, ownerAccountId, t.id)).filter((c) => !onlyDue || ymd(c.due_date) <= today);
  if (open.length === 0) return { sent: false, reason: 'nothing_due' };
  if (!t.tenant_phone) return { sent: false, reason: 'no_phone' };

  const upi = await resolveUpi(ownerAccountId, t.property_id);
  const total = open.reduce((sum, c) => sum + c.outstanding, 0);
  const r = await sendRentDueReminder(t.tenant_phone, {
    tenantName: t.tenant_name,
    amountFormatted: rupees(total),
    unitLabel: unitLabel(t.room_name, t.bed_label),
    propertyName: t.property_name,
    dueDate: dayText(open[0].due_date),
    ownerUpiId: upi ? upi.vpa : '',
  }, { ownerAccountId, requestId });

  const status = r.sent ? 'sent' : 'failed';
  await pool.query(
    `INSERT INTO \`rent_reminder_log\` (\`owner_account_id\`, \`tenancy_id\`, \`reminded_on\`, \`channel\`, \`status\`, \`trigger_kind\`) VALUES (?, ?, ?, 'whatsapp', ?, ?)
     ON DUPLICATE KEY UPDATE \`status\` = VALUES(\`status\`), \`trigger_kind\` = VALUES(\`trigger_kind\`)`,
    [ownerAccountId, t.id, today, status, trigger]
  );
  return r.sent ? { sent: true } : { sent: false, reason: 'send_failed' };
}

// POST /tenancies/:id/send-reminder. 200 { sent, reason? } for every outcome that is not a missing tenancy.
async function sendNow(ownerAccountId, tenancyPublicId, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const [[row]] = await pool.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!row) throw notFound('tenancy');
  const r = await remindTenancy(ownerAccountId, row.id, { onlyDue: false, trigger: 'manual', requestId: ctx && ctx.requestId });
  if (r.reason === 'not_found') throw notFound('tenancy');
  return r;
}

module.exports = { remindTenancy, sendNow, isConfigured, dayText };
