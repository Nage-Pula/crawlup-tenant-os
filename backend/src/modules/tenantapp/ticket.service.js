'use strict';

// Ticket engine for tenant requests: the TKT-1001 code, the priority and its SLA clock, and the WhatsApp alerts around them.
//
// Cost rules (every WhatsApp message to a person is money, a message inside the app is free):
//   * deliver() looks at whatsapp_last_inbound first. If that phone wrote to the business number in the last 24 hours the alert goes as a free form
//     text (no template fee). Otherwise it goes as ONE short utility template (WHATSAPP_TICKET_TEMPLATE_NAME, one body value). With no template
//     named nothing is sent and the alert is skipped, the in app thread is untouched.
//   * Host alert on a new ticket or a tenant message: at most one per 15 minutes per ticket (last_host_wa_notified_at).
//   * Tenant alert on a host message: at most one per 30 minutes per ticket (last_tenant_wa_notified_at).
//   * The SLA worker (job sla_notifier, every 15 minutes) nudges open tickets on the priority interval and stops once resolved or closed.
// Every send is best effort: nothing here throws into the request that triggered it. No phone number or message text is logged.

const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { n, unitLabel } = require('../tenancy/common');
const sender = require('../auth/whatsapp.sender');
const bell = require('../notifications/notifications.service');

const PRIORITIES = Object.freeze({
  P1: { label: 'Urgent', slaMinutes: 120, everyMinutes: 60 },
  P2: { label: 'High', slaMinutes: 360, everyMinutes: 180 },
  P3: { label: 'Normal', slaMinutes: 1440, everyMinutes: 360 },
});
const DEFAULT_PRIORITY = 'P2';
const HOST_COOLDOWN_MINUTES = 15;
const TENANT_COOLDOWN_MINUTES = 30;
const WINDOW_HOURS = 24;
const OPEN_STATUSES = ['open', 'in_progress'];
const MIN = 60 * 1000;

const ticketCode = (id) => `TKT-${1000 + Number(id)}`;
const digits = (phone) => String(phone || '').replace(/\D/g, '');
const clip = (s, max) => (String(s || '').length > max ? `${String(s).slice(0, max - 1).trimEnd()}…` : String(s || ''));

function normPriority(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_PRIORITY;
  if (!Object.prototype.hasOwnProperty.call(PRIORITIES, value)) throw propError(400, `priority must be one of: ${Object.keys(PRIORITIES).join(', ')}`);
  return value;
}

const slaDueAt = (priority, from = new Date()) => new Date(from.getTime() + PRIORITIES[priority].slaMinutes * MIN);

// The clock as the screens show it. state: done (resolved or closed), breached, due_soon (a quarter of the window or 30 minutes left), ok.
function slaView(row, now = new Date()) {
  const p = PRIORITIES[row.priority] || PRIORITIES[DEFAULT_PRIORITY];
  const due = row.sla_due_at ? new Date(row.sla_due_at) : null;
  const base = { priority: row.priority, priority_label: p.label, target_hours: p.slaMinutes / 60, due_at: due ? due.toISOString() : null, breached_at: row.sla_breached_at ? new Date(row.sla_breached_at).toISOString() : null };
  if (!OPEN_STATUSES.includes(row.status)) return { ...base, state: 'done', minutes_left: null };
  if (!due) return { ...base, state: 'ok', minutes_left: null };
  const left = Math.round((due.getTime() - now.getTime()) / MIN);
  const state = left < 0 ? 'breached' : left <= Math.max(30, p.slaMinutes / 4) ? 'due_soon' : 'ok';
  return { ...base, state, minutes_left: left };
}

