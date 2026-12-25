'use strict';

// Sends the sign in code as a WhatsApp "authentication" template through the Meta Graph API.
// The template (WHATSAPP_OTP_TEMPLATE_NAME) has {{1}} in the body and a copy code / URL button that takes the same code.
// The access token and the code are never logged. In development without a token nothing is sent.

const config = require('../../config/env');
const { WHATSAPP } = config;
const { logSystemEvent } = require('../syslog/systemLog.service');
const templates = require('../message_templates/registry');
const { viaOwnNumber } = require('../whatsapp_bsp/appRoute');

// Tenant facing hooks without a quick reply button: these may leave from the host's own connected number.
const OWN_NUMBER_HOOKS = new Set(['rent_reminder', 'receipt_confirmation', 'login_link', 'rent_due', 'utility_bill']);
const ownerOf = (ctx) => (ctx && ((ctx.context && ctx.context.ownerAccountId) || ctx.ownerAccountId)) || null;

// Meta error codes that mean "this number cannot receive it": 131026 not on WhatsApp or undeliverable, 131030 not on the allowed list (test mode),
// 131021 sender and recipient are the same number.
const UNDELIVERABLE_CODES = new Set([131026, 131030, 131021]);

const graphUrl = () => `https://graph.facebook.com/${WHATSAPP.apiVersion}/${encodeURIComponent(WHATSAPP.phoneNumberId)}/messages`;

// A code is good for 10 minutes. message_validity_period (seconds) tells WhatsApp to drop the message instead of delivering it late, to a phone that
// was off, long after the code stopped working. Meta can refuse the field on an older API version or number; sendWhatsAppOtp then sends without it.
const OTP_VALIDITY_SECONDS = 600;

function buildPayload(phoneE164, code, { withValidity = true } = {}) {
  return {
    messaging_product: 'whatsapp',
    to: phoneE164.replace(/^\+/, ''),
    type: 'template',
    ...(withValidity ? { message_validity_period: OTP_VALIDITY_SECONDS } : {}),
    template: {
      name: WHATSAPP.otpTemplate,
      language: { code: templates.pick('otp').lang || WHATSAPP.otpLang },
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
    failure.httpStatus = res.status;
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
  try {
    await postPayload(buildPayload(phoneE164, otpCode));
  } catch (err) {
    // The only thing we added is the validity period: when Meta answers a plain 400 (not "cannot deliver to this number"), try once more without it,
    // so a refused optional field never stops someone signing in.
    if (!(err && err.httpStatus === 400 && !err.undeliverable)) throw err;
    await postPayload(buildPayload(phoneE164, otpCode, { withValidity: false }));
  }
  return { sent: true };
}

// Utility templates (reminder, receipt, login link) all take their language from WHATSAPP_TEMPLATE_LANG.
const bodyTemplate = (phoneE164, name, values, lang = WHATSAPP.templateLang, urlSuffix = null, quickReplyPayload = null) => ({
  messaging_product: 'whatsapp',
  to: phoneE164.replace(/^\+/, ''),
  type: 'template',
  template: {
    name,
    language: { code: lang },
    components: [
      { type: 'body', parameters: values.map((v) => ({ type: 'text', text: String(v === null || v === undefined || v === '' ? '-' : v).replace(/[\n\t]+/g, ' ').slice(0, 200) })) },
      // A template with a dynamic URL button (".../pay/{{1}}") takes the part that replaces {{1}} here. A static button needs no component.
      ...(urlSuffix ? [{ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: String(urlSuffix).slice(0, 200) }] }] : []),
      // A quick reply button can carry a payload that comes back with the tap (button.payload), so the webhook knows which bill it was for.
      ...(quickReplyPayload ? [{ type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: String(quickReplyPayload).slice(0, 250) }] }] : []),
    ],
  },
});

// One send for a hook (message_templates/hooks.js): the template name, language and variable order come from the live approved template of the hook
// (Platform > Message templates) or, until there is one, from the old setting and the order the code always used. `named` holds the values by variable name.
function sendHook(code, hookKey, phoneE164, named, ctx, { urlSuffix = null, payload = null } = {}) {
  const p = templates.pick(hookKey);
  if (!p.name) return Promise.resolve({ sent: false, skipped: 'no_template' });
  const owner = OWN_NUMBER_HOOKS.has(hookKey) && !payload ? ownerOf(ctx) : null;
  return sendUtility(code, p.name, phoneE164, p.order.map((k) => (named[k] !== undefined ? named[k] : '')), ctx, urlSuffix, payload, p.lang, owner);
}

