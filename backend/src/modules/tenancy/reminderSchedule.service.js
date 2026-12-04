'use strict';

// The automatic rent reminders, set up by the host (Account > Rent reminders) and run by the hourly rent_reminders job.
//
// For every unpaid charge date D of an active tenancy the schedule is:
//   before the due date  up to 3 reminders, N days before D at 09:00 IST (the host picks the days, for example 3 and 1)
//   in the 72 hours that start at 09:00 IST on D  0 to 6 messages, at fixed daytime hours (never at night): 4 messages are D 9am, D 6pm, D+1 12pm, D+2 12pm
//   after that           optionally one a day at 09:00 IST until it is paid
// Each message is one bill message with a Please Pay button (payRequest.deliver): the UPI id is only shared when the tenant taps. A slot is sent once
// (rent_reminder_slot is unique per tenancy, due date and slot), a slot missed by more than 6 hours (the job was down) is skipped, never sent late at night.
// When the tenant writes back, the host is told (noteTenantReply) and the automatic reminders pause for 24 hours: the host is in the conversation now.

const pool = require('../../db/pool');
const config = require('../../config/env');
const ledger = require('./ledger');
const { TENANCY_SELECT, n } = require('./common');
const { resolveUpi } = require('../payments_p1/upi');

const HOUR = 3600 * 1000;
const GRACE_MS = 6 * HOUR;
const PAUSE_AFTER_REPLY_MS = 24 * HOUR;
const MANUAL_GAP_MS = 3 * HOUR;
const REPLY_WATCH_MS = 72 * HOUR;
const IST_OFFSET_MS = 330 * 60 * 1000;

// Hours after 09:00 IST on the due date, per number of messages in the 72 hour window. Every hour is between 09:00 and 21:00 IST.
const DUE_OFFSETS = Object.freeze({
  1: [0], 2: [0, 24], 3: [0, 24, 48],
  4: [0, 9, 27, 51],            // D 9am, D 6pm, D+1 12pm, D+2 12pm
  5: [0, 9, 24, 33, 51],        // D 9am, D 6pm, D+1 9am, D+1 6pm, D+2 12pm
  6: [0, 9, 24, 33, 48, 57],    // 9am and 6pm on each of the three days
});

const ymd = (v) => (v instanceof Date ? new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10) : String(v).slice(0, 10));
// 09:00 IST on a calendar date (YYYY-MM-DD), as epoch milliseconds.
const dueStartMs = (date) => { const [y, m, d] = ymd(date).split('-').map(Number); return Date.UTC(y, m - 1, d, 9, 0) - IST_OFFSET_MS; };
const istDay = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);

function parseSettings(row) {
  return {
    enabled: Boolean(n(row.reminder_enabled)),
    preDays: String(row.reminder_pre_days || '').split(',').map(Number).filter((x) => Number.isInteger(x) && x >= 1 && x <= 30),
    dueCount: Math.min(6, Math.max(0, n(row.reminder_due_count))),
    afterDaily: Boolean(n(row.reminder_after_daily)),
  };
}

// The slots of one due date, in time order: [{ key, at, kind, lead }]. `lead` is the friendly sentence that opens that message.
function slotsFor(settings, dueDate) {
  const start = dueStartMs(dueDate);
  const out = [];
  for (const d of settings.preDays) {
    out.push({ key: `pre${d}`, at: start - d * 24 * HOUR, kind: 'pre', lead: d === 1 ? 'Just a friendly reminder that your rent is due tomorrow.' : `Just a friendly reminder that your rent is due in ${d} days.` });
  }
  const offsets = DUE_OFFSETS[settings.dueCount] || [];
  const LEADS = ['Your rent is due today.', 'A gentle nudge, your rent due date has come.', 'Checking in once more, your rent is still pending.', 'We know life gets busy, your rent is still waiting.', 'A kind reminder, please clear your rent when you can.'];
  offsets.forEach((h, i) => {
    const last = offsets.length > 1 && i === offsets.length - 1;
    out.push({ key: `due${i}`, at: start + h * HOUR, kind: 'due', lead: last ? 'This is our last reminder for now, please pay when you can.' : LEADS[Math.min(i, LEADS.length - 1)] });
  });
  out.sort((a, b) => a.at - b.at);
  return out;
}

// What the host sees on the settings screen: the same schedule for an example due date, as plain lines.
function describe(settings) {
  const lines = [];
  for (const d of settings.preDays) lines.push(`${d} ${d === 1 ? 'day' : 'days'} before the due date, 9:00 am`);
  const names = ['9:00 am', '6:00 pm'];
  (DUE_OFFSETS[settings.dueCount] || []).forEach((h) => {
    const day = Math.floor((9 + h) / 24);
    const hour = (9 + h) % 24;
    const label = hour === 9 ? names[0] : hour === 18 ? names[1] : `${hour % 12 || 12}:00 ${hour >= 12 ? 'pm' : 'am'}`;
    lines.push(`${day === 0 ? 'Due date' : `Due date + ${day} ${day === 1 ? 'day' : 'days'}`}, ${label}`);
  });
  return lines;
}

