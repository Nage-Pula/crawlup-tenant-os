'use strict';

// Posts a short alert to SLACK_WEBHOOK_URL. Fire and forget, never throws, never carries a person's data (callers pass an event code only).
const runtime = require('../../config/runtimeSettings');

function notifySlack(text) {
  try {
    const url = runtime.get('SLACK_WEBHOOK_URL');
    if (!url || process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return;
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: String(text).slice(0, 300) }), signal: AbortSignal.timeout(5000), redirect: 'error' }).catch(() => {});
  } catch (_e) { /* alerts are best effort */ }
}

module.exports = { notifySlack };