// Utility templates never throw: a Meta failure is logged to system_event_log (source 'whatsapp') and { sent: false } comes back,
// so the host's request carries on. ctx is the Express req or { ownerAccountId }.
async function sendUtility(code, templateName, phoneE164, values, ctx, urlSuffix = null, quickReplyPayload = null, lang = undefined, owner = null) {
  const own = await viaOwnNumber(owner, bodyTemplate(phoneE164, templateName, values, lang || undefined, urlSuffix, quickReplyPayload));
  if (own) return own === true ? { sent: true } : { sent: false, error: true };
  if (!WHATSAPP.accessToken || !WHATSAPP.phoneNumberId) return { sent: false, skipped: 'not_configured' };
  try {
    await postPayload(bodyTemplate(phoneE164, templateName, values, lang || undefined, urlSuffix, quickReplyPayload));
    return { sent: true };
  } catch (err) {
    logSystemEvent(ctx, { source: 'whatsapp', level: 'error', code, status: 502, message: String(err && err.message).slice(0, 300), metadata: { template: templateName } });
    return { sent: false, error: true };
  }
}

// {{1}} tenant, {{2}} amount, {{3}} unit, {{4}} property, {{5}} due date, {{6}} owner UPI id.
function sendRentDueReminder(phoneE164, d, ctx) {
  return sendHook('whatsapp.reminder_send_failed', 'rent_reminder', phoneE164,
    { tenant_name: d.tenantName, amount: d.amountFormatted, unit: d.unitLabel, property: d.propertyName, due_date: d.dueDate, upi_id: d.ownerUpiId }, ctx);
}

// {{1}} tenant, {{2}} amount, {{3}} UTR, {{4}} property, {{5}} receipt number.
function sendPaymentReceiptConfirmation(phoneE164, d, ctx) {
  return sendHook('whatsapp.receipt_send_failed', 'receipt_confirmation', phoneE164,
    { tenant_name: d.tenantName, amount: d.amountFormatted, utr: d.utrNumber, property: d.propertyName, receipt_number: d.receiptNumber }, ctx);
}

// {{1}} tenant first name, {{2}} the tenant app link. Never carries a password: the owner shares that separately.
function sendTenantLoginLink(phoneE164, d, ctx) {
  return sendHook('whatsapp.login_link_send_failed', 'login_link', phoneE164, { first_name: d.firstName, app_link: d.appUrl }, ctx);
}

// First time activation: {{1}} first name, {{2}} app link, {{3}} the starting password. Needs WHATSAPP_LOGIN_PASSWORD_TEMPLATE_NAME (approved). Without it
// { sent: false, skipped: 'no_template' } says so and the caller falls back to the plain link. The password is never logged.
function sendTenantLoginWithPassword(phoneE164, d, ctx) {
  return sendHook('whatsapp.login_link_send_failed', 'login_password', phoneE164, { first_name: d.firstName, app_link: d.appUrl, password: d.password }, ctx);
}

// crawlup_residency_portal_v2 (UTILITY, quick reply "Get Login Details", no credentials): {{1}} first name, {{2}} property and unit.
// The tenant's tap opens the 24 hour window and the webhook answers with the link and password. Returns { sent: false, skipped: 'no_template' } until the
// Sync button in the WhatsApp hub has registered it.
function sendTenantInviteTemplate(phoneE164, d, ctx) {
  return sendHook('whatsapp.invite_send_failed', 'tenant_invite', phoneE164, { tenant_name: d.firstName, property_unit: d.propertyName }, ctx);
}

// crawlup_rent_due_v1 (dynamic "Pay Dues" button, https://tenant.crawlup.in/pay/{{1}}?intent=1): {{1}} name, {{2}} amount, {{3}} unit, {{4}} property.
// payToken is the pay link token that replaces the button's {{1}}.
function sendRentDueTemplate(phoneE164, d, ctx) {
  return sendHook('whatsapp.rent_due_send_failed', 'rent_due', phoneE164, { tenant_name: d.tenantName, amount: d.amountFormatted, unit: d.unitLabel, property: d.propertyName }, ctx, { urlSuffix: d.payToken });
}

