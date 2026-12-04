'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const hub = require('./hub.service');

// The WhatsApp hub. Owner only: templates, targeted sends, bot menu items. Mounted at /api/v1.
const host = createRouter();
const ownerOnly = [requireAuth, requireRole('owner')];

function fail(res, next, err) {
  if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
  return next(err);
}
const wrap = (fn, status = 200) => async (req, res, next) => {
  try { return res.status(status).json(await fn(req, contextFromRequest(req), req.context.ownerAccountId)); } catch (err) { return fail(res, next, err); }
};

host.get('/whatsapp/status',                             ownerOnly, wrap((req, ctx, o) => hub.status(o)));
host.get('/whatsapp/templates',                          ownerOnly, wrap((req, ctx, o) => hub.listTemplates(o)));
host.post('/whatsapp/templates',                         ownerOnly, wrap((req, ctx, o) => hub.createTemplate(o, req.body, ctx), 201));
host.post('/whatsapp/sync-system-templates',              ownerOnly, wrap((req, ctx) => hub.syncSystemTemplates(ctx)));
host.post('/whatsapp/templates/sync',                    ownerOnly, wrap((req, ctx, o) => hub.syncAll(o)));
host.patch('/whatsapp/templates/:templateId',            ownerOnly, wrap((req, ctx, o) => hub.updateTemplate(o, req.params.templateId, req.body, ctx)));
host.delete('/whatsapp/templates/:templateId',           ownerOnly, wrap((req, ctx, o) => hub.deleteTemplate(o, req.params.templateId, ctx)));
host.post('/whatsapp/templates/:templateId/submit-meta', ownerOnly, wrap((req, ctx, o) => hub.submitToMeta(o, req.params.templateId, ctx)));
host.post('/whatsapp/templates/:templateId/sync',        ownerOnly, wrap((req, ctx, o) => hub.syncTemplate(o, req.params.templateId)));
host.post('/whatsapp/broadcast/preview',                 ownerOnly, wrap((req, ctx, o) => hub.preview(o, req.body)));
host.post('/whatsapp/broadcast',                         ownerOnly, wrap((req, ctx, o) => hub.send(o, req.body, ctx, req)));
host.get('/whatsapp/broadcasts',                         ownerOnly, wrap((req, ctx, o) => hub.history(o, req.query)));
host.get('/whatsapp/bot-items',                          ownerOnly, wrap((req, ctx, o) => hub.listItems(o)));
host.post('/whatsapp/bot-items',                         ownerOnly, wrap((req, ctx, o) => hub.createItem(o, req.body, ctx), 201));
host.patch('/whatsapp/bot-items/:itemId',                ownerOnly, wrap((req, ctx, o) => hub.updateItem(o, req.params.itemId, req.body, ctx)));
host.delete('/whatsapp/bot-items/:itemId',               ownerOnly, wrap((req, ctx, o) => hub.deleteItem(o, req.params.itemId, ctx)));

module.exports = { host };
