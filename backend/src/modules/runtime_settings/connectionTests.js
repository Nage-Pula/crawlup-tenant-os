'use strict';

// "Test connection" for the saved settings. Each test returns { ok, message } and never includes a secret in the message.
const net = require('net');
const tls = require('tls');
const runtime = require('../../config/runtimeSettings');
const config = require('../../config/env');

const short = (s) => String(s).replace(/\s+/g, ' ').slice(0, 160);

// Reads the phone number from Meta with the token. Proves token and phone number id work, sends no message.
async function whatsapp() {
  const token = config.WHATSAPP.accessToken; const id = config.WHATSAPP.phoneNumberId;
  if (!token || !id) return { ok: false, message: 'Set the access token and the phone number id first.' };
  try {
    const res = await fetch(`https://graph.facebook.com/${config.WHATSAPP.apiVersion}/${encodeURIComponent(id)}?fields=display_phone_number,verified_name`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, message: short(`Meta said ${res.status}${j.error ? `: ${j.error.message}` : ''}`).replace(token, '[token]') };
    return { ok: true, message: `Connected to ${j.display_phone_number || 'the number'}${j.verified_name ? ` (${j.verified_name})` : ''}. No message was sent.` };
  } catch (err) { return { ok: false, message: `Could not reach Meta (${err && err.name}).` }; }
}

async function slack() {
  const url = runtime.get('SLACK_WEBHOOK_URL');
  if (!url) return { ok: false, message: 'Set the Slack webhook URL first.' };
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'CrawlUP: test message from Platform > Settings.' }), signal: AbortSignal.timeout(8000), redirect: 'error' });
    return res.ok ? { ok: true, message: 'Test message posted to Slack.' } : { ok: false, message: `Slack answered ${res.status}.` };
  } catch (err) { return { ok: false, message: `Could not reach Slack (${err && err.name}).` }; }
}

// Opens a connection to the SMTP host and reads the 220 greeting. Port 465 is TLS from the first byte. Logging in is not tested.
function smtp() {
  const host = runtime.get('SMTP_HOST'); const port = runtime.getInt('SMTP_PORT');
  if (!host) return Promise.resolve({ ok: false, message: 'Set the SMTP host first.' });
  return new Promise((resolve) => {
    let done = false; let sock;
    const finish = (r) => { if (done) return; done = true; try { sock.destroy(); } catch (_e) { /* closed */ } resolve(r); };
    sock = (port === 465 ? tls.connect({ host, port, servername: host }) : net.connect({ host, port }));
    sock.setTimeout(8000, () => finish({ ok: false, message: `${host}:${port} did not answer in 8 seconds.` }));
    sock.once('error', (err) => finish({ ok: false, message: `Could not connect to ${host}:${port} (${err && err.code || err.name}).` }));
    sock.once('data', (d) => {
      const line = String(d).split('\r\n')[0];
      finish(/^220/.test(line) ? { ok: true, message: `${host}:${port} answered. Login was not tested.` } : { ok: false, message: short(`${host}:${port} answered: ${line}`) });
    });
  });
}

// Sends one test event through the API's Sentry client and waits for it to flush.
async function sentry() {
  const { Sentry, isEnabled } = require('../../observability/sentry');
  if (!runtime.get('SENTRY_DSN')) return { ok: false, message: 'Set the Sentry DSN first.' };
  if (!isEnabled()) return { ok: false, message: 'Sentry is not active in this process (it is off under test).' };
  Sentry.captureMessage('CrawlUP: test event from Platform > Settings', 'info');
  const flushed = await Sentry.flush(5000);
  return flushed ? { ok: true, message: 'Test event sent to Sentry.' } : { ok: false, message: 'Sentry did not confirm the event in 5 seconds.' };
}

const TESTS = { whatsapp, slack, smtp, sentry };

module.exports = { TESTS };