// crawlup_pay_request_v2 (UTILITY, quick reply "Please Pay", no UPI id in it): {{1}} name, {{2}} one friendly lead sentence, {{3}} amount, {{4}} unit, {{5}} property. The tap comes back with
// `payload`, and the webhook then answers with the UPI id and the pay page. { skipped: 'no_template' } until the Sync button has registered it.
function sendPayRequestTemplate(phoneE164, d, ctx) {
  return sendHook('whatsapp.pay_request_send_failed', 'pay_request', phoneE164, { tenant_name: d.tenantName, lead: String(d.lead || 'Your rent is pending.').replace(/\s+/g, ' ').slice(0, 150), amount: d.amountFormatted, unit: d.unitLabel, property: d.propertyName }, ctx, { payload: d.payload });
}

// A host's own template (WhatsApp hub). values go in the order the template's {{1}}, {{2}} ... expect; lang is the language it was approved in.
async function sendCustomTemplate(phoneE164, d, ctx) {
  const own = await viaOwnNumber(ownerOf(ctx), bodyTemplate(phoneE164, d.name, d.values, d.lang || WHATSAPP.templateLang));
  if (own) return own === true ? { sent: true } : { sent: false, error: true };
  if (!WHATSAPP.accessToken || !WHATSAPP.phoneNumberId) return { sent: false, skipped: 'not_configured' };
  try {
    await postPayload(bodyTemplate(phoneE164, d.name, d.values, d.lang || WHATSAPP.templateLang));
    return { sent: true };
  } catch (err) {
    logSystemEvent(ctx, { source: 'whatsapp', level: 'error', code: 'whatsapp.custom_template_send_failed', status: 502, message: String(err && err.message).slice(0, 300), metadata: { template: d.name } });
    return { sent: false, error: true };
  }
}

// Sub meter bill notice to a tenant: {{1}} tenant, {{2}} amount, {{3}} unit, {{4}} property, {{5}} month, {{6}} units used. The template name comes from
// WHATSAPP_UTILITY_BILL_TEMPLATE_NAME (an environment setting); until the template is approved and named, nothing is sent and { skipped: 'no_template' } says so.
function sendUtilityBillNotice(phoneE164, d, ctx) {
  return sendHook('whatsapp.utility_bill_send_failed', 'utility_bill', phoneE164, { tenant_name: d.tenantName, amount: d.amountFormatted, unit: d.unitLabel, property: d.propertyName, period: d.period, units: d.units }, ctx);
}

// One ticket alert as a utility template with a single body value (the whole line). WHATSAPP_TICKET_TEMPLATE_NAME names it; until it is approved and named
// nothing is sent and { skipped: 'no_template' } says so. Only used outside the 24 hour window: inside it the line goes free form (sendBotText).
function sendTicketAlert(phoneE164, text, ctx) {
  return sendHook('whatsapp.ticket_send_failed', 'ticket_alert', phoneE164, { message: text }, ctx);
}

// A critical room alert (locked out, missing key, emergency) as a utility template with one body value, for recipients whose 24 hour window has lapsed.
// WHATSAPP_ROOM_ALERT_TEMPLATE_NAME names it; until it is approved and named nothing is sent and { skipped: 'no_template' } says so.
function sendRoomAlert(phoneE164, text, ctx) {
  return sendHook('whatsapp.room_alert_send_failed', 'room_alert', phoneE164, { message: text }, ctx);
}

