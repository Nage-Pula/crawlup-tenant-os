'use strict';

// The WhatsApp Business numbers an account has connected (Embedded Signup or by hand), and which one a send goes out from.
// A number is accepted only after Meta confirms that the given token can see it under the given WABA. Tokens are stored encrypted.
const pool = require('../../db/pool');
const config = require('../../config/env');
const runtime = require('../../config/runtimeSettings');
const { propError, isDuplicate } = require('../properties/errors');
const { ACTIONS } = require('../audit/actions');
const audit = require('../audit/audit.service');
const { newPublicId, isUuid } = require('../../utils/ids');
const { iso } = require('../tenancy/common');
const graph = require('./graph');

const MAX_NUMBERS = 10;
const META_ID = /^\d{5,32}$/;
const FIELDS = 'id,display_phone_number,verified_name,quality_rating,platform_type';

const secretKey = (phoneNumberId) => `bsp:${phoneNumberId}`;

const view = (r) => ({
  public_id: r.public_id, business_name: r.business_name, waba_id: r.waba_id, phone_number_id: r.phone_number_id,
  display_phone_number: r.display_phone_number, quality_rating: r.quality_rating, messaging_limit_tier: r.messaging_limit_tier,
  status: r.status, is_default: Boolean(r.is_default), webhook_subscribed: Boolean(r.webhook_subscribed), connected_at: r.connected_at ? iso(r.connected_at) : null,
});

function text(v, name, min, max) {
  if (typeof v !== 'string') throw propError(400, `${name} is required`);
  const s = v.replace(/[\u0000-\u001F]/g, ' ').trim();
  if (s.length < min || s.length > max) throw propError(400, `${name} must be ${min} to ${max} characters`);
  return s;
}
function metaId(v, name) {
  if (typeof v !== 'string' || !META_ID.test(v.trim())) throw propError(400, `${name} must be the number shown in Meta (digits only)`);
  return v.trim();
}
function onlyFields(body, allowed) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw propError(400, 'request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  return body;
}

function signupConfig() {
  const appId = runtime.get('META_APP_ID') || '';
  const configId = runtime.get('META_CONFIG_ID') || '';
  return {
    embedded_signup: Boolean(appId && configId && config.WHATSAPP.appSecret),
    app_id: appId || null, config_id: configId || null, api_version: config.WHATSAPP.apiVersion,
    platform_fallback: runtime.getBool('WHATSAPP_BSP_PLATFORM_FALLBACK'),
  };
}

async function list(owner) {
  const [rows] = await pool.query('SELECT * FROM `whatsapp_connected_account` WHERE `account_id` = ? ORDER BY `status` = \'disconnected\', `is_default` DESC, `id`', [owner]);
  return { connections: rows.map(view) };
}

async function find(owner, publicId) {
  if (!isUuid(publicId)) throw propError(404, 'connection not found');
  const [[row]] = await pool.query('SELECT * FROM `whatsapp_connected_account` WHERE `public_id` = ? AND `account_id` = ?', [publicId.toLowerCase(), owner]);
  if (!row) throw propError(404, 'connection not found');
  return row;
}

// The number as Meta describes it to this token, or a 400 when the token can not see it under this WABA.
async function lookup(wabaId, phoneNumberId, token) {
  const r = await graph.call('GET', `/${wabaId}/phone_numbers?fields=${FIELDS}&limit=100`, { token });
  const hit = (Array.isArray(r.data) ? r.data : []).find((p) => String(p.id) === phoneNumberId);
  if (!hit) throw propError(400, 'Meta does not list that phone number id under that WhatsApp Business Account');
  // Not every API version answers this field, so it is asked for on its own and may stay empty.
  const tier = await graph.raw('GET', `/${phoneNumberId}?fields=messaging_limit_tier`, { token });
  return { ...hit, messaging_limit_tier: tier.ok ? tier.json.messaging_limit_tier : null };
}

const clip = (v, n) => (v === null || v === undefined || v === '' ? null : String(v).slice(0, n));
const registered = (p) => (p.platform_type === 'NOT_APPLICABLE' ? 'pending' : 'connected');

function checkPin(pin) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) throw propError(400, 'pin must be 6 digits');
  return pin;
}

