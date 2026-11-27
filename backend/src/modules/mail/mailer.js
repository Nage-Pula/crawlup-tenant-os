'use strict';

// Outgoing email through nodemailer. SMTP settings come from the runtime vault (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM),
// so a change in Platform > Settings applies at once. Nothing here throws to the caller and no secret or personal data is logged.

const nodemailer = require('nodemailer');
const runtime = require('../../config/runtimeSettings');
const { logSystemEvent } = require('../syslog/systemLog.service');

const oneLine = (v, n) => String(v === null || v === undefined ? '' : v).replace(/[\r\n\0]+/g, ' ').trim().slice(0, n);

function isConfigured() {
  return runtime.get('SMTP_HOST') !== '' && runtime.get('SMTP_FROM') !== '';
}

// A fresh transport per mail: leads are rare, and it always sees the current settings. Port 465 is TLS from the first byte.
function makeTransport() {
  const port = runtime.getInt('SMTP_PORT');
  const user = runtime.get('SMTP_USER');
  return nodemailer.createTransport({
    host: runtime.get('SMTP_HOST'),
    port,
    secure: port === 465,
    ...(user ? { auth: { user, pass: runtime.get('SMTP_PASS') } } : {}),
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
  });
}

// Sends one plain text mail. Resolves { sent: true }, { sent: false, skipped: 'not_configured' } or { sent: false, error: true }.
async function sendMail({ to, subject, text, replyTo }) {
  if (!isConfigured()) return { sent: false, skipped: 'not_configured' };
  try {
    await makeTransport().sendMail({
      from: runtime.get('SMTP_FROM'), to, subject: oneLine(subject, 200), text,
      ...(replyTo ? { replyTo: oneLine(replyTo, 200) } : {}),
    });
    return { sent: true };
  } catch (err) {
    // Only the error code and name, never the message (it can carry the host, the user or the address).
    logSystemEvent(null, { source: 'system', level: 'error', code: 'email.send_failed', message: `email send failed code=${oneLine(err && (err.code || err.name), 40)}` });
    return { sent: false, error: true };
  }
}

// Fire and forget: called after the lead is stored, never awaited by the request, never throws.
function sendLeadAlert(lead) {
  try {
    if (!isConfigured()) {
      logSystemEvent(null, { source: 'system', level: 'info', code: 'email.lead_alert_skipped', message: 'lead alert email skipped: SMTP is not configured' });
      return;
    }
    const to = runtime.get('LEAD_ALERT_TO') || runtime.get('SMTP_FROM');
    const text = [
      `Name: ${oneLine(lead.name, 100)}`, `Email: ${oneLine(lead.email, 190)}`, `Phone: ${oneLine(lead.phone, 40) || '-'}`,
      `Service: ${oneLine(lead.service, 40)}`, '', 'Message:', String(lead.message || '').slice(0, 2000),
    ].join('\n');
    sendMail({ to, subject: `New CrawlUP lead (${oneLine(lead.service, 40)})`, text, replyTo: lead.email })
      .catch(() => {});
  } catch (_err) {
    // a mail problem never reaches the visitor
  }
}

module.exports = { sendMail, sendLeadAlert, isConfigured };
