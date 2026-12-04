'use strict';

// The host's "Payment link" button, sent from the official CrawlUP Tenant Services number (Cloud API), never from the host's own phone.
//
//   send            POST /tenancies/:id/pay-requests { amount_paise? }. The tenant gets the BILL DETAILS (what is due, for which unit) and one "Please Pay" button.
//                   The UPI id is NOT in this message. Inside the 24 hour window it is a free message with a reply button; outside it the approved
//                   crawlup_pay_request_v1 template (quick reply "Please Pay").
//   handlePayTap    The webhook calls this for every inbound message. When it is the tap on "Please Pay" (a reply button, a template quick reply, or the words),
//                   the tap has opened the 24 hour window, so the bot answers with the UPI id and a button to the pay page (QR and GPay / PhonePe / Paytm).
//                   It works whatever the host's WhatsApp bot switch says. Resolves true when the message was a Please Pay tap (even if nothing was sent).

const pool = require('../../db/pool');
const config = require('../../config/env');
const { propError } = require('../properties/errors');
const { pathId, notFound, rupees, unitLabel, TENANCY_SELECT, today: istToday } = require('../tenancy/common');
const ledger = require('../tenancy/ledger');
const { resolveUpi } = require('../payments_p1/upi');
const { sendBotReplyButton, sendBotCtaUrl, sendBotText, sendPayRequestTemplate } = require('../auth/whatsapp.sender');

const PREFIX = 'payreq:';
const MAX_LINES = 6;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v instanceof Date ? v.toISOString() : String(v));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : '';
};
const configured = () => Boolean(config.WHATSAPP.accessToken && config.WHATSAPP.phoneNumberId);
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';
const rs = (paise) => (Number(paise) / 100).toFixed(2);

function billLines(open, total, amount) {
  const lines = open.slice(0, MAX_LINES).map((c) => {
    const what = String(c.description || '').trim() || (c.kind === 'rent' ? 'Rent' : String(c.kind || 'Charge'));
    return `- ${what.slice(0, 40)}${c.due_date ? ` (due ${dayText(c.due_date)})` : ''}: Rs ${rs(c.outstanding)}`;
  });
  if (open.length > MAX_LINES) lines.push(`- and ${open.length - MAX_LINES} more`);
  lines.push(amount === total ? `Total due: Rs ${rs(total)}` : `Amount requested: Rs ${rs(amount)} (total due Rs ${rs(total)})`);
  return lines;
}

async function send(owner, tenancyPublicId, ctx, req) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const body = req && req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  for (const k of Object.keys(body)) if (k !== 'amount_paise') throw propError(400, `field not allowed: ${String(k).slice(0, 60)}`);
  let given = null;
  if (body.amount_paise !== undefined && body.amount_paise !== null && body.amount_paise !== '') {
    if (!Number.isSafeInteger(body.amount_paise) || body.amount_paise < 1 || body.amount_paise > 1000000000) throw propError(400, 'amount_paise must be a whole number of paise above 0');
    given = body.amount_paise;
  }
  const [[t]] = await pool.query(`${TENANCY_SELECT} WHERE t.public_id = ? AND t.owner_account_id = ? LIMIT 1`, [publicId, owner]);
  if (!t) throw notFound('tenancy');
  if (!configured()) return { sent: false, reason: 'not_configured', message: 'Automatic WhatsApp send starts once WhatsApp is enabled.' };
  if (!t.tenant_phone) return { sent: false, reason: 'no_phone', message: 'This tenant has no phone number.' };
  const upi = await resolveUpi(owner, t.property_id);
  if (!upi) return { sent: false, reason: 'no_upi', message: 'Add your UPI id first (Account > Payment details), so there is something to share when the tenant taps Please Pay.' };

  const open = await ledger.outstandingCharges(pool, owner, t.id);
  const total = open.reduce((sum, c) => sum + c.outstanding, 0);
  const amount = given || total;
  if (amount <= 0) return { sent: false, reason: 'nothing_due', message: 'Nothing is due for this tenant. Enter an amount to ask for one.' };

  const sendCtx = req || { ownerAccountId: owner };
  const r = await deliver(t, { amount, open, total, lead: 'Your host has sent you your bill details.', sendCtx, slotKey: `m${Math.floor(Date.now() / 1000).toString(36)}` });
  if (!r.sent) return { sent: false, reason: r.reason, message: r.reason === 'no_template' ? 'The tenant is outside the 24 hour window and the Please Pay template is not registered yet. Press Sync in the WhatsApp hub, or share the link yourself.' : 'WhatsApp could not send it just now. Try again.' };
  await pool.query('UPDATE `tenancy` SET `last_reminded_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [t.id, owner]);
  return { sent: true, mode: r.mode, amount_paise: amount, message: 'Sent on WhatsApp from the CrawlUP Tenant Services number.' };
}

