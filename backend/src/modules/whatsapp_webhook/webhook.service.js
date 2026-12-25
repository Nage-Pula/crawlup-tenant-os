'use strict';

// WhatsApp Cloud API webhook: the subscription handshake, the payload signature, and the status / inbound events.
// Everything here is log only: no message text, no full phone number, no token and no code is ever stored.
const crypto = require('crypto');
const { WHATSAPP } = require('../../config/env');
const { logSystemEvent } = require('../syslog/systemLog.service');
const pool = require('../../db/pool');
const bot = require('../whatsapp_bot/bot.service');
const access = require('../tenantapp/access.service');
const payRequest = require('../tenantapp/payRequest.service');
const reminderSchedule = require('../tenancy/reminderSchedule.service');
const bspLog = require('../whatsapp_bsp/log.service');
const bspAccounts = require('../whatsapp_bsp/accounts.service');

const STATUSES = ['sent', 'delivered', 'read', 'failed', 'deleted', 'warning'];

const clip = (v, n) => String(v === null || v === undefined ? '' : v).replace(/[\r\n\t]+/g, ' ').slice(0, n);

// Last 4 digits only.
function maskPhone(v) {
  const d = String(v === null || v === undefined ? '' : v).replace(/\D/g, '');
  return d ? `***${d.slice(-4)}` : '***';
}

// First 12 characters after the "wamid." prefix is enough to find the message in Meta's tools.
const shortId = (id) => clip(String(id || '').replace(/^wamid\./, ''), 12) || 'unknown';

function safeEqual(a, b) {
  const x = Buffer.from(String(a), 'utf8');
  const y = Buffer.from(String(b), 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// GET handshake. Returns the challenge to echo, or null (answer 403). Never says what the expected token is.
function handshake(query) {
  const expected = String(WHATSAPP.verifyToken || '');
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (!expected || mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string') return null;
  return safeEqual(token, expected) ? challenge : null;
}

// 'off' (no app secret configured), 'ok', or 'bad'. Checked against the raw body bytes.
function checkSignature(raw, header) {
  const secret = String(WHATSAPP.appSecret || '');
  if (!secret) return 'off';
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(header || '').trim());
  if (!m || !Buffer.isBuffer(raw)) return 'bad';
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(m[1].toLowerCase(), expected) ? 'ok' : 'bad';
}

function logStatus(s) {
  const status = STATUSES.includes(s.status) ? s.status : 'unknown';
  const failed = status === 'failed';
  const err = failed && Array.isArray(s.errors) && s.errors[0] && typeof s.errors[0] === 'object' ? s.errors[0] : null;
  const detail = err ? clip((err.error_data && err.error_data.details) || err.message || '', 200) : '';
  let message = `wamid ${shortId(s.id)} ${status} to ${maskPhone(s.recipient_id)}`;
  if (err) message += `: error ${clip(err.code, 12)} ${clip(err.title, 80)}${detail ? ` (${detail})` : ''}`;
  logSystemEvent(null, {
    source: 'whatsapp', level: failed ? 'error' : 'info', code: `whatsapp.status.${status}`, message,
    metadata: {
      wamid: clip(s.id, 120), status, recipient: maskPhone(s.recipient_id), timestamp: clip(s.timestamp, 20),
      ...(err ? { error_code: Number.isFinite(Number(err.code)) ? Number(err.code) : clip(err.code, 12), error_title: clip(err.title, 120), error_detail: detail } : {}),
    },
  });
}

// The 24 hour free messaging window: a phone that wrote to the business number can be answered with free form text for the next 24 hours.
// Ticket alerts read this table to choose free text over a paid template. Best effort: a failure here never touches the webhook.
async function noteInbound(m) {
  try {
    const phone = String((m && m.from) || '').replace(/\D/g, '').slice(0, 20);
    if (!phone) return;
    await pool.query('INSERT INTO `whatsapp_last_inbound` (`phone`, `last_inbound_at`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `last_inbound_at` = VALUES(`last_inbound_at`)', [phone, new Date()]);
  } catch (_e) { /* ignored */ }
}

function logInbound(m) {
  logSystemEvent(null, {
    source: 'whatsapp', level: 'info', code: 'whatsapp.inbound',
    message: `inbound ${clip(m && m.type, 20) || 'unknown'} message from ${maskPhone(m && m.from)}`,
    metadata: { from: maskPhone(m && m.from), type: clip(m && m.type, 20) },
  });
}

// Never throws. Called after the 200 has gone out. Resolves when the tenant bot has finished with every inbound message (the route ignores it, tests wait on it).
function processPayload(body) {
  const work = [];
  try {
    if (!body || typeof body !== 'object' || !Array.isArray(body.entry)) return Promise.resolve();
    for (const entry of body.entry) {
      for (const change of (entry && Array.isArray(entry.changes) ? entry.changes : [])) {
        const value = change && change.value;
        if (!value || typeof value !== 'object') continue;
        for (const s of (Array.isArray(value.statuses) ? value.statuses : [])) {
          if (!s || typeof s !== 'object') continue;
          logStatus(s);
          work.push(bspLog.applyStatus(s).catch((err) => console.warn(`whatsapp status update failed code=${err && err.code}`)));
        }
        const messages = Array.isArray(value.messages) ? value.messages : [];
        if (messages.length === 0) continue;
        const phoneNumberId = value.metadata && value.metadata.phone_number_id;
        // What arrives on a client's own number is theirs: the CrawlUP tenant bot and the 24 hour window table never see it.
        const theirs = bspAccounts.isClientNumber(phoneNumberId).catch(() => false);
        for (const m of messages) { logInbound(m); work.push(theirs.then((client) => (client ? undefined : noteInbound(m).then(() => reminderSchedule.noteTenantReply(m)).then(() => access.handleLoginDetailsTap(m)).then((handled) => (handled ? true : payRequest.handlePayTap(m))).then((handled) => (handled ? undefined : bot.handleInbound(m)))))); }
      }
    }
  } catch (err) {
    console.warn(`whatsapp webhook processing failed name=${err && err.name}`);
  }
  return Promise.all(work).then(() => undefined, () => undefined);
}

module.exports = { handshake, checkSignature, processPayload, maskPhone };
