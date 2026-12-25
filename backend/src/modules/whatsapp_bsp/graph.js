'use strict';

// Meta Graph calls made with a CLIENT's own token (the platform token is never used here). Errors never carry a token, a secret or a URL.
const config = require('../../config/env');
const { propError } = require('../properties/errors');

const base = () => `https://graph.facebook.com/${config.WHATSAPP.apiVersion}`;

async function raw(method, path, { token, body, timeout = 10000 } = {}) {
  let res;
  try {
    res = await fetch(`${base()}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (_e) {
    return { ok: false, status: 0, code: null, message: 'Could not reach WhatsApp (Meta). Try again in a minute.' };
  }
  let json = null;
  try { json = await res.json(); } catch (_e) { /* no body */ }
  if (res.ok) return { ok: true, status: res.status, json: json || {} };
  const e = json && json.error ? json.error : {};
  const message = String((e.error_data && e.error_data.details) || e.error_user_msg || e.message || 'Meta refused the request').replace(/[\r\n]+/g, ' ').slice(0, 200);
  return { ok: false, status: res.status, code: Number.isFinite(Number(e.code)) ? Number(e.code) : null, message };
}

// For the setup screens: a Meta refusal becomes a 400 with Meta's own words.
async function call(method, path, opts) {
  const r = await raw(method, path, opts);
  if (!r.ok) throw propError(r.status === 0 || r.status >= 500 ? 502 : 400, r.status === 0 ? r.message : `Meta: ${r.message}`);
  return r.json;
}

module.exports = { raw, call };