async function save(owner, { businessName, wabaId, phoneNumberId, token, pin }, ctx) {
  if (phoneNumberId === config.WHATSAPP.phoneNumberId || wabaId === config.WHATSAPP.wabaId) throw propError(409, 'that number belongs to the platform and can not be connected');
  const [[existing]] = await pool.query('SELECT * FROM `whatsapp_connected_account` WHERE `phone_number_id` = ?', [phoneNumberId]);
  if (existing && existing.account_id !== owner && existing.status !== 'disconnected') throw propError(409, 'that number is already connected to another account');
  const [[n]] = await pool.query("SELECT COUNT(*) AS c, SUM(`is_default`) AS d FROM `whatsapp_connected_account` WHERE `account_id` = ? AND `status` <> 'disconnected' AND `phone_number_id` <> ?", [owner, phoneNumberId]);
  if (Number(n.c) >= MAX_NUMBERS) throw propError(409, `you can connect up to ${MAX_NUMBERS} numbers`);

  let info = await lookup(wabaId, phoneNumberId, token);
  if (pin) {
    await graph.call('POST', `/${phoneNumberId}/register`, { token, body: { messaging_product: 'whatsapp', pin } });
    info = { ...info, platform_type: 'CLOUD_API' };
  }
  // Without this subscription Meta sends no delivery statuses. A refusal does not stop the connection; the screen says so.
  const sub = await graph.raw('POST', `/${wabaId}/subscribed_apps`, { token });

  const row = [businessName || clip(info.verified_name, 120) || 'WhatsApp number', wabaId, clip(info.display_phone_number, 32), runtime.encrypt(token, secretKey(phoneNumberId)),
    clip(info.quality_rating, 20), clip(info.messaging_limit_tier, 40), registered(info), Number(n.d || 0) > 0 ? 0 : 1, sub.ok ? 1 : 0, new Date()];
  if (existing && existing.account_id !== owner) await pool.query("DELETE FROM `whatsapp_connected_account` WHERE `id` = ? AND `status` = 'disconnected'", [existing.id]);
  let publicId;
  if (existing && existing.account_id === owner) {
    publicId = existing.public_id;
    await pool.query('UPDATE `whatsapp_connected_account` SET `business_name` = ?, `waba_id` = ?, `display_phone_number` = ?, `access_token_encrypted` = ?, `quality_rating` = ?, `messaging_limit_tier` = ?, `status` = ?, `is_default` = ?, `webhook_subscribed` = ?, `connected_at` = ? WHERE `id` = ?', [...row, existing.id]);
  } else {
    publicId = newPublicId();
    try {
      await pool.query('INSERT INTO `whatsapp_connected_account` (`business_name`, `waba_id`, `display_phone_number`, `access_token_encrypted`, `quality_rating`, `messaging_limit_tier`, `status`, `is_default`, `webhook_subscribed`, `connected_at`, `public_id`, `account_id`, `phone_number_id`) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [...row, publicId, owner, phoneNumberId]);
    } catch (err) {
      if (isDuplicate(err)) throw propError(409, 'that number is already connected');
      throw err;
    }
  }
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_NUMBER, entityType: 'whatsapp_connection', entityPublicId: publicId, summary: `Connected a WhatsApp number (${clip(info.display_phone_number, 32) || phoneNumberId})` });
  return { connection: view(await find(owner, publicId)) };
}

async function connectManual(owner, body, ctx) {
  const b = onlyFields(body, ['business_name', 'waba_id', 'phone_number_id', 'access_token', 'pin']);
  return save(owner, {
    businessName: b.business_name ? text(b.business_name, 'business_name', 2, 120) : null,
    wabaId: metaId(b.waba_id, 'waba_id'), phoneNumberId: metaId(b.phone_number_id, 'phone_number_id'),
    token: text(b.access_token, 'access_token', 20, 600), pin: b.pin ? checkPin(b.pin) : null,
  }, ctx);
}

// Meta's Embedded Signup popup hands the browser a short lived code; it is exchanged here, with the app secret, for the client's token.
async function connectEmbedded(owner, body, ctx) {
  const b = onlyFields(body, ['business_name', 'code', 'waba_id', 'phone_number_id', 'pin']);
  if (!signupConfig().embedded_signup) throw propError(409, 'Embedded Signup is not set up on this server. Connect the number by hand instead.');
  const code = text(b.code, 'code', 5, 1000);
  const wabaId = metaId(b.waba_id, 'waba_id');
  const phoneNumberId = metaId(b.phone_number_id, 'phone_number_id');
  const q = new URLSearchParams({ client_id: runtime.get('META_APP_ID'), client_secret: config.WHATSAPP.appSecret, code });
  const r = await graph.call('GET', `/oauth/access_token?${q}`);
  if (!r.access_token) throw propError(400, 'Meta did not return a token. Start the signup again.');
  return save(owner, { businessName: b.business_name ? text(b.business_name, 'business_name', 2, 120) : null, wabaId, phoneNumberId, token: String(r.access_token), pin: b.pin ? checkPin(b.pin) : null }, ctx);
}

