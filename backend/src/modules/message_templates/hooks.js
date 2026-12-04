'use strict';

// The hooks: every place in the app that sends WhatsApp content from a Meta template. The platform admin edits the WORDING of a template of a hook
// (Platform > Message templates); the hook decides what the code can fill in (variables), which button exists and how the tap is answered.
// A new hook is the only thing that needs code. variables[].sample is the example text Meta sees when a template is submitted.
//   kind    'meta'  needs Meta approval (used outside the 24 hour window)
//   locked  true    an authentication template: its body is fixed by Meta, the admin can only read its status
//   legacy  the runtime setting that held this template's name before the manager existed (still used when no template of the hook is approved and live)
//   buttons null, { type: 'QUICK_REPLY' } or { type: 'URL', url: () => 'https://.../{{1}}', example: () => [...] }; the admin edits only the label
// Variable order in a template is the order the chips are first used in the body; the code passes values by name.

const GROUPS = Object.freeze([
  { key: 'signin', label: 'Sign in & access' },
  { key: 'rent', label: 'Rent & payments' },
  { key: 'utilities', label: 'Utilities' },
  { key: 'alerts', label: 'Alerts' },
  { key: 'statements', label: 'Statements' },
]);

const origin = () => require('../../utils/appUrls').tenantOrigin();
const v = (key, label, sample) => ({ key, label, sample });

