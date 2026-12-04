'use strict';

const pool = require('../../db/pool');
const { withTransaction } = require('../../db/tx');
const { propError, isDuplicate } = require('../properties/errors');
const { newPublicId } = require('../../utils/ids');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { logSystemEvent } = require('../syslog/systemLog.service');
const ledger = require('../tenancy/ledger');
const { n, rupees, unitLabel, dueTotals, emptyDue, today } = require('../tenancy/common');
const { getStorage, configured } = require('../../storage');
const { buildUpiUri, noteFor, resolveUpi } = require('./upi');
const { hashToken, TOKEN_PATTERN } = require('./payLinks.service');

const MAX_PENDING = 3;
const MAX_MULTIPLE = 12;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;

// The one answer for every token that is not a working link: unknown, malformed, revoked, expired, or the tenancy has ended.
function noLink() {
  return propError(404, 'not found');
}

// The link and its tenancy, or null. Nothing else is read before the token is known to be good.
async function findLink(token, db = pool) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  const [[row]] = await db.query(
    `SELECT l.id AS link_id, l.owner_account_id, l.tenancy_id, l.amount_paise AS link_amount_paise,
            t.property_id, t.rent_paise, t.status AS tenancy_status, t.room_id, t.bed_id, t.tenant_id
       FROM \`pay_link\` l
       JOIN \`tenancy\` t ON t.id = l.tenancy_id AND t.owner_account_id = l.owner_account_id
      WHERE l.token_hash = ? AND l.revoked_at IS NULL AND l.expires_at > UTC_TIMESTAMP() LIMIT 1`,
    [hashToken(token)]
  );
  if (!row || row.tenancy_status !== 'active') return null;
  return row;
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}