const tokenOf = (row) => runtime.decrypt(row.access_token_encrypted, secretKey(row.phone_number_id));

async function refresh(owner, publicId) {
  const row = await find(owner, publicId);
  if (row.status === 'disconnected') throw propError(409, 'this number is disconnected. Connect it again.');
  const info = await lookup(row.waba_id, row.phone_number_id, tokenOf(row));
  await pool.query('UPDATE `whatsapp_connected_account` SET `display_phone_number` = ?, `quality_rating` = ?, `messaging_limit_tier` = ?, `status` = ? WHERE `id` = ?',
    [clip(info.display_phone_number, 32), clip(info.quality_rating, 20), clip(info.messaging_limit_tier, 40), registered(info), row.id]);
  return { connection: view(await find(owner, publicId)) };
}

// Registers a new number on the Cloud API with its 6 digit two step PIN.
async function register(owner, publicId, body) {
  const b = onlyFields(body, ['pin']);
  const pin = checkPin(b.pin);
  const row = await find(owner, publicId);
  if (row.status === 'disconnected') throw propError(409, 'this number is disconnected. Connect it again.');
  await graph.call('POST', `/${row.phone_number_id}/register`, { token: tokenOf(row), body: { messaging_product: 'whatsapp', pin } });
  await pool.query("UPDATE `whatsapp_connected_account` SET `status` = 'connected' WHERE `id` = ?", [row.id]);
  return { connection: view(await find(owner, publicId)) };
}

async function makeDefault(owner, publicId) {
  const row = await find(owner, publicId);
  if (row.status !== 'connected') throw propError(409, 'only a connected number can be the default');
  await pool.query('UPDATE `whatsapp_connected_account` SET `is_default` = (`id` = ?) WHERE `account_id` = ?', [row.id, owner]);
  return { connection: view(await find(owner, publicId)) };
}

async function disconnect(owner, publicId, ctx) {
  const row = await find(owner, publicId);
  await pool.query("UPDATE `whatsapp_connected_account` SET `status` = 'disconnected', `access_token_encrypted` = NULL, `is_default` = 0, `webhook_subscribed` = 0 WHERE `id` = ?", [row.id]);
  if (row.is_default) await pool.query("UPDATE `whatsapp_connected_account` SET `is_default` = 1 WHERE `account_id` = ? AND `status` = 'connected' ORDER BY `id` LIMIT 1", [owner]);
  await audit.record(ctx, { action: ACTIONS.WHATSAPP_NUMBER, entityType: 'whatsapp_connection', entityPublicId: row.public_id, summary: `Disconnected a WhatsApp number (${row.display_phone_number || row.phone_number_id})` });
  return { connection: view(await find(owner, publicId)) };
}

// The connected number a send of this account goes out from: the one asked for (public id or phone number id), else the default. null when none.
async function senderFor(owner, from = null) {
  const args = [owner];
  let pick = '';
  if (from) { pick = 'AND (`public_id` = ? OR `phone_number_id` = ?)'; args.push(String(from).toLowerCase(), String(from)); }
  const [[row]] = await pool.query(`SELECT * FROM \`whatsapp_connected_account\` WHERE \`account_id\` = ? AND \`status\` = 'connected' ${pick} ORDER BY \`is_default\` DESC, \`id\` LIMIT 1`, args);
  return row ? { phoneNumberId: row.phone_number_id, token: tokenOf(row), display: row.display_phone_number, platform: false } : null;
}

// True for a number a client connected (even one disconnected since): what arrives on it is theirs, not the CrawlUP tenant bot's.
async function isClientNumber(phoneNumberId) {
  if (!phoneNumberId || String(phoneNumberId) === config.WHATSAPP.phoneNumberId) return false;
  const [[row]] = await pool.query('SELECT 1 AS x FROM `whatsapp_connected_account` WHERE `phone_number_id` = ? LIMIT 1', [String(phoneNumberId)]);
  return Boolean(row);
}

module.exports = { signupConfig, list, connectManual, connectEmbedded, refresh, register, makeDefault, disconnect, senderFor, isClientNumber };