// One bill message to a tenant (t is a TENANCY_SELECT row): inside the 24 hour window a free message with a Please Pay reply button, outside it the
// approved quick reply template. `lead` is the one friendly sentence that opens it (the schedule makes it softer or firmer). When slotKey is given the send
// is written to rent_reminder_slot, so a reply from the tenant can be told to the host. Resolves { sent, mode, reason? }; never throws.
async function deliver(t, { amount, open, total, lead, sendCtx, slotKey = null, dueOverride = null }) {
  try {
    const unit = unitLabel(t.room_name, t.bed_label);
    const first = firstName(t.tenant_name);
    const payload = `${PREFIX}${t.public_id}:${amount}`;
    let r = { sent: false }; let mode = 'template';
    if (await require('./ticket.service').inWindow(t.tenant_phone)) {
      const text = [
        `Hi ${first}, hope you are doing well \u{1F642} ${lead}`, '',
        `Here are your bill details for ${unit}, ${t.property_name}:`, ...billLines(open, total, amount), '',
        'Tap Please Pay and we will share the payment details right here. Thank you!',
      ].join('\n');
      r = await sendBotReplyButton(t.tenant_phone, { body: text, buttonId: payload, buttonTitle: 'Please Pay' }, sendCtx);
      if (r.sent) mode = 'free';
    }
    if (!r.sent) r = await sendPayRequestTemplate(t.tenant_phone, { tenantName: t.tenant_name, lead, amountFormatted: (amount / 100).toFixed(2), unitLabel: unit, propertyName: t.property_name, payload }, sendCtx);
    if (slotKey) {
      const due = dueOverride || (open.length > 0 ? String(open[0].due_date instanceof Date ? open[0].due_date.toISOString() : open[0].due_date).slice(0, 10) : new Date().toISOString().slice(0, 10));
      await pool.query(
        'INSERT INTO `rent_reminder_slot` (`owner_account_id`, `tenancy_id`, `due_date`, `slot_key`, `status`, `mode`, `sent_at`) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE `status` = VALUES(`status`), `mode` = VALUES(`mode`), `sent_at` = UTC_TIMESTAMP()',
        [t.owner_account_id, t.id, due, slotKey, r.sent ? 'sent' : 'failed', r.sent ? mode : null]
      ).catch(() => {});
    }
    if (!r.sent) return { sent: false, reason: r.skipped === 'no_template' ? 'no_template' : 'send_failed' };
    return { sent: true, mode };
  } catch (_e) {
    return { sent: false, reason: 'send_failed' };
  }
}

const isPayTap = (m) => {
  if (!m || typeof m !== 'object') return false;
  const id = m.type === 'interactive' && m.interactive && m.interactive.button_reply ? m.interactive.button_reply.id : m.type === 'button' && m.button ? m.button.payload : '';
  if (typeof id === 'string' && id.startsWith(PREFIX)) return true;
  const said = m.type === 'button' ? (m.button && m.button.text) : m.type === 'interactive' ? (m.interactive && m.interactive.button_reply && m.interactive.button_reply.title) : m.type === 'text' ? (m.text && m.text.body) : '';
  return typeof said === 'string' && said.trim().toLowerCase().replace(/[.!\s]+$/g, '') === 'please pay';
};

