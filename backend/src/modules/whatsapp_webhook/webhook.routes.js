'use strict';

// Public (Meta calls it with no bearer token). Mounted in app.js BEFORE express.json so the body arrives as raw bytes for the
// signature check, and before the app rate limiter and the maintenance gate.
const { createRouter } = require('../../http/router');
const { logSystemEvent } = require('../syslog/systemLog.service');
const { handshake, checkSignature, processPayload } = require('./webhook.service');

const router = createRouter();

router.get('/', (req, res) => {
  const challenge = handshake(req.query || {});
  if (challenge === null) return res.sendStatus(403);
  return res.status(200).type('text/plain').send(challenge);
});

router.post('/', (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const sig = checkSignature(raw, req.get('x-hub-signature-256'));
  if (sig === 'bad') {
    logSystemEvent(null, { source: 'whatsapp', level: 'warn', code: 'whatsapp.webhook_bad_signature', status: 401, message: 'WhatsApp webhook POST rejected: signature did not match' });
    return res.sendStatus(401);
  }
  if (sig === 'off') console.warn('whatsapp webhook: WHATSAPP_APP_SECRET is not set, signature verification is OFF');
  res.status(200).send('ok');
  let body = null;
  try { body = JSON.parse(raw.toString('utf8')); } catch (_e) { body = null; }
  setImmediate(() => processPayload(body));
  return undefined;
});

module.exports = router;
