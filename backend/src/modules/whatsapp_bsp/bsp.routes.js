'use strict';

// Two routers. `host` is the owner's console (/api/v1/whatsapp/...). `gateway` is the public developer API (/api/v1/bsp/...), signed with an API key;
// it is mounted in app.js with its own limiters, because its callers are servers, not signed in people.
const crypto = require('crypto');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const accounts = require('./accounts.service');
const keys = require('./keys.service');
const log = require('./log.service');
const sending = require('./send.service');

const host = createRouter();
const ownerOnly = [requireAuth, requireRole('owner')];

function fail(res, next, err) {
  if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
  return next(err);
}
const wrap = (fn, status = 200) => async (req, res, next) => {
  try { return res.status(status).json(await fn(req, req.context.ownerAccountId, contextFromRequest(req))); } catch (err) { return fail(res, next, err); }
};

host.get('/whatsapp/connections/config',                  ownerOnly, wrap(() => accounts.signupConfig()));
host.get('/whatsapp/connections',                         ownerOnly, wrap((req, o) => accounts.list(o)));
host.post('/whatsapp/connections',                        ownerOnly, wrap((req, o, ctx) => accounts.connectManual(o, req.body, ctx), 201));
host.post('/whatsapp/connections/embedded-signup',        ownerOnly, wrap((req, o, ctx) => accounts.connectEmbedded(o, req.body, ctx), 201));
host.post('/whatsapp/connections/:connectionId/refresh',  ownerOnly, wrap((req, o) => accounts.refresh(o, req.params.connectionId)));
host.post('/whatsapp/connections/:connectionId/register', ownerOnly, wrap((req, o) => accounts.register(o, req.params.connectionId, req.body)));
host.post('/whatsapp/connections/:connectionId/default',  ownerOnly, wrap((req, o) => accounts.makeDefault(o, req.params.connectionId)));
host.delete('/whatsapp/connections/:connectionId',        ownerOnly, wrap((req, o, ctx) => accounts.disconnect(o, req.params.connectionId, ctx)));

host.get('/whatsapp/api-keys',                            ownerOnly, wrap((req, o) => keys.list(o)));
host.post('/whatsapp/api-keys',                           ownerOnly, wrap((req, o, ctx) => keys.create(o, req.body, ctx), 201));
host.delete('/whatsapp/api-keys/:keyId',                  ownerOnly, wrap((req, o, ctx) => keys.revoke(o, req.params.keyId, ctx)));

host.get('/whatsapp/messages',                            ownerOnly, wrap((req, o) => log.list(o, req.query)));
host.get('/whatsapp/messages/stats',                      ownerOnly, wrap((req, o) => log.stats(o, req.query)));
host.get('/whatsapp/messages/export',                     ownerOnly, async (req, res, next) => {
  try {
    const file = await log.exportCsv(req.context.ownerAccountId, req.query);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.send(file.body);
  } catch (err) { return fail(res, next, err); }
});

// ---- the public gateway ----

const gateway = createRouter();
const tooMany = (_req, res) => res.status(429).json({ error: 'too many requests, please try again later' });
const limiter = (limit, keyGenerator) => rateLimit({ windowMs: 60 * 1000, limit, keyGenerator, standardHeaders: 'draft-7', legacyHeaders: false, handler: tooMany });

const keyOf = (req) => {
  const auth = String(req.headers.authorization || '');
  return (auth.startsWith('Bearer ') ? auth.slice(7) : String(req.headers['x-api-key'] || '')).trim();
};
// Per address before the key is looked up (guessing), then per key.
const byIp = limiter(600, (req) => `ip:${ipKeyGenerator(req.ip || '0.0.0.0')}`);
const byKey = limiter(120, (req) => `key:${crypto.createHash('sha256').update(keyOf(req)).digest('hex')}`);

async function apiKey(req, res, next) {
  try {
    const who = await keys.authenticate(keyOf(req));
    if (!who) return res.status(401).json({ error: 'invalid API key' });
    req.apiKey = who;
    // So the system log and the error log are scoped to the account.
    req.context = { ownerAccountId: who.accountId };
    return next();
  } catch (err) { return next(err); }
}

gateway.post('/messages/send', byIp, apiKey, byKey, async (req, res, next) => {
  try { return res.status(202).json(await sending.send(req.apiKey.accountId, req.body)); } catch (err) { return fail(res, next, err); }
});

module.exports = { host, gateway };
