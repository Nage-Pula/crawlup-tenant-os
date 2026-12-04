'use strict';

// Owner only: the tenant bot switch, and the bot's recent activity (read from the account's own system_event_log rows, code whatsapp.bot.*).
const pool = require('../../db/pool');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { whatsappConfigured } = require('../auth/whatsapp.sender');
const { iso } = require('../tenancy/common');

function err(status, message) {
  const e = new Error(message);
  e.status = status;
  e.publicMessage = message;
  return e;
}

const LABELS = {
  menu: 'Opened the menu', pay_info: 'Asked what is due', receipt_prompt: 'Chose Upload Receipt', receipt: 'Sent a payment screenshot',
  receipt_needs_utr: 'Screenshot needs a UTR', receipt_refused: 'Payment screenshot refused', receipt_failed: 'Payment screenshot problem',
  complaint_prompt: 'Chose Raise Complaint', complaint: 'Raised a complaint', complaint_refused: 'Complaint refused',
  vacate_prompt: 'Chose Vacate Notice', vacate: 'Gave a move out date', info_menu: 'Opened House Info', info_item: 'Read a house info item', send_failed: 'Reply could not be sent', error: 'Bot error',
};

async function activity(owner, limit = 20) {
  const [rows] = await pool.query(
    "SELECT `public_id`, `level`, `event_code`, `message`, `created_at` FROM `system_event_log` WHERE `owner_account_id` = ? AND `source` = 'whatsapp' AND `event_code` LIKE 'whatsapp.bot.%' ORDER BY `id` DESC LIMIT ?",
    [owner, limit]
  );
  return rows.map((r) => {
    const action = String(r.event_code).replace(/^whatsapp\.bot\./, '');
    return { public_id: r.public_id, at: iso(r.created_at), level: r.level, action, label: LABELS[action] || action, message: r.message };
  });
}

async function get(owner) {
  const [[a]] = await pool.query('SELECT `whatsapp_bot_enabled` FROM `owner_account` WHERE `id` = ? LIMIT 1', [owner]);
  if (!a) throw err(404, 'not found');
  return { enabled: Boolean(a.whatsapp_bot_enabled), whatsapp_configured: whatsappConfigured(), activity: await activity(owner) };
}

async function set(owner, body, ctx) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw err(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (k !== 'enabled') throw err(400, `field not allowed: ${String(k).slice(0, 60)}`);
  if (typeof body.enabled !== 'boolean') throw err(400, 'enabled must be true or false');
  const [[before]] = await pool.query('SELECT `public_id`, `whatsapp_bot_enabled` FROM `owner_account` WHERE `id` = ? LIMIT 1', [owner]);
  if (!before) throw err(404, 'not found');
  await pool.query('UPDATE `owner_account` SET `whatsapp_bot_enabled` = ? WHERE `id` = ?', [body.enabled ? 1 : 0, owner]);
  if (Boolean(before.whatsapp_bot_enabled) !== body.enabled) {
    await audit.record(ctx, {
      action: ACTIONS.ACCOUNT_UPDATE, entityType: 'owner_account', entityPublicId: before.public_id,
      summary: `Turned the WhatsApp tenant bot ${body.enabled ? 'on' : 'off'}`, changes: { whatsapp_bot_enabled: { from: Boolean(before.whatsapp_bot_enabled), to: body.enabled } },
    });
  }
  return get(owner);
}

module.exports = { get, set, activity };
