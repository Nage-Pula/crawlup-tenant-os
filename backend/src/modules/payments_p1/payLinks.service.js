'use strict';

const { createHash, randomBytes } = require('crypto');
const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const config = require('../../config/env');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const ledger = require('../tenancy/ledger');
const { pathId, notFound, iso, rupees } = require('../tenancy/common');
const { single } = require('../tenancy/validate');
const { todayIST } = require('../../utils/ist');
const { buildUpiUri, noteFor, resolveUpi } = require('./upi');

const LINK_DAYS = 90;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function serializeLink(row) {
  return {
    public_id: row.public_id,
    created_at: iso(row.created_at),
    expires_at: iso(row.expires_at),
    amount_paise: row.amount_paise === null || row.amount_paise === undefined ? null : Number(row.amount_paise),
    last_used_at: row.last_used_at ? iso(row.last_used_at) : null,
    expired: new Date(row.expires_at).getTime() <= Date.now(),
  };
}

// POST /tenancies/:id/pay-links. Makes a new link and revokes the old one, in one transaction. The raw token is in the reply once
// (inside the url) and nowhere else: only its SHA-256 is stored, and no audit row carries it.
// body.amount_paise (optional): the amount the owner chose, integer paise, 1 up to MAX_LINK_PAISE. Without it the link shows the current due.
const MAX_LINK_PAISE = 10000000000;
function parseLinkAmount(body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  for (const k of Object.keys(input)) if (k !== 'amount_paise') throw propError(400, `field not allowed: ${String(k).slice(0, 60)}`);
  const v = input.amount_paise;
  if (v === undefined || v === null) return null;
  const text = typeof v === 'number' ? String(v) : v;
  if (typeof text !== 'string' || !/^\d{1,15}$/.test(text) || Number(text) < 1 || Number(text) > MAX_LINK_PAISE) throw propError(400, 'amount_paise must be a whole number of paise above 0');
  return Number(text);
}

async function createPayLink(ownerAccountId, tenancyPublicId, ctx, body) {
  const amount = parseLinkAmount(body);
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const APP_BASE_URL = config.APP_BASE_URL;
  if (!APP_BASE_URL) throw propError(503, 'payment links are not set up on this server (APP_BASE_URL)');
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    if (t.status !== 'active') throw propError(409, 'this tenancy has ended, a payment link can no longer be made');

    const [old] = await conn.query('SELECT `public_id` FROM `pay_link` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `revoked_at` IS NULL AND `source` = \'owner\'', [t.id, ownerAccountId]);
    if (old.length > 0) {
      await conn.query('UPDATE `pay_link` SET `revoked_at` = UTC_TIMESTAMP() WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `revoked_at` IS NULL AND `source` = \'owner\'', [t.id, ownerAccountId]);
      await audit.record(ctx, {
        action: ACTIONS.PAY_LINK_REVOKE, entityType: 'pay_link', entityPublicId: old[0].public_id, propertyPublicId: t.property_public_id,
        summary: 'Replaced the payment link of a tenancy (the old link no longer works)',
      }, conn);
    }

    const token = randomBytes(32).toString('base64url');
    const linkId = newPublicId();
    await conn.query(
      'INSERT INTO `pay_link` (`public_id`, `owner_account_id`, `tenancy_id`, `token_hash`, `expires_at`, `created_by_user_id`, `amount_paise`) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY), ?, ?)',
      [linkId, ownerAccountId, t.id, hashToken(token), LINK_DAYS, ctx.actorUserId || null, amount]
    );
    await audit.record(ctx, {
      action: ACTIONS.PAY_LINK_CREATE, entityType: 'pay_link', entityPublicId: linkId, propertyPublicId: t.property_public_id,
      summary: `Made a payment link, good for ${LINK_DAYS} days${amount ? `, asking for ${rupees(amount)}` : ''}`,
    }, conn);
    const [[row]] = await conn.query('SELECT * FROM `pay_link` WHERE `public_id` = ?', [linkId]);
    return { pay_link: { ...serializeLink(row), url: `${APP_BASE_URL}/pay/${token}` } };
  });
}

async function activeLink(db, ownerAccountId, tenancyId) {
  const [[row]] = await db.query('SELECT * FROM `pay_link` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `revoked_at` IS NULL AND `source` = \'owner\' LIMIT 1', [tenancyId, ownerAccountId]);
  return row || null;
}

