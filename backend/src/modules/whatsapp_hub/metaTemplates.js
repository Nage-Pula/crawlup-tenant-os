'use strict';

// The two Meta Graph calls the WhatsApp hub needs, kept apart so a test can stub fetch and so the token never leaves this file.
//   submit  POST /{WABA_ID}/message_templates      sends a template for approval (status comes back PENDING, sometimes APPROVED at once)
//   status  GET  /{WABA_ID}/message_templates?name= reads the current approval status and the rejection reason
// Errors carry a short, safe message for the host (Meta's own user message when it gives one). The token and phone numbers are never in it.

const config = require('../../config/env');
const { propError } = require('../properties/errors');

const base = () => `https://graph.facebook.com/${config.WHATSAPP.apiVersion}`;

function ready() {
  return Boolean(config.WHATSAPP.accessToken && config.WHATSAPP.wabaId);
}

async function call(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${config.WHATSAPP.accessToken}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
  } catch (_e) {
    throw propError(502, 'Could not reach WhatsApp (Meta). Try again in a minute.');
  }
  let json = null;
  try { json = await res.json(); } catch (_e) { /* no body */ }
  if (!res.ok) {
    const e = json && json.error ? json.error : {};
    const msg = String(e.error_user_msg || e.error_user_title || e.message || 'Meta refused the request').replace(/[\r\n]+/g, ' ').slice(0, 200);
    throw propError(res.status >= 500 ? 502 : 400, `Meta: ${msg}`);
  }
  return json || {};
}

const MAP = { APPROVED: 'APPROVED', PENDING: 'PENDING', IN_APPEAL: 'PENDING', REJECTED: 'REJECTED', PAUSED: 'REJECTED', DISABLED: 'REJECTED', FLAGGED: 'REJECTED' };
const mapStatus = (s) => MAP[String(s || '').toUpperCase()] || 'PENDING';

async function submit({ name, language, category, text, examples = [], buttons = null }) {
  const out = await call('POST', `${base()}/${encodeURIComponent(config.WHATSAPP.wabaId)}/message_templates`, {
    name, language, category,
    components: [{ type: 'BODY', text, ...(examples.length > 0 ? { example: { body_text: [examples] } } : {}) }, ...(buttons ? [{ type: 'BUTTONS', buttons }] : [])],
  });
  return { id: out.id ? String(out.id).slice(0, 64) : null, status: mapStatus(out.status) };
}

// Removes a template (every language) by name. Used to drop the rejected crawlup_tenant_invite_v1. A missing template is not an error.
async function remove(name) {
  await call('DELETE', `${base()}/${encodeURIComponent(config.WHATSAPP.wabaId)}/message_templates?name=${encodeURIComponent(name)}`);
}

async function status(name) {
  const out = await call('GET', `${base()}/${encodeURIComponent(config.WHATSAPP.wabaId)}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,id,rejected_reason`);
  const hit = Array.isArray(out.data) ? out.data.find((t) => t.name === name) : null;
  if (!hit) return null;
  const reason = hit.rejected_reason && hit.rejected_reason !== 'NONE' ? String(hit.rejected_reason).slice(0, 255) : null;
  return { id: hit.id ? String(hit.id).slice(0, 64) : null, status: mapStatus(hit.status), reason };
}

module.exports = { ready, submit, status, remove, mapStatus };
