'use strict';

// POST /api/v1/bsp/messages/send. A message goes out from the account's own connected number. CrawlUP's own number is used only when the platform
// switches WHATSAPP_BSP_PLATFORM_FALLBACK on, and then only for the account's own approved templates: never free text, never a platform template
// (a sign in code template in a stranger's hands would be a phishing tool).
const pool = require('../../db/pool');
const config = require('../../config/env');
const runtime = require('../../config/runtimeSettings');
const { propError } = require('../properties/errors');
const accounts = require('./accounts.service');
const log = require('./log.service');
const graph = require('./graph');

const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/;
const INTERACTIVE_TYPES = ['button', 'list', 'cta_url'];

function obj(v, name, allowed) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw propError(400, `${name} must be a JSON object`);
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw propError(400, `field not allowed: ${k.slice(0, 40)}`);
  return v;
}

function param(v, name) {
  if ((typeof v !== 'string' && typeof v !== 'number') || String(v).trim() === '' || String(v).length > 1024) throw propError(400, `${name} must be 1 to 1024 characters`);
  return String(v);
}

function templatePayload(t) {
  obj(t, 'template', ['name', 'language', 'body', 'buttons']);
  if (typeof t.name !== 'string' || !TEMPLATE_NAME.test(t.name)) throw propError(400, 'template.name must be the approved template name (small letters, digits, underscores)');
  if (t.language !== undefined && (typeof t.language !== 'string' || !/^[a-z]{2,3}(_[A-Z]{2})?$/.test(t.language))) throw propError(400, 'template.language must be a code such as en or en_US');
  const body = t.body === undefined ? [] : t.body;
  const buttons = t.buttons === undefined ? [] : t.buttons;
  if (!Array.isArray(body) || body.length > 20) throw propError(400, 'template.body must be a list of up to 20 values');
  if (!Array.isArray(buttons) || buttons.length > 10) throw propError(400, 'template.buttons must be a list of up to 10 buttons');
  const components = [];
  if (body.length) components.push({ type: 'body', parameters: body.map((v, i) => ({ type: 'text', text: param(v, `template.body[${i}]`) })) });
  buttons.forEach((b, i) => {
    obj(b, `template.buttons[${i}]`, ['index', 'type', 'value']);
    const type = b.type || 'url';
    if (!['url', 'quick_reply'].includes(type)) throw propError(400, 'template.buttons[].type must be url or quick_reply');
    const index = b.index === undefined ? i : b.index;
    if (!Number.isInteger(index) || index < 0 || index > 9) throw propError(400, 'template.buttons[].index must be 0 to 9');
    const value = param(b.value, `template.buttons[${i}].value`);
    components.push({ type: 'button', sub_type: type, index: String(index), parameters: [type === 'url' ? { type: 'text', text: value } : { type: 'payload', payload: value }] });
  });
  return { name: t.name, language: { code: t.language || 'en' }, ...(components.length ? { components } : {}) };
}

function parse(body) {
  const b = obj(body, 'request body', ['to', 'type', 'from', 'template', 'text', 'interactive']);
  const to = typeof b.to === 'string' ? b.to.replace(/[\s()+-]/g, '') : '';
  if (!/^[1-9]\d{9,14}$/.test(to)) throw propError(400, 'to must be a phone number with its country code, for example 919876543210');
  if (b.from !== undefined && (typeof b.from !== 'string' || b.from.length > 40)) throw propError(400, 'from must be a connection id or a phone number id');
  const type = b.type || 'template';
  const msg = { messaging_product: 'whatsapp', recipient_type: 'individual', to, type };
  if (type === 'template') msg.template = templatePayload(b.template);
  else if (type === 'text') {
    const t = obj(b.text, 'text', ['body', 'preview_url']);
    if (typeof t.body !== 'string' || !t.body.trim() || t.body.length > 4096) throw propError(400, 'text.body must be 1 to 4096 characters');
    msg.text = { body: t.body, preview_url: t.preview_url === true };
  } else if (type === 'interactive') {
    const i = obj(b.interactive, 'interactive', ['type', 'header', 'body', 'footer', 'action']);
    if (!INTERACTIVE_TYPES.includes(i.type)) throw propError(400, `interactive.type must be one of ${INTERACTIVE_TYPES.join(', ')}`);
    if (!i.body || !i.action) throw propError(400, 'interactive.body and interactive.action are required');
    if (JSON.stringify(i).length > 10000) throw propError(400, 'interactive is too large');
    msg.interactive = i;
  } else throw propError(400, 'type must be template, text or interactive');
  return { msg, to, type, from: b.from || null };
}

// The platform number, only under the rules in the header. Returns the sender and the template's category.
async function platformSender(owner, msg) {
  if (!runtime.getBool('WHATSAPP_BSP_PLATFORM_FALLBACK') || !config.WHATSAPP.accessToken || !config.WHATSAPP.phoneNumberId) throw propError(409, 'connect your own WhatsApp Business number first');
  if (msg.type !== 'template') throw propError(403, 'connect your own WhatsApp Business number to send text or interactive messages');
  const [[own]] = await pool.query("SELECT `category` FROM `whatsapp_custom_template` WHERE `account_id` = ? AND `meta_template_name` = ? AND `meta_status` = 'APPROVED' LIMIT 1", [owner, msg.template.name]);
  if (!own) throw propError(403, 'the shared number only sends your own approved templates');
  return { sender: { phoneNumberId: config.WHATSAPP.phoneNumberId, token: config.WHATSAPP.accessToken, display: null, platform: true }, category: own.category };
}

async function send(owner, body) {
  const { msg, to, type, from } = parse(body);
  let sender = await accounts.senderFor(owner, from);
  let category = type === 'template' ? null : 'service';
  if (!sender) {
    if (from) throw propError(404, 'from is not a connected number of this account');
    ({ sender, category } = await platformSender(owner, msg));
  }
  const logId = await log.open(owner, { source: 'api', to, type, templateName: msg.template && msg.template.name, category });
  const r = await graph.raw('POST', `/${sender.phoneNumberId}/messages`, { token: sender.token, body: msg });
  const wamid = r.ok && r.json.messages && r.json.messages[0] && r.json.messages[0].id;
  if (!wamid) {
    const reason = r.ok ? 'Meta did not return a message id' : r.message;
    await log.refused(logId, r.code, reason);
    // A refusal from Meta (4xx) is the caller's to fix; anything else is a gateway error. A timeout may still have been delivered.
    throw propError(r.status >= 400 && r.status < 500 ? 422 : 502, reason, { error_code: r.code, log_id: logId });
  }
  await log.accepted(logId, wamid);
  return { message_id: wamid, status: 'queued', to, log_id: logId, from: sender.platform ? 'shared' : sender.display };
}

module.exports = { send, parse };