const HOOKS = Object.freeze([
  {
    key: 'otp', group: 'signin', kind: 'meta', locked: true, label: 'Sign in code (OTP)', category: 'AUTHENTICATION', legacy: 'WHATSAPP_OTP_TEMPLATE_NAME', defaultName: 'crawlup_login_otp',
    help: 'Authentication template. Its text is fixed by Meta (code, security note, expiry, Copy code button), so only its status can be read here. Used for registration, forgot password and the second step.',
    variables: [v('code', 'The 6 digit code', '123456')],
    defaultBody: '{{code}} is your verification code. For your security, do not share this code.', buttons: null,
  },
  {
    key: 'tenant_invite', group: 'signin', kind: 'meta', label: 'Tenant invite (Get Login Details button)', legacy: 'WHATSAPP_INVITE_TEMPLATE_NAME', defaultName: 'crawlup_residency_portal_v2',
    help: 'Sent when a host gives a tenant the app and the tenant is outside the 24 hour window. No password in it (Meta utility rules): the tenant taps the button and the app answers with the link and password.',
    variables: [v('tenant_name', 'Tenant first name', 'Asha'), v('property_unit', 'Property and unit', 'Pooja Sree Mansion - Flat 201')],
    defaultBody: 'Hello {{tenant_name}}, your residency record for {{property_unit}} has been registered by your property host. Tap below to receive your resident portal link and sign-in details.',
    buttons: { type: 'QUICK_REPLY', defaultText: 'Get Login Details' },
  },
  {
    key: 'login_link', group: 'signin', kind: 'meta', label: 'Tenant app login link', legacy: 'WHATSAPP_LOGIN_LINK_TEMPLATE_NAME', defaultName: 'tenant_app_login_link',
    help: 'Plain login link to the tenant app (older template, used when the invite is not available).',
    variables: [v('first_name', 'Tenant first name', 'Asha'), v('app_link', 'The tenant app link', 'https://tenant.crawlup.in/login-tenant')],
    defaultBody: 'Hello {{first_name}}, your CrawlUP Tenant App is ready. Open it here to see your bills and pay rent: {{app_link}}', buttons: null,
  },
  {
    key: 'login_password', group: 'signin', kind: 'meta', label: 'Login link with starting password', legacy: 'WHATSAPP_LOGIN_PASSWORD_TEMPLATE_NAME', defaultName: null,
    help: 'Optional older template that carries the starting password. Utility templates with passwords are usually rejected by Meta.',
    variables: [v('first_name', 'Tenant first name', 'Asha'), v('app_link', 'The tenant app link', 'https://tenant.crawlup.in/login-tenant'), v('password', 'The starting password', 'asha3210')],
    defaultBody: 'Hello {{first_name}}, open {{app_link}} and sign in with your mobile number and the password {{password}}.', buttons: null,
  },
  {
    key: 'pay_request', group: 'rent', kind: 'meta', label: 'Bill with Please Pay button (reminders & Send on WhatsApp)', legacy: 'WHATSAPP_PAY_REQUEST_TEMPLATE_NAME', defaultName: 'crawlup_pay_request_v2',
    help: 'Sent by the automatic rent reminders and by the host Payment link button when the tenant is outside the 24 hour window. No UPI id in it: the Please Pay tap is answered with the UPI id and pay page.',
    variables: [v('tenant_name', 'Tenant first name', 'Asha'), v('lead', 'One friendly sentence that changes per reminder', 'Just a friendly reminder that your rent is due tomorrow.'), v('amount', 'Amount due', '5,000'), v('unit', 'Room or bed', 'Room 302'), v('property', 'Property name', 'Sree Mansion')],
    defaultBody: 'Hi {{tenant_name}}, hope you are doing well. {{lead}} Your rent of Rs. {{amount}} for {{unit}} ({{property}}) is pending. Tap below and we will share the payment details right here.',
    buttons: { type: 'QUICK_REPLY', defaultText: 'Please Pay' },
  },
  {
    key: 'rent_due', group: 'rent', kind: 'meta', label: 'Rent due with Pay Dues button', legacy: 'WHATSAPP_RENT_DUE_TEMPLATE_NAME', defaultName: 'crawlup_rent_due_v1',
    help: 'Manual Remind button and the fallback of the reminders. The button opens the pay page of the tenant (a link made per message).',
    variables: [v('tenant_name', 'Tenant first name', 'Asha'), v('amount', 'Amount due', '5,000'), v('unit', 'Room or bed', 'Room 302'), v('property', 'Property name', 'Sree Mansion')],
    defaultBody: 'Hello {{tenant_name}}, a gentle reminder that rent/dues of Rs. {{amount}} for {{unit}} ({{property}}) is pending. Tap below to pay securely via UPI.',
    buttons: { type: 'URL', defaultText: 'Pay Dues', url: () => `${origin()}/pay/{{1}}`, example: () => [`${origin()}/pay/abc123token?intent=1`] },
  },
  {
    key: 'rent_reminder', group: 'rent', kind: 'meta', label: 'Rent reminder with UPI id (older)', legacy: 'WHATSAPP_REMINDER_TEMPLATE_NAME', defaultName: 'rent_reminder_upi',
    help: 'Older reminder template that carries the UPI id. Last fallback when the newer ones are not approved.',
    variables: [v('tenant_name', 'Tenant name', 'Asha'), v('amount', 'Amount due', 'Rs 5000.00'), v('unit', 'Room or bed', 'Room 302'), v('property', 'Property name', 'Sree Mansion'), v('due_date', 'Due date', '5 Jan 2027'), v('upi_id', 'Host UPI id', 'host@upi')],
    defaultBody: 'Hello {{tenant_name}}, rent of {{amount}} for {{unit}} at {{property}} was due on {{due_date}}. You can pay to {{upi_id}} and send the payment number here.', buttons: null,
  },
  {
    key: 'receipt_confirmation', group: 'rent', kind: 'meta', label: 'Payment receipt confirmation', legacy: 'WHATSAPP_RECEIPT_TEMPLATE_NAME', defaultName: 'rent_receipt_confirmed',
    help: 'Sent to the tenant when the host confirms a payment they submitted.',
    variables: [v('tenant_name', 'Tenant name', 'Asha'), v('amount', 'Amount paid', 'Rs 5000.00'), v('utr', 'UTR number', '412345678901'), v('property', 'Property name', 'Sree Mansion'), v('receipt_number', 'Receipt number', 'R-2027-0012')],
    defaultBody: 'Hello {{tenant_name}}, we received your payment of {{amount}} (UTR {{utr}}) for {{property}}. Your receipt number is {{receipt_number}}. Thank you!', buttons: null,
  },
  {
    key: 'utility_bill', group: 'utilities', kind: 'meta', label: 'Sub meter bill notice', legacy: 'WHATSAPP_UTILITY_BILL_TEMPLATE_NAME', defaultName: null,
    help: 'Sent to a tenant when a utility (sub meter) bill is shared with them.',
    variables: [v('tenant_name', 'Tenant name', 'Asha'), v('amount', 'Bill amount', 'Rs 640.00'), v('unit', 'Room or bed', 'Room 302'), v('property', 'Property name', 'Sree Mansion'), v('period', 'Billing month', 'Jan 2027'), v('units', 'Units used', '64')],
    defaultBody: 'Hello {{tenant_name}}, your electricity share for {{unit}} at {{property}} for {{period}} is {{amount}} ({{units}} units).', buttons: null,
  },
  {
    key: 'ticket_alert', group: 'alerts', kind: 'meta', label: 'Ticket alert (host and tenant)', legacy: 'WHATSAPP_TICKET_TEMPLATE_NAME', defaultName: null,
    help: 'Used outside the 24 hour window for new tickets, replies and SLA nudges. The whole line is one variable.',
    variables: [v('message', 'The alert line', 'New ticket T-102: Tap leaking in room 302')],
    defaultBody: 'CrawlUP update: {{message}}', buttons: null,
  },
  {
    key: 'room_alert', group: 'alerts', kind: 'meta', label: 'Urgent @room alert', legacy: 'WHATSAPP_ROOM_ALERT_TEMPLATE_NAME', defaultName: null,
    help: 'Critical room alerts (locked out, missing key, emergency) for people outside the 24 hour window. The whole line is one variable.',
    variables: [v('message', 'The alert line', 'Room 302 alert from Asha: locked out')],
    defaultBody: 'Urgent room alert: {{message}}', buttons: null,
  },
  {
    key: 'monthly_statement', group: 'statements', kind: 'meta', label: 'Monthly statement to the owner', legacy: 'WHATSAPP_MONTHLY_STATEMENT_TEMPLATE_NAME', defaultName: null,
    help: 'Sent to the owner each month. Without an approved template the summary goes as a plain message inside the 24 hour window only.',
    variables: [v('month', 'Month', 'Jan 2027'), v('rent_collected', 'Rent collected', 'Rs 1,20,000'), v('pending_dues', 'Pending dues', 'Rs 15,000'), v('expenses', 'Expenses', 'Rs 22,000'), v('net_income', 'Net income', 'Rs 98,000'), v('deposits_held', 'Deposits held', 'Rs 2,40,000')],
    defaultBody: 'Your {{month}} statement: collected {{rent_collected}}, pending {{pending_dues}}, expenses {{expenses}}, net {{net_income}}, deposits held {{deposits_held}}.', buttons: null,
  },
]);

const BY_KEY = new Map(HOOKS.map((h) => [h.key, h]));
const CHIP = /\{\{\s*([a-z0-9_]+)\s*\}\}/g;

const hook = (key) => BY_KEY.get(key) || null;
const group = (key) => GROUPS.find((g) => g.key === key) || null;

// What the admin screen needs about a hook (no functions).
function describe(h) {
  return {
    key: h.key, group: h.group, kind: h.kind, locked: Boolean(h.locked), label: h.label, help: h.help, category: h.category || 'UTILITY',
    variables: h.variables, default_body: h.defaultBody,
    button: h.buttons ? { type: h.buttons.type, default_text: h.buttons.defaultText || null, url: h.buttons.url ? h.buttons.url() : null } : null,
    legacy_setting: h.legacy,
  };
}

module.exports = { GROUPS, HOOKS, hook, group, describe, CHIP };
