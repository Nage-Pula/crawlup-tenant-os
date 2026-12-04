'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const { requireTenantLink } = require('../tenantapp/guard');
const bus = require('./roomBus.service');

function fail(res, next, err) {
  if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
  return next(err);
}
const wrap = (fn, status = 200) => async (req, res, next) => {
  try { return res.status(status).json(await fn(req, contextFromRequest(req))); } catch (err) { return fail(res, next, err); }
};

// Host side (owner and staff read, owner changes). Mounted at /api/v1.
const host = createRouter();
const ownerOnly = [requireAuth, requireRole('owner')];
const staffOk = [requireAuth, requireRole('owner', 'staff')];

host.get('/room-bus/settings',               staffOk,   wrap((req) => bus.getSettings(req.context.ownerAccountId)));
host.put('/room-bus/settings',               ownerOnly, wrap((req, ctx) => bus.putSettings(req.context.ownerAccountId, req.body, ctx)));
host.get('/room-bus/rooms/:roomId',          staffOk,   wrap((req) => bus.hostRoomView(req.context.ownerAccountId, req.params.roomId)));
host.post('/room-bus/rooms/:roomId/assets',  ownerOnly, wrap((req, ctx) => bus.hostAddAsset(req.context.ownerAccountId, req.params.roomId, req.body, ctx), 201));
host.patch('/room-bus/assets/:assetId',      ownerOnly, wrap((req, ctx) => bus.hostEditAsset(req.context.ownerAccountId, req.params.assetId, req.body, ctx)));
host.post('/room-bus/broadcast',             ownerOnly, wrap((req, ctx) => bus.broadcast(req.context.ownerAccountId, req.body, ctx), 201));
host.patch('/room-bus/posts/:postId',        ownerOnly, wrap((req) => bus.hostPinPost(req.context.ownerAccountId, req.params.postId, req.body)));
host.delete('/room-bus/posts/:postId',       ownerOnly, wrap((req, ctx) => bus.hostDeletePost(req.context.ownerAccountId, req.params.postId, ctx)));

// Tenant side. Mounted at /api/v1/me. A signed in tenant with an OPEN tenancy: an ended one is 403 (no live room).
const mine = createRouter();
const tenantOnly = [requireAuth, requireRole('tenant'), requireTenantLink];

mine.get('/room',                              tenantOnly, wrap((req) => bus.tenantHome(req)));
mine.put('/room/status',                       tenantOnly, wrap((req) => bus.tenantSetStatus(req, req.body)));
mine.post('/room/assets/:assetId/handoff',     tenantOnly, wrap((req) => bus.tenantHandoff(req, req.params.assetId, req.body)));
mine.post('/room/messages',                    tenantOnly, wrap((req) => bus.tenantMessage(req, req.body), 201));
mine.post('/room/pings',                       tenantOnly, wrap((req) => bus.tenantPing(req, req.body), 201));
mine.post('/room/seen',                        tenantOnly, wrap((req) => bus.tenantSeen(req)));

module.exports = { host, mine };