function span(minutes) {
  const m = Math.abs(Math.round(minutes));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

// Inserts one ticket (and sets its code) inside the caller's transaction. Returns { id, ticketCode }.
async function insertTicket(conn, t) {
  const priority = normPriority(t.priority);
  const [ins] = await conn.query(
    "INSERT INTO `tenant_request` (`public_id`, `owner_account_id`, `property_id`, `tenancy_id`, `tenant_id`, `type`, `summary`, `description`, `body`, `photo_key`, `status`, `priority`, `sla_due_at`, `last_updated_by`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
    [t.publicId, t.owner, t.propertyId, t.tenancyId, t.tenantId, t.type, t.summary, t.description || null, t.description || t.summary, t.photoKey || null, priority, slaDueAt(priority), t.by || 'tenant']
  );
  const code = ticketCode(ins.insertId);
  await conn.query('UPDATE `tenant_request` SET `ticket_code` = ? WHERE `id` = ?', [code, ins.insertId]);
  return { id: ins.insertId, ticketCode: code };
}

// ---------- WhatsApp delivery ----------

async function inWindow(phone) {
  const d = digits(phone);
  if (!d) return false;
  const [[r]] = await pool.query('SELECT 1 AS x FROM `whatsapp_last_inbound` WHERE `phone` = ? AND `last_inbound_at` >= ? LIMIT 1', [d, new Date(Date.now() - WINDOW_HOURS * 60 * MIN)]);
  return Boolean(r);
}

// Resolves { sent, mode: 'free' | 'template' } or { sent: false, skipped }. Never throws.
async function deliver(phone, text, ctx) {
  try {
    if (!phone || !sender.whatsappConfigured()) return { sent: false, skipped: 'not_configured' };
    if (await inWindow(phone)) return { ...(await sender.sendBotText(phone, text, ctx)), mode: 'free' };
    return { ...(await sender.sendTicketAlert(phone, text, ctx)), mode: 'template' };
  } catch (_e) {
    return { sent: false, error: true };
  }
}

const pending = new Set();
// Runs a notification in the background and remembers it, so tests (and a clean shutdown) can wait for it with settle().
function background(promise) {
  const p = promise.catch(() => {}).finally(() => pending.delete(p));
  pending.add(p);
  return p;
}
const settle = async () => { while (pending.size) await Promise.all([...pending]); };

const CONTEXT_SQL = `
  SELECT q.id, q.owner_account_id, q.ticket_code, q.summary, q.priority, q.status, q.sla_due_at, q.sla_breached_at, te.name AS tenant_name, te.phone AS tenant_phone,
         r.name AS room_name, b.label AS bed_label
    FROM \`tenant_request\` q
    JOIN \`tenant\` te ON te.id = q.tenant_id AND te.owner_account_id = q.owner_account_id
    JOIN \`tenancy\` ty ON ty.id = q.tenancy_id AND ty.owner_account_id = q.owner_account_id
    JOIN \`room\` r ON r.id = ty.room_id AND r.owner_account_id = ty.owner_account_id
    LEFT JOIN \`bed\` b ON b.id = ty.bed_id AND b.owner_account_id = ty.owner_account_id`;

async function ownerPhone(owner) {
  const [[u]] = await pool.query("SELECT `phone` FROM `user` WHERE `owner_account_id` = ? AND `role` = 'owner' AND `status` = 'active' ORDER BY `id` LIMIT 1", [owner]);
  return u ? u.phone : null;
}

// Claims the cooldown with one UPDATE, so two quick messages can not both send. True when this caller won the claim.
async function claim(column, requestId, minutes) {
  const now = new Date();
  const [r] = await pool.query(
    `UPDATE \`tenant_request\` SET \`${column}\` = ? WHERE \`id\` = ? AND (\`${column}\` IS NULL OR \`${column}\` <= ?)`,
    [now, requestId, new Date(now.getTime() - minutes * MIN)]
  );
  return r.affectedRows === 1;
}

const hostLine = (q) => `🎫 [${q.ticket_code} | ${q.priority}] ${clip(q.summary, 80)} — ${clip(q.tenant_name, 40)} (${unitLabel(q.room_name, q.bed_label)}). Open app to reply.`;

// A new ticket or a tenant message: tell the host once per 15 minutes.
async function notifyHost(requestId, kind = 'new') {
  const [[q]] = await pool.query(`${CONTEXT_SQL} WHERE q.id = ? LIMIT 1`, [requestId]);
  if (!q) return { sent: false, skipped: 'gone' };
  // The bell has no cooldown (it is free and the owner wants every event); only the WhatsApp message is rate limited below.
  if (kind === 'reply') await bell.ticketReply(q.owner_account_id, q.ticket_code, q.tenant_name);
  else await bell.ticketNew(q.owner_account_id, q.ticket_code, q.summary, q.tenant_name);
  if (!(await claim('last_host_wa_notified_at', q.id, HOST_COOLDOWN_MINUTES))) return { sent: false, skipped: 'cooldown' };
  const phone = await ownerPhone(q.owner_account_id);
  return deliver(phone, hostLine(q), { ownerAccountId: q.owner_account_id });
}

// The host answered in the app: tell the tenant once per 30 minutes.
async function notifyTenant(requestId) {
  const [[q]] = await pool.query(`${CONTEXT_SQL} WHERE q.id = ? LIMIT 1`, [requestId]);
  if (!q) return { sent: false, skipped: 'gone' };
  if (!q.tenant_phone) return { sent: false, skipped: 'no_phone' };
  if (!(await claim('last_tenant_wa_notified_at', q.id, TENANT_COOLDOWN_MINUTES))) return { sent: false, skipped: 'cooldown' };
  return deliver(q.tenant_phone, `Host updated ${q.ticket_code}. Open app to view & reply`, { ownerAccountId: q.owner_account_id });
}

// ---------- the SLA worker ----------

// One pass of the sla_notifier job. A ticket is due for a nudge when the time since its last nudge (or its creation) is past the interval of its priority:
// P1 every 1 hour, P2 every 3 hours, P3 every 6 hours. Each nudge goes to the host and the tenant, stamps last_notified_at, and sets sla_breached_at once overdue.
// Resolved and closed tickets are never picked. Returns { sent, tickets, breached, truncated }.
async function runSlaNotifier({ now = new Date(), deadline = Infinity, batchSize = 200, maxRows = 5000 } = {}) {
  const cut = (p) => new Date(now.getTime() - PRIORITIES[p].everyMinutes * MIN);
  const cutoffs = { P1: cut('P1'), P2: cut('P2'), P3: cut('P3') };
  let tickets = 0; let sent = 0; let breached = 0; let truncated = false; let lastId = 0;
  const phones = new Map();
  outer: for (;;) {
    const [batch] = await pool.query(
      `${CONTEXT_SQL} WHERE q.status IN ('open','in_progress') AND q.id > ? AND COALESCE(q.last_notified_at, q.created_at) <= CASE q.priority WHEN 'P1' THEN ? WHEN 'P2' THEN ? ELSE ? END ORDER BY q.id LIMIT ?`,
      [lastId, cutoffs.P1, cutoffs.P2, cutoffs.P3, batchSize]
    );
    if (batch.length === 0) break;
    for (const q of batch) {
      lastId = q.id;
      if (tickets >= maxRows || Date.now() > deadline) { truncated = true; break outer; }
      const cutoff = cutoffs[q.priority];
      // The claim: only one worker run can move last_notified_at past the cutoff for this ticket.
      const [c] = await pool.query(
        `UPDATE \`tenant_request\` SET \`last_notified_at\` = ?, \`notify_count\` = \`notify_count\` + 1,
                \`sla_breached_at\` = IF(\`sla_breached_at\` IS NULL AND \`sla_due_at\` IS NOT NULL AND \`sla_due_at\` < ?, ?, \`sla_breached_at\`)
          WHERE \`id\` = ? AND \`status\` IN ('open','in_progress') AND COALESCE(\`last_notified_at\`, \`created_at\`) <= ?`,
        [now, now, now, q.id, cutoff]
      );
      if (c.affectedRows !== 1) continue;
      tickets += 1;
      const view = slaView({ ...q }, now);
      const over = view.state === 'breached';
      if (over) { breached += 1; if (!q.sla_breached_at) await bell.slaBreach(q.owner_account_id, q.ticket_code, q.summary); }
      const label = `${q.ticket_code} | ${q.priority}`;
      const hostText = over
        ? `🔴 [${label}] ${clip(q.summary, 60)} — SLA breached by ${span(-view.minutes_left)}. Open app to act.`
        : `⏱ [${label}] ${clip(q.summary, 60)} — ${view.minutes_left === null ? 'still open' : `${span(view.minutes_left)} left of the ${view.target_hours}h target`}. Open app to reply.`;
      const tenantText = over
        ? `${q.ticket_code} is taking longer than planned. Your host has been alerted. Open app to view & reply`
        : `${q.ticket_code} is still open. Your host has been reminded. Open app to view & reply`;
      if (!phones.has(q.owner_account_id)) phones.set(q.owner_account_id, await ownerPhone(q.owner_account_id));
      const ctx = { ownerAccountId: q.owner_account_id };
      const [h, t] = await Promise.all([deliver(phones.get(q.owner_account_id), hostText, ctx), deliver(q.tenant_phone, tenantText, ctx)]);
      sent += (h.sent ? 1 : 0) + (t.sent ? 1 : 0);
    }
  }
  return { sent, tickets, breached, truncated };
}

module.exports = {
  PRIORITIES, DEFAULT_PRIORITY, OPEN_STATUSES, HOST_COOLDOWN_MINUTES, TENANT_COOLDOWN_MINUTES,
  ticketCode, normPriority, slaDueAt, slaView, insertTicket, deliver, inWindow, background, settle, notifyHost, notifyTenant, runSlaNotifier, n,
};