async function handlePayTap(m) {
  if (!isPayTap(m)) return false;
  try {
    const from = String(m.from || '').replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(from)) return true;
    if (typeof m.id === 'string' && m.id) {
      const [ins] = await pool.query('INSERT IGNORE INTO `webhook_event` (`provider`, `external_id`) VALUES (?, ?)', ['whatsapp', m.id.slice(0, 100)]);
      if (!ins.affectedRows) return true;
    }
    const raw = m.type === 'interactive' ? (m.interactive.button_reply || {}).id : m.type === 'button' ? (m.button || {}).payload : '';
    const parts = typeof raw === 'string' && raw.startsWith(PREFIX) ? raw.slice(PREFIX.length).split(':') : [];
    const wantedTenancy = parts[0] && UUID.test(parts[0]) ? parts[0].toLowerCase() : null;
    const wantedAmount = /^\d{1,10}$/.test(parts[1] || '') && Number(parts[1]) > 0 ? Number(parts[1]) : null;
    // Only the tenant's own tenancy: the phone that tapped must be the tenant's phone, whatever the payload says.
    const [rows] = await pool.query(
      `${TENANCY_SELECT} JOIN \`owner_account\` oa ON oa.id = t.owner_account_id AND oa.status = 'active'
        WHERE te.phone = ? AND te.status = 'active' ${wantedTenancy ? 'AND t.public_id = ?' : "AND t.status = 'active'"} ORDER BY t.id DESC LIMIT 1`,
      wantedTenancy ? [`+${from}`, wantedTenancy] : [`+${from}`]
    );
    const t = rows[0];
    if (!t) return true;
    const ctx = { ownerAccountId: t.owner_account_id };
    const phone = t.tenant_phone;
    const upi = await resolveUpi(t.owner_account_id, t.property_id);
    if (!upi) { await sendBotText(phone, 'Your host has not shared a UPI id yet. Please ask them how to pay.', ctx); return true; }
    const open = await ledger.outstandingCharges(pool, t.owner_account_id, t.id);
    const total = open.reduce((sum, c) => sum + c.outstanding, 0);
    const amount = wantedAmount || total;
    if (amount <= 0) { await sendBotText(phone, 'You have nothing due right now. Thank you!', ctx); return true; }
    const unit = unitLabel(t.room_name, t.bed_label);
    let url = null;
    try { url = await require('../payments_p1/payLinks.service').createBotPayLink(t.owner_account_id, t.id, amount); } catch (_e) { url = null; }
    const text = [
      `Thank you, ${firstName(t.tenant_name)}! Here is how to pay Rs ${rs(amount)} for ${unit}, ${t.property_name}.`, '',
      `UPI ID: ${upi.vpa}`, upi.payee ? `Name: ${upi.payee}` : null, '',
      url ? 'Tap the button to pay with GPay, PhonePe or Paytm, or scan the QR on that page.' : 'Pay to the UPI id above with any UPI app.',
      'Once you have paid, please send the payment screenshot here and we will let your host know. Thank you for being on time!',
    ].filter((x) => x !== null).join('\n');
    let r = { sent: false };
    if (url) r = await sendBotCtaUrl(phone, { body: text, buttonText: `Pay Rs ${Math.ceil(amount / 100)}`.slice(0, 20), url }, ctx);
    if (!r.sent) await sendBotText(phone, url ? `${text}\n\n${url}` : text, ctx);
  } catch (err) {
    console.warn(`pay request tap failed name=${err && err.name}`);
  }
  return true;
}

module.exports = { send, deliver, billLines, handlePayTap, isPayTap, firstName, rupees, istToday };