const configured = () => Boolean(config.WHATSAPP.accessToken && config.WHATSAPP.phoneNumberId);

// One pass. now is a Date (tests pass their own). Resolves { sent, failed, candidates, skipped, truncated }.
async function run({ now = new Date(), ownerAccountId = null, deadline = Infinity, batchSize = 200, maxRows = 10000 } = {}) {
  const nowMs = now.getTime();
  const horizon = istDay(nowMs + 31 * 24 * HOUR);
  const payRequest = require('../tenantapp/payRequest.service');
  const stats = { sent: 0, failed: 0, candidates: 0, skipped: 0, truncated: false };
  let lastId = 0;
  for (;;) {
    // Active tenancies of accounts with reminders on that have something unpaid due by the horizon.
    const [batch] = await pool.query(
      `SELECT DISTINCT t.\`id\` AS tenancy_id, t.\`owner_account_id\` AS owner_account_id, a.\`reminder_enabled\`, a.\`reminder_pre_days\`, a.\`reminder_due_count\`, a.\`reminder_after_daily\`
         FROM \`tenancy\` t
         JOIN \`owner_account\` a ON a.\`id\` = t.\`owner_account_id\` AND a.\`status\` = 'active' AND a.\`reminder_enabled\` = 1
        WHERE t.\`status\` = 'active' AND t.\`id\` > ?${ownerAccountId ? ' AND t.`owner_account_id` = ?' : ''}
          AND EXISTS (SELECT 1 FROM \`rent_charge\` c WHERE c.\`tenancy_id\` = t.\`id\` AND c.\`due_date\` <= ?
                        AND c.\`amount_paise\` > (SELECT COALESCE(SUM(al.\`amount_paise\`), 0) FROM \`payment_allocation\` al WHERE al.\`charge_id\` = c.\`id\`))
        ORDER BY t.\`id\` LIMIT ?`,
      ownerAccountId ? [lastId, ownerAccountId, horizon, batchSize] : [lastId, horizon, batchSize]
    );
    if (batch.length === 0) break;
    for (const b of batch) {
      lastId = b.tenancy_id;
      if (stats.candidates >= maxRows || Date.now() > deadline) { stats.truncated = true; return stats; }
      stats.candidates += 1;
      try {
        const r = await remindOne(b, parseSettings(b), nowMs, payRequest);
        if (r === 'sent') stats.sent += 1; else if (r === 'failed') stats.failed += 1; else stats.skipped += 1;
      } catch (err) {
        stats.failed += 1;
        console.error(`rent_reminders tenancy failed code=${err.code || err.name}`);
      }
    }
  }
  return stats;
}

async function remindOne(b, settings, nowMs, payRequest) {
  const open = await ledger.outstandingCharges(pool, b.owner_account_id, b.tenancy_id);
  if (open.length === 0) return 'skipped';
  const dueDates = [...new Set(open.map((c) => ymd(c.due_date)))].sort();

  // The tenant wrote back recently, or the host just sent a reminder by hand: leave it.
  const [[recent]] = await pool.query(
    'SELECT MAX(`replied_at`) AS replied, MAX(`sent_at`) AS sent FROM `rent_reminder_slot` WHERE `tenancy_id` = ?', [b.tenancy_id]
  );
  const repliedMs = recent && recent.replied ? new Date(recent.replied).getTime() : 0;
  if (repliedMs && nowMs - repliedMs < PAUSE_AFTER_REPLY_MS) return 'skipped';
  const [[manual]] = await pool.query('SELECT `last_reminded_at` FROM `tenancy` WHERE `id` = ? LIMIT 1', [b.tenancy_id]);
  if (manual && manual.last_reminded_at && nowMs - new Date(manual.last_reminded_at).getTime() < MANUAL_GAP_MS) return 'skipped';

  // The first live slot that was not sent yet, over all due dates (earliest due date first). One message per tenancy per pass.
  let pick = null;
  for (const due of dueDates) {
    const slots = slotsFor(settings, due);
    const windowEnd = dueStartMs(due) + 72 * HOUR;
    if (settings.afterDaily && nowMs >= windowEnd) {
      const day = istDay(nowMs);
      slots.push({ key: `late${day.replace(/-/g, '')}`, at: dueStartMs(day), kind: 'late', lead: 'Your rent is now overdue, please pay as soon as you can.' });
    }
    for (const s of slots) {
      if (nowMs < s.at || nowMs >= s.at + GRACE_MS) continue;
      pick = { ...s, due };
      break;
    }
    if (pick) {
      const [[done]] = await pool.query('SELECT `status` FROM `rent_reminder_slot` WHERE `tenancy_id` = ? AND `due_date` = ? AND `slot_key` = ? LIMIT 1', [b.tenancy_id, due, pick.key]);
      if (done && done.status === 'sent') { pick = null; continue; }
      break;
    }
  }
  if (!pick) return 'skipped';

  const [[t]] = await pool.query(`${TENANCY_SELECT} WHERE t.id = ? AND t.owner_account_id = ? LIMIT 1`, [b.tenancy_id, b.owner_account_id]);
  if (!t || !t.tenant_phone) return 'skipped';
  if (!(await resolveUpi(b.owner_account_id, t.property_id))) return 'skipped';
  const owedByThen = open.filter((c) => ymd(c.due_date) <= pick.due);
  const amount = owedByThen.reduce((sum, c) => sum + c.outstanding, 0);
  if (amount <= 0) return 'skipped';
  const r = await payRequest.deliver({ ...t }, { amount, open: owedByThen, total: amount, lead: pick.lead, sendCtx: { ownerAccountId: b.owner_account_id }, slotKey: pick.key, dueOverride: pick.due });
  return r.sent ? 'sent' : 'failed';
}