// Monthly statement to the owner: {{1}} month, {{2}} rent collected, {{3}} pending dues, {{4}} expenses, {{5}} net operating income, {{6}} deposits held.
// With WHATSAPP_MONTHLY_STATEMENT_TEMPLATE_NAME set it goes as that template (works any time). Without it the summary goes as a plain message, which
// WhatsApp only delivers inside the 24 hour window the owner's own last message opened; outside it Meta refuses and { sent: false } comes back.
async function sendMonthlyStatement(phoneE164, d, ctx) {
  if (templates.nameFor('monthly_statement')) return sendHook('whatsapp.statement_send_failed', 'monthly_statement', phoneE164, { month: d.month, rent_collected: d.rentCollected, pending_dues: d.pendingDues, expenses: d.expenses, net_income: d.noi, deposits_held: d.depositsHeld }, ctx);
  return sendSession('whatsapp.statement_send_failed', { messaging_product: 'whatsapp', to: toDigits(phoneE164), type: 'text', text: { body: String(d.text).slice(0, 4000), preview_url: false } }, ctx);
}

// Free form replies for the tenant bot. They only work inside the 24 hour window that the tenant's own message opens, which is the only
// time the bot ever sends. Never throws: a Meta failure is logged and { sent: false } comes back.
async function sendSession(code, payload, ctx) {
  if (!WHATSAPP.accessToken || !WHATSAPP.phoneNumberId) return { sent: false, skipped: 'not_configured' };
  try {
    await postPayload(payload);
    return { sent: true };
  } catch (err) {
    logSystemEvent(ctx, { source: 'whatsapp', level: 'error', code, status: 502, message: String(err && err.message).slice(0, 300) });
    return { sent: false, error: true };
  }
}

const toDigits = (phoneE164) => String(phoneE164).replace(/\D/g, '');

function sendBotText(phoneE164, text, ctx) {
  return sendSession('whatsapp.bot.send_failed', { messaging_product: 'whatsapp', to: toDigits(phoneE164), type: 'text', text: { body: String(text).slice(0, 4000), preview_url: false } }, ctx);
}

// An interactive list: one tap picks a row, and the reply comes back as interactive.list_reply.id.
function sendBotMenu(phoneE164, d, ctx) {
  return sendSession('whatsapp.bot.send_failed', {
    messaging_product: 'whatsapp',
    to: toDigits(phoneE164),
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: String(d.body).slice(0, 1024) },
      action: { button: String(d.button).slice(0, 20), sections: [{ title: String(d.title).slice(0, 24), rows: d.rows.map((r) => ({ id: r.id, title: String(r.title).slice(0, 24), description: String(r.description || '').slice(0, 72) })) }] },
    },
  }, ctx);
}

// A message with one call-to-action URL button (type cta_url): one tap opens the link. display_text is at most 20 characters. Free form, so it only works
// inside the 24 hour window the tenant's own message opened, like every bot reply. Returns { sent } like the other session senders.
function sendBotCtaUrl(phoneE164, d, ctx) {
  return sendSession('whatsapp.bot.send_failed', {
    messaging_product: 'whatsapp',
    to: toDigits(phoneE164),
    type: 'interactive',
    interactive: {
      type: 'cta_url',
      body: { text: String(d.body).slice(0, 1024) },
      action: { name: 'cta_url', parameters: { display_text: String(d.buttonText).slice(0, 20), url: d.url } },
    },
  }, ctx);
}

// A message with one reply button (interactive button). The tap comes back as interactive.button_reply { id, title }. Free form: inside the 24 hour window only.
function sendBotReplyButton(phoneE164, d, ctx) {
  return sendSession('whatsapp.bot.send_failed', {
    messaging_product: 'whatsapp',
    to: toDigits(phoneE164),
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: String(d.body).slice(0, 1024) },
      action: { buttons: [{ type: 'reply', reply: { id: String(d.buttonId).slice(0, 256), title: String(d.buttonTitle).slice(0, 20) } }] },
    },
  }, ctx);
}

function whatsappConfigured() {
  return Boolean(WHATSAPP.accessToken && WHATSAPP.phoneNumberId);
}

module.exports = { sendPayRequestTemplate, sendBotReplyButton, sendTenantInviteTemplate, sendRentDueTemplate, sendTenantLoginWithPassword, sendCustomTemplate, sendBotText, sendBotMenu, sendBotCtaUrl, sendTenantLoginLink, whatsappConfigured, sendWhatsAppOtp, sendRentDueReminder, sendPaymentReceiptConfirmation, sendUtilityBillNotice, sendTicketAlert, sendRoomAlert, sendMonthlyStatement, buildPayload, bodyTemplate };
