'use strict';

// Rent due reminders by WhatsApp, at the tenancy level. One path for the daily job (src/jobs/rent_reminders.js) and the manual
// POST /tenancies/:id/send-reminder. The rent_reminder_log row (unique per tenancy and IST day) is what keeps the job from reminding
// the same tenancy twice in a day. Nothing here logs a name, a phone number or a message.

const pool = require('../../db/pool');
const config = require('../../config/env');
const { sendRentDueReminder, sendRentDueTemplate, sendBotCtaUrl } = require('../auth/whatsapp.sender');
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
  const sendCtx = { ownerAccountId, requestId };
  const unit = unitLabel(t.room_name, t.bed_label);
  let r = { sent: false };
  // Official number, new way: a short lived pay link behind a "Pay Dues" button. Inside the 24 hour window it goes as a free message with the button; outside it
  // as the approved crawlup_rent_due_v1 template. Anything that is not possible (no window and no approved template yet) falls back to the older reminder template.
  const inWindow = await require('../tenantapp/ticket.service').inWindow(t.tenant_phone);
  if (inWindow || config.WHATSAPP.rentDueTemplate) {
    const payUrl = await require('../payments_p1/payLinks.service').createBotPayLink(ownerAccountId, t.id, total).catch(() => null);
    if (payUrl) {
      const first = String(t.tenant_name || '').trim().split(/\s+/)[0] || 'there';
      const amount = (total / 100).toFixed(2);
      if (inWindow) r = await sendBotCtaUrl(t.tenant_phone, { body: `Hi ${first}, a gentle reminder that rent/dues of Rs. ${amount} for ${unit} (${t.property_name}) is pending. Tap below to pay securely via UPI.`, buttonText: 'Pay Dues', url: payUrl }, sendCtx);
      if (!r.sent && config.WHATSAPP.rentDueTemplate) {
        r = await sendRentDueTemplate(t.tenant_phone, { tenantName: t.tenant_name, amountFormatted: amount, unitLabel: unit, propertyName: t.property_name, payToken: payUrl.split('/pay/')[1] }, sendCtx);
      }
    }
  }
  if (!r.sent) r = await sendRentDueReminder(t.tenant_phone, {
    tenantName: t.tenant_name,
    amountFormatted: rupees(total),
    unitLabel: unit,
    propertyName: t.property_name,
    dueDate: dayText(open[0].due_date),
    ownerUpiId: upi ? upi.vpa : '',
  }, sendCtx);

  const status = r.sent ? 'sent' : 'failed';
  await pool.query(
    `INSERT INTO \`rent_reminder_log\` (\`owner_account_id\`, \`tenancy_id\`, \`reminded_on\`, \`channel\`, \`status\`, \`trigger_kind\`) VALUES (?, ?, ?, 'whatsapp', ?, ?)
     ON DUPLICATE KEY UPDATE \`status\` = VALUES(\`status\`), \`trigger_kind\` = VALUES(\`trigger_kind\`)`,
    [ownerAccountId, t.id, today, status, trigger]
  );
  // The Rent screen shows "Last notified" from this column, so it survives a refresh.
  if (r.sent) await pool.query('UPDATE `tenancy` SET `last_reminded_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [t.id, ownerAccountId]);
  return r.sent ? { sent: true } : { sent: false, reason: 'send_failed' };
}

// POST /tenancies/:id/send-reminder. The Remind button of the Rent screen reminds everyone who shares the unit and still owes rent: the clicked tenancy
// and every other ACTIVE tenancy of the same room (flatmates, bed mates) that has an unpaid charge. Each gets their own amount.
// 200 { sent, notified, targeted, last_reminded_at, reason? } for every outcome that is not a missing tenancy. sent is true when at least one message went out;
// when none did, reason is the reason of the clicked tenancy (not_configured | nothing_due | no_phone | send_failed).
async function sendNow(ownerAccountId, tenancyPublicId, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const [[row]] = await pool.query('SELECT `id`, `room_id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!row) throw notFound('tenancy');
  const requestId = ctx && ctx.requestId;
  const first = await remindTenancy(ownerAccountId, row.id, { onlyDue: false, trigger: 'manual', requestId });
  if (first.reason === 'not_found') throw notFound('tenancy');
  // Nothing owed on the clicked tenancy (or no WhatsApp at all): that is the whole answer, flatmates are not reminded from a row that owes nothing.
  if (first.reason === 'nothing_due' || first.reason === 'not_configured') return { sent: false, reason: first.reason, notified: 0, targeted: 0, last_reminded_at: null };

  const [mates] = await pool.query("SELECT `id` FROM `tenancy` WHERE `owner_account_id` = ? AND `room_id` = ? AND `status` = 'active' AND `id` <> ? ORDER BY `id`", [ownerAccountId, row.room_id, row.id]);
  let notified = first.sent ? 1 : 0;
  let targeted = 1;
  for (const m of mates) {
    const r = await remindTenancy(ownerAccountId, m.id, { onlyDue: false, trigger: 'manual', requestId });
    if (r.reason === 'nothing_due' || r.reason === 'not_found' || r.reason === 'not_configured') continue;
    targeted += 1;
    if (r.sent) notified += 1;
  }
  const [[stamp]] = await pool.query('SELECT `last_reminded_at` FROM `tenancy` WHERE `id` = ? AND `owner_account_id` = ? LIMIT 1', [row.id, ownerAccountId]);
  const last = stamp && stamp.last_reminded_at ? new Date(stamp.last_reminded_at).toISOString() : null;
  return notified > 0
    ? { sent: true, notified, targeted, last_reminded_at: last }
    : { sent: false, reason: first.reason || 'send_failed', notified: 0, targeted, last_reminded_at: last };
}

module.exports = { remindTenancy, sendNow, isConfigured, dayText };