// ---- the tenant writes back ----

const WATCH_TYPES = new Set(['text', 'image', 'button', 'interactive', 'audio', 'document', 'sticker', 'video']);

// Called by the webhook for every inbound message, before anything else. When the sender is a tenant who was sent a reminder or bill message in the last
// 72 hours, the host is told (the bell always, and WhatsApp to the host's number at most once per 15 minutes) and the automatic reminders pause for 24
// hours. Never throws. Returns nothing: the message still goes on to the bot.
async function noteTenantReply(m) {
  try {
    if (!m || typeof m !== 'object' || !WATCH_TYPES.has(m.type)) return;
    const from = String(m.from || '').replace(/\D/g, '');
    if (!/^\d{10,15}$/.test(from)) return;
    const [[row]] = await pool.query(
      `SELECT s.\`id\`, s.\`replied_at\`, s.\`owner_account_id\`, s.\`tenancy_id\`, te.\`name\` AS tenant_name, ro.\`name\` AS room_name
         FROM \`rent_reminder_slot\` s
         JOIN \`tenancy\` t ON t.\`id\` = s.\`tenancy_id\`
         JOIN \`tenant\` te ON te.\`id\` = t.\`tenant_id\` AND te.\`phone\` = ?
         JOIN \`room\` ro ON ro.\`id\` = t.\`room_id\`
        WHERE s.\`status\` = 'sent' AND s.\`sent_at\` >= ?
        ORDER BY s.\`sent_at\` DESC, s.\`id\` DESC LIMIT 1`,
      [`+${from}`, new Date(Date.now() - REPLY_WATCH_MS)]
    );
    if (!row) return;
    const wasQuiet = !row.replied_at || Date.now() - new Date(row.replied_at).getTime() > 15 * 60 * 1000;
    await pool.query('UPDATE `rent_reminder_slot` SET `replied_at` = UTC_TIMESTAMP() WHERE `id` = ?', [row.id]);
    const said = m.type === 'text' ? String((m.text && m.text.body) || '').replace(/\s+/g, ' ').trim().slice(0, 140)
      : m.type === 'image' ? 'sent a photo (maybe a payment screenshot)'
      : m.type === 'button' || m.type === 'interactive' ? 'tapped Please Pay' : `sent a ${m.type} message`;
    const who = `${row.tenant_name} (${row.room_name})`;
    const bell = require('../notifications/notifications.service');
    await bell.notify(row.owner_account_id, { category: 'payment', title: 'Tenant replied to a rent reminder', body: m.type === 'text' ? `${who}: "${said}"` : `${who} ${said}.`, targetUrl: '/home' });
    if (wasQuiet && m.type !== 'button' && m.type !== 'interactive') {
      const ticket = require('../tenantapp/ticket.service');
      const [[u]] = await pool.query("SELECT `phone` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' AND `status` = 'active' ORDER BY `id` LIMIT 1", [row.owner_account_id]);
      if (u && u.phone) await ticket.deliver(u.phone, m.type === 'text' ? `${who} replied to the rent reminder: "${said}"` : `${who} ${said} after the rent reminder.`, { ownerAccountId: row.owner_account_id });
    }
  } catch (_e) { /* a reply note never breaks the webhook */ }
}

module.exports = { run, slotsFor, describe, parseSettings, noteTenantReply, DUE_OFFSETS, dueStartMs, GRACE_MS };
