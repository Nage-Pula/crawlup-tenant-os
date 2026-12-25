'use strict';

// The app's own tenant messages (reminder, receipt, login link, rent due, bill notice, the host's templates) leave from the host's connected number
// when there is one. Returns true when Meta took it from that number; false means "send it from the platform number instead".
// The platform number is used when Meta REFUSED the message (4xx: for example the template is not approved in the host's own WhatsApp account), so
// nothing was sent. After a timeout or a 5xx the message may have gone, so it is not sent a second time (returns 'failed').
// Messages with a quick reply button are not routed here: the tap must come back to the platform number, where the webhook answers it.
const accounts = require('./accounts.service');
const log = require('./log.service');
const graph = require('./graph');

async function viaOwnNumber(owner, payload) {
  if (!owner) return false;
  let sender = null;
  try { sender = await accounts.senderFor(owner); } catch (err) { console.warn(`whatsapp own number lookup failed name=${err && err.name}`); }
  if (!sender) return false;
  const r = await graph.raw('POST', `/${sender.phoneNumberId}/messages`, { token: sender.token, body: payload, timeout: 8000 });
  if (!r.ok && r.status >= 400 && r.status < 500) return false;
  try {
    const logId = await log.open(owner, { source: 'app', to: payload.to, type: payload.type, templateName: payload.template && payload.template.name });
    const wamid = r.ok && r.json.messages && r.json.messages[0] && r.json.messages[0].id;
    if (r.ok) { if (wamid) await log.accepted(logId, wamid); } else await log.refused(logId, r.code, r.message);
  } catch (err) { console.warn(`whatsapp message log failed code=${err && err.code}`); }
  return r.ok ? true : 'failed';
}

module.exports = { viaOwnNumber };
