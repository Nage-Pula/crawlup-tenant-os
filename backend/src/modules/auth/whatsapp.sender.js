'use strict';

// Sends the sign in code as a WhatsApp "authentication" template through the Meta Graph API.
// The template (WHATSAPP_OTP_TEMPLATE_NAME) has {{1}} in the body and a copy code / URL button that takes the same code.
// The access token and the code are never logged. In development without a token nothing is sent.

const config = require('../../config/env');
const { WHATSAPP } = config;
const { logSystemEvent } = require('../syslog/systemLog.service');

// Meta error codes that mean "this number cannot receive it": 131026 not on WhatsApp or undeliverable, 131030 not on the allowed list (test mode),
// 131021 sender and recipient are the same number.
const UNDELIVERABLE_CODES = new Set([131026, 131030, 131021]);

const graphUrl = () => `https://graph.facebook.com/${WHATSAPP.apiVersion}/${encodeURIComponent(WHATSAPP.phoneNumberId)}/messages`;

function buildPayload(phoneE164, code) {
  return {
    messaging_product: 'whatsapp',
    to: phoneE164.replace(/^\+/, ''),
    type: 'template',
    template: {
      name: WHATSAPP.otpTemplate,
      language: { code: WHATSAPP.otpLang },
      components: [
        { type: 'body', parameters: [{ type: 'text', text: code }] },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
      ],
    },
  };
}

// POSTs one message to the Graph API. Throws an Error with a safe message (no token, no code, no phone) on failure.
async function postPayload(payload) {
  let res;
  try {
    res = await fetch(graphUrl(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${WHATSAPP.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    throw new Error(`whatsapp request failed: ${err && err.name}`);
  }
  if (!res.ok) {
    let meta = ''; let metaCode = null;
    try { const j = await res.json(); if (j && j.error) { metaCode = Number(j.error.code); meta = ` meta_code=${j.error.code} ${String(j.error.message || '').slice(0, 120)}`; } } catch (_e) { /* no body */ }
    const failure = new Error(`whatsapp send failed status=${res.status}${meta}`.replace(/\d{6}/g, '******'));
    // Meta says the number cannot get the message (not on WhatsApp, or not allowed yet): the caller offers the authenticator app instead.
    if (metaCode !== null && UNDELIVERABLE_CODES.has(metaCode)) failure.undeliverable = true;
    throw failure;
  }
}

// Resolves { sent: true } or { sent: false, dev: true }. Throws an Error with a safe message (no token, no code, no phone) on failure.
async function sendWhatsAppOtp(phoneE164, otpCode) {
  if (!WHATSAPP.accessToken || !WHATSAPP.phoneNumberId) {
    if (config.IS_PRODUCTION) { const e = new Error('whatsapp is not configured'); e.notConfigured = true; throw e; }
    // Not production: say so, and show the code only when the explicit dev switch (ALLOW_DEV_OTP) is on.
    console.log(config.DEV_OTP_ENABLED
      ? `\n[DEV WHATSAPP OTP] not configured, nothing sent. ${phoneE164} -> ${otpCode}\n`
      : '[DEV WHATSAPP OTP] not configured, nothing sent.');
    return { sent: false, dev: true };
  }
  await postPayload(buildPayload(phoneE164, otpCode));
  return { sent: true };
}

// Utility templates (reminder, receipt, login link) all take their language from WHATSAPP_TEMPLATE_LANG.
const bodyTemplate = (phoneE164, name, values, lang = WHATSAPP.templateLang) => ({
  messaging_product: 'whatsapp',
  to: phoneE164.replace(/^\+/, ''),
  type: 'template',
  template: {
    name,
    language: { code: lang },
    components: [{ type: 'body', parameters: values.map((v) => ({ type: 'text', text: String(v === null || v === undefined || v === '' ? '-' : v).replace(/[\n\t]+/g, ' ').slice(0, 200) })) }],
  },
});

// Utility templates never throw: a Meta failure is logged to system_event_log (source 'whatsapp') and { sent: false } comes back,
// so the host's request carries on. ctx is the Express req or { ownerAccountId }.
async function sendUtility(code, templateName, phoneE164, values, ctx) {
  if (!WHATSAPP.accessToken || !WHATSAPP.phoneNumberId) return { sent: false, skipped: 'not_configured' };
  try {
    await postPayload(bodyTemplate(phoneE164, templateName, values));
    return { sent: true };
  } catch (err) {
    logSystemEvent(ctx, { source: 'whatsapp', level: 'error', code, status: 502, message: String(err && err.message).slice(0, 300), metadata: { template: templateName } });
    return { sent: false, error: true };
  }
}

// {{1}} tenant, {{2}} amount, {{3}} unit, {{4}} property, {{5}} due date, {{6}} owner UPI id.
function sendRentDueReminder(phoneE164, d, ctx) {
  return sendUtility('whatsapp.reminder_send_failed', WHATSAPP.reminderTemplate, phoneE164,
    [d.tenantName, d.amountFormatted, d.unitLabel, d.propertyName, d.dueDate, d.ownerUpiId], ctx);
}

// {{1}} tenant, {{2}} amount, {{3}} UTR, {{4}} property, {{5}} receipt number.
function sendPaymentReceiptConfirmation(phoneE164, d, ctx) {
  return sendUtility('whatsapp.receipt_send_failed', WHATSAPP.receiptTemplate, phoneE164,
    [d.tenantName, d.amountFormatted, d.utrNumber, d.propertyName, d.receiptNumber], ctx);
}

// {{1}} tenant first name, {{2}} the tenant app link. Never carries a password: the owner shares that separately.
function sendTenantLoginLink(phoneE164, d, ctx) {
  return sendUtility('whatsapp.login_link_send_failed', WHATSAPP.loginLinkTemplate, phoneE164, [d.firstName, d.appUrl], ctx);
}

function whatsappConfigured() {
  return Boolean(WHATSAPP.accessToken && WHATSAPP.phoneNumberId);
}

module.exports = { sendTenantLoginLink, whatsappConfigured, sendWhatsAppOtp, sendRentDueReminder, sendPaymentReceiptConfirmation, buildPayload, bodyTemplate };