// GET /public/pay/:token. Exactly what the pay page shows and nothing else: no ids, no phone, no other tenant.
async function getPage(token) {
  const link = await findLink(token);
  if (!link) throw noLink();
  const a = link.owner_account_id;

  const [[info]] = await pool.query(
    `SELECT p.name AS property_name, pc.unit_label, te.name AS tenant_name, r.name AS room_name, b.label AS bed_label
       FROM \`property\` p
       JOIN \`tenant\` te ON te.id = ? AND te.owner_account_id = p.owner_account_id
       JOIN \`room\` r ON r.id = ? AND r.owner_account_id = p.owner_account_id
       LEFT JOIN \`bed\` b ON b.id = ? AND b.owner_account_id = p.owner_account_id
       LEFT JOIN \`property_config\` pc ON pc.property_id = p.id AND pc.owner_account_id = p.owner_account_id
      WHERE p.id = ? AND p.owner_account_id = ? LIMIT 1`,
    [link.tenant_id, link.room_id, link.bed_id, link.property_id, a]
  );
  if (!info) throw noLink();

  const due = (await dueTotals(a, [link.tenancy_id], today())).get(link.tenancy_id) || emptyDue();
  const outstanding = due.overdue_paise + due.pending_paise;
  // The owner may have set an amount on the link: that is what the page asks for, the due is shown beside it.
  const asked = link.link_amount_paise ? n(link.link_amount_paise) : outstanding;
  const open = await ledger.outstandingCharges(pool, a, link.tenancy_id);
  const period = open.length > 0 ? open[0].period_start : `${today().slice(0, 7)}-01`;
  const upi = await resolveUpi(a, link.property_id);
  const [[pending]] = await pool.query(
    "SELECT COUNT(*) AS cnt FROM `payment_submission` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` = 'pending_verification'",
    [link.tenancy_id, a]
  );
  await pool.query('UPDATE `pay_link` SET `last_used_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [link.link_id, a]);

  return {
    property_name: info.property_name,
    unit_label: info.unit_label || 'Unit',
    unit: unitLabel(info.room_name, info.bed_label),
    tenant_first_name: firstName(info.tenant_name),
    payee_name: upi ? upi.payee : null,
    upi_uri: upi ? buildUpiUri({ vpa: upi.vpa, payee: upi.payee, amountPaise: asked, note: noteFor(period) }) : null,
    upi_vpa: upi ? upi.vpa : null,
    amount_paise: asked,
    amount_is_custom: Boolean(link.link_amount_paise),
    outstanding_paise: outstanding,
    overdue_paise: due.overdue_paise,
    next_due_date: due.oldest_due_date,
    has_pending_submission: n(pending.cnt) > 0,
    max_amount_paise: Math.max(MAX_MULTIPLE * n(link.rent_paise), n(link.link_amount_paise)),
  };
}

// What the file really is, from its first bytes. The name and the sent content type are never trusted.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

function parseAmount(raw, maxPaise) {
  const text = typeof raw === 'number' ? String(raw) : raw;
  if (typeof text !== 'string' || !/^\d{1,15}$/.test(text) || Number(text) < 1) throw propError(400, 'amount_paise must be a whole number of paise above 0');
  const value = Number(text);
  if (value > maxPaise) throw propError(400, 'amount looks too high');
  return value;
}

function redactUtr(utr) {
  return `********${utr.slice(-4)}`;
}

// POST /public/pay/:token/submissions. body: { utr, amount_paise }, file: optional screenshot (buffer in memory).
// The tenant claims a payment; nothing is recorded in the ledger until the owner approves.
async function submit(token, body, file, meta) {
  const link = await findLink(token);
  if (!link) throw noLink();
  const { public_id: _own, ...out } = await submitFor(link, body, file, meta, { channel: 'web_link' });
  return out;
}

// The one claim path. link is { owner_account_id, tenancy_id, rent_paise, link_id } (link_id is null for the signed in tenant app).
// screenshotKey: a picture the caller already stored (the WhatsApp bot does, so it can keep it between two chat messages). The caller owns it: it is never deleted here.
async function submitFor(link, body, file, meta, { channel = 'web_link', actorUserId = null, actorRole = null, screenshotKey = null } = {}) {
  const a = link.owner_account_id;
  const input = body && typeof body === 'object' ? body : {};
  for (const key of Object.keys(input)) {
    if (key !== 'utr' && key !== 'amount_paise') throw propError(400, `field not allowed: ${key.slice(0, 60)}`);
  }

  const utr = typeof input.utr === 'string' ? input.utr.trim() : '';
  if (!/^\d{12}$/.test(utr)) throw propError(400, 'utr must be exactly 12 digits');
  const amount = parseAmount(input.amount_paise, Math.max(MAX_MULTIPLE * n(link.rent_paise), n(link.link_amount_paise || 0)));

  let ext = null;
  if (file) {
    if (!configured()) throw propError(503, 'screenshots are not set up on this server');
    if (file.size > MAX_SCREENSHOT_BYTES) throw propError(413, 'screenshot is too large (5 MB at most)');
    ext = sniffImage(file.buffer);
    if (!ext) throw propError(400, 'screenshot must be a jpeg, png or webp picture');
  }

  let key = screenshotKey || null;
  let submissionId = null;
  try {
    if (ext) key = await getStorage().put(file.buffer, ext);
    await withTransaction(async (conn) => {
      const t = await ledger.lockTenancy(conn, a, 'id', link.tenancy_id);
      if (!t || t.status !== 'active') throw noLink();

      const [[used]] = await conn.query("SELECT 1 AS hit FROM `payment` WHERE `owner_account_id` = ? AND `reference` = ? AND `status` = 'recorded' LIMIT 1", [a, utr]);
      if (used) {
        logSystemEvent({ ownerAccountId: a }, { source: 'billing', level: 'warn', code: 'billing.duplicate_utr', status: 409, message: 'A pay link submission used a UTR that is already recorded', metadata: { utr_last4: utr.slice(-4) } });
        throw propError(409, 'utr already used');
      }
      const [[pending]] = await conn.query("SELECT COUNT(*) AS cnt FROM `payment_submission` WHERE `tenancy_id` = ? AND `owner_account_id` = ? AND `status` = 'pending_verification'", [t.id, a]);
      if (n(pending.cnt) >= MAX_PENDING) throw propError(429, 'too many payments are waiting for your owner to confirm, please wait');

      submissionId = newPublicId();
      const publicId = submissionId;
      try {
        await conn.query(
          `INSERT INTO \`payment_submission\` (\`public_id\`, \`owner_account_id\`, \`property_id\`, \`tenancy_id\`, \`pay_link_id\`, \`channel\`, \`utr_number\`, \`amount_paise\`, \`screenshot_key\`, \`status\`, \`submitted_at\`)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_verification', UTC_TIMESTAMP())`,
          [publicId, a, t.property_id, t.id, link.link_id || null, channel, utr, amount, key]
        );
      } catch (err) {
        if (isDuplicate(err)) throw propError(409, 'utr already used');
        throw err;
      }
      if (link.link_id) await conn.query('UPDATE `pay_link` SET `last_used_at` = UTC_TIMESTAMP() WHERE `id` = ? AND `owner_account_id` = ?', [link.link_id, a]);
      await audit.recordStrict({ ownerAccountId: a, actorUserId, actorRole, ip: meta.ip || null, userAgent: meta.userAgent || null, requestId: meta.requestId || null }, {
        action: ACTIONS.PAYMENT_SUBMISSION_CREATE, entityType: 'payment_submission', entityPublicId: publicId, propertyPublicId: t.property_public_id,
        summary: `A tenant sent a payment claim of ${rupees(amount)} ${channel === 'tenant_app' ? 'from the tenant app' : channel === 'whatsapp' ? 'on WhatsApp' : 'through the payment link'} (UTR ending ${utr.slice(-4)}${key ? ', with a screenshot' : ''})`,
        changes: { channel: { from: null, to: channel }, amount_paise: { from: null, to: amount } },
      }, conn);
    });
  } catch (err) {
    if (key && key !== screenshotKey) await getStorage().delete(key).catch(() => {});
    throw err;
  }
  require('../notifications/notifications.service').paymentToVerify(a, link.tenancy_id, amount, utr);
  return { received: true, status: 'pending_verification', amount_paise: amount, utr_number: redactUtr(utr), public_id: submissionId };
}

module.exports = { getPage, submit, submitFor, findLink, sniffImage, MAX_SCREENSHOT_BYTES, MAX_PENDING };
