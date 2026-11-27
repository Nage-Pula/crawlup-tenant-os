'use strict';

// Sends the sign in code as a WhatsApp "authentication" template through the Meta Graph API.
// The template (WHATSAPP_OTP_TEMPLATE_NAME) has {{1}} in the body and a copy code / URL button that takes the same code.
// The access token and the code are never logged. In development without a token nothing is sent.

const { IS_PRODUCTION, DEV_OTP_ENABLED, WHATSAPP } = require('../../config/env');
const { logSystemEvent } = require('../syslog/systemLog.service');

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
    let meta = '';
    try { const j = await res.json(); meta = j && j.error ? ` meta_code=${j.error.code} ${String(j.error.message || '').slice(0, 120)}` : ''; } catch (_e) { /* no body */ }
    throw new Error(`whatsapp send failed status=${res.status}${meta}`.replace(/\d{6}/g, '******'));
  }
}

// Resolves { sent: true } or { sent: false, dev: true }. Throws an Error with a safe message (no token, no code, no phone) on failure.
async function sendWhatsAppOtp(phoneE164, otpCode) {
  if (!WHATSAPP.accessToken || !WHATSAPP.phoneNumberId) {
    if (IS_PRODUCTION) throw new Error('whatsapp is not configured');
    // Not production: say so, and show the code only when the explicit dev switch (ALLOW_DEV_OTP) is on.
    console.log(DEV_OTP_ENABLED
      ? `\n[DEV WHATSAPP OTP] not configured, nothing sent. ${phoneE164} -> ${otpCode}\n`
      : '[DEV WHATSAPP OTP] not configured, nothing sent.');
    return { sent: false, dev: true };
  }
  await postPayload(buildPayload(phoneE164, otpCode));
  return { sent: true };
}

const bodyTemplate = (phoneE164, name, values) => ({
  messaging_product: 'whatsapp',
  to: phoneE164.replace(/^\+/, ''),
  type: 'template',
  template: {
    name,
    language: { code: WHATSAPP.otpLang },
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

module.exports = { sendWhatsAppOtp, sendRentDueReminder, sendPaymentReceiptConfirmation, buildPayload, bodyTemplate };