// GET /tenancies/:id/pay-links: whether a link is active. Never the token (it is not stored).
async function getPayLink(ownerAccountId, tenancyPublicId) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const [[t]] = await pool.query('SELECT `id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!t) throw notFound('tenancy');
  const row = await activeLink(pool, ownerAccountId, t.id);
  return { pay_link: row ? serializeLink(row) : null };
}

// DELETE /tenancies/:id/pay-links
async function revokePayLink(ownerAccountId, tenancyPublicId, ctx) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  return withTransaction(async (conn) => {
    const t = await ledger.lockTenancy(conn, ownerAccountId, 'public_id', publicId);
    if (!t) throw notFound('tenancy');
    const row = await activeLink(conn, ownerAccountId, t.id);
    if (!row) return { revoked: false };
    await conn.query('UPDATE `pay_link` SET `revoked_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [row.id, ownerAccountId]);
    await audit.record(ctx, {
      action: ACTIONS.PAY_LINK_REVOKE, entityType: 'pay_link', entityPublicId: row.public_id, propertyPublicId: t.property_public_id,
      summary: 'Revoked the payment link of a tenancy',
    }, conn);
    return { revoked: true };
  });
}

// The "Pay Dues" button of the WhatsApp bot. Makes a short lived link of its own (source 'bot') and replaces only the previous bot link, so the link the
// owner shared keeps working. Only the SHA-256 is stored; the raw token goes straight into the button URL. Returns the full url or null when payment links
// are not set up (no APP_BASE_URL). Never throws for a missing setup, the bot then sends its plain text answer.
const BOT_LINK_DAYS = 7;
async function createBotPayLink(ownerAccountId, tenancyId, amountPaise) {
  const base = config.APP_BASE_URL;
  if (!base) return null;
  const token = randomBytes(32).toString('base64url');
  const amount = Number.isSafeInteger(amountPaise) && amountPaise > 0 && amountPaise <= MAX_LINK_PAISE ? amountPaise : null;
  await withTransaction(async (conn) => {
    await conn.query("UPDATE `pay_link` SET `revoked_at` = UTC_TIMESTAMP() WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `revoked_at` IS NULL AND `source` = 'bot'", [tenancyId, ownerAccountId]);
    await conn.query(
      "INSERT INTO `pay_link` (`public_id`, `owner_account_id`, `tenancy_id`, `token_hash`, `expires_at`, `created_by_user_id`, `amount_paise`, `source`) VALUES (?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? DAY), NULL, ?, 'bot')",
      [newPublicId(), ownerAccountId, tenancyId, hashToken(token), BOT_LINK_DAYS, amount]
    );
  });
  return `${base}/pay/${token}?intent=1`;
}

// GET /tenancies/:id/upi-link?amount_paise=
async function getUpiLink(ownerAccountId, tenancyPublicId, query) {
  const publicId = pathId(tenancyPublicId, 'tenancy');
  const raw = single(query.amount_paise, 'amount_paise');
  let amount = 0;
  if (raw !== undefined && raw !== '') {
    if (!/^\d{1,15}$/.test(raw) || Number(raw) < 1) throw propError(400, 'amount_paise must be a whole number of paise above 0');
    amount = Number(raw);
  }
  const [[t]] = await pool.query('SELECT `id`, `property_id` FROM `tenancy` WHERE `public_id` = ? AND `owner_account_id` = ? LIMIT 1', [publicId, ownerAccountId]);
  if (!t) throw notFound('tenancy');
  const upi = await resolveUpi(ownerAccountId, t.property_id);
  if (!upi) throw propError(409, 'upi not configured');
  const open = await ledger.outstandingCharges(pool, ownerAccountId, t.id);
  const period = open.length > 0 ? open[0].period_start : `${todayIST().slice(0, 7)}-01`;
  return {
    upi_uri: buildUpiUri({ vpa: upi.vpa, payee: upi.payee, amountPaise: amount, note: noteFor(period) }),
    payee_name: upi.payee,
    vpa_source: upi.vpa_source,
  };
}

module.exports = { createBotPayLink, createPayLink, getPayLink, revokePayLink, getUpiLink, hashToken, TOKEN_PATTERN, LINK_DAYS };
