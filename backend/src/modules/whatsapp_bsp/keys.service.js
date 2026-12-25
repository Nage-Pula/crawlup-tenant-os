'use strict';

// API keys for the public gateway. A key is 192 random bits, shown once; only its SHA-256 is stored.
const crypto = require('crypto');
const pool = require('../../db/pool');
const { propError } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { newPublicId, isUuid } = require('../../utils/ids');
const { iso } = require('../tenancy/common');

const MAX_ACTIVE = 10;
const PREFIX = 'cup_live_';
const KEY_PATTERN = /^cup_live_[A-Za-z0-9_-]{32}$/;
const hash = (key) => crypto.createHash('sha256').update(key).digest('hex');

const view = (r) => ({ public_id: r.public_id, label: r.label, key_prefix: r.key_prefix, is_active: Boolean(r.is_active), last_used_at: r.last_used_at ? iso(r.last_used_at) : null, created_at: iso(r.created_at) });

async function list(owner) {
  const [rows] = await pool.query('SELECT * FROM `whatsapp_api_key` WHERE `account_id` = ? ORDER BY `is_active` DESC, `id` DESC LIMIT 100', [owner]);
  return { keys: rows.map(view) };
}

async function create(owner, body, ctx) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (k !== 'label') throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  const label = typeof body.label === 'string' ? body.label.replace(/[\u0000-\u001F]/g, ' ').trim() : '';
  if (label.length < 2 || label.length > 80) throw propError(400, 'label must be 2 to 80 characters');
  const [[n]] = await pool.query('SELECT COUNT(*) AS c FROM `whatsapp_api_key` WHERE `account_id` = ? AND `is_active` = 1', [owner]);
  if (Number(n.c) >= MAX_ACTIVE) throw propError(409, `you can have up to ${MAX_ACTIVE} active keys. Revoke one first.`);
  const key = `${PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
  const publicId = newPublicId();
  await pool.query('INSERT INTO `whatsapp_api_key` (`public_id`, `account_id`, `label`, `key_prefix`, `key_hash`) VALUES (?, ?, ?, ?, ?)', [publicId, owner, label, key.slice(0, PREFIX.length + 4), hash(key)]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_API_KEY, entityType: 'whatsapp_api_key', entityPublicId: publicId, summary: `Created the WhatsApp API key ${label}` });
  const [[row]] = await pool.query('SELECT * FROM `whatsapp_api_key` WHERE `public_id` = ?', [publicId]);
  return { key: view(row), secret: key };
}

async function revoke(owner, publicId, ctx) {
  if (!isUuid(publicId)) throw propError(404, 'key not found');
  const [[row]] = await pool.query('SELECT * FROM `whatsapp_api_key` WHERE `public_id` = ? AND `account_id` = ?', [publicId.toLowerCase(), owner]);
  if (!row) throw propError(404, 'key not found');
  await pool.query('UPDATE `whatsapp_api_key` SET `is_active` = 0 WHERE `id` = ?', [row.id]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_API_KEY, entityType: 'whatsapp_api_key', entityPublicId: row.public_id, summary: `Revoked the WhatsApp API key ${row.label}` });
  return { key: view({ ...row, is_active: 0 }) };
}

// The account a key belongs to, or null. A revoked key and a switched off account get the same null.
async function authenticate(key) {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) return null;
  const [[row]] = await pool.query(
    "SELECT k.`id`, k.`account_id` FROM `whatsapp_api_key` k JOIN `owner_account` a ON a.`id` = k.`account_id` WHERE k.`key_hash` = ? AND k.`is_active` = 1 AND a.`status` = 'active'", [hash(key)]);
  if (!row) return null;
  await pool.query('UPDATE `whatsapp_api_key` SET `last_used_at` = UTC_TIMESTAMP() WHERE `id` = ?', [row.id]);
  return { keyId: row.id, accountId: row.account_id };
}

module.exports = { list, create, revoke, authenticate };
