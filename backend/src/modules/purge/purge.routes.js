'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const purge = require('./purge.service');

// Record deletion for the host app. OWNER ONLY (staff get 403), always bound to the owner's own account id. Mounted at /api/v1.
const router = createRouter();
const ownerOnly = [requireAuth, requireRole('owner')];

const wrap = (fn) => async (req, res, next) => {
  try { return res.json(await fn(req, contextFromRequest(req))); } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
    return next(err);
  }
};
const del = (path, op, param) => router.delete(path, ownerOnly, wrap((req, ctx) => purge.hostDelete(req.context.ownerAccountId, op, req.params[param], req.body, ctx)));

del('/payments/:paymentId', 'payment', 'paymentId');
del('/payment-submissions/:submissionId', 'submission', 'submissionId');
del('/ledger/charges/:chargeId', 'charge', 'chargeId');
del('/utility-bills/:utilityBillId', 'bill', 'utilityBillId');
del('/tenants/:tenantId', 'tenant', 'tenantId');
del('/tenancies/:tenancyId', 'tenancy', 'tenancyId');
del('/requests/:requestId', 'ticket', 'requestId');

// What a delete would remove, for the confirmation window. Read only.
router.get('/tenants/:tenantId/delete-preview', ownerOnly, wrap((req) => purge.previewTenant(req.context.ownerAccountId, req.params.tenantId)));
router.get('/tenancies/:tenancyId/delete-preview', ownerOnly, wrap((req) => purge.previewTenancy(req.context.ownerAccountId, req.params.tenancyId)));
router.get('/properties/:propertyId/delete-preview', ownerOnly, wrap((req) => purge.previewStructure(req.context.ownerAccountId, 'property', req.params.propertyId)));
router.get('/floors/:floorId/delete-preview', ownerOnly, wrap((req) => purge.previewStructure(req.context.ownerAccountId, 'floor', req.params.floorId)));
router.get('/rooms/:roomId/delete-preview', ownerOnly, wrap((req) => purge.previewStructure(req.context.ownerAccountId, 'room', req.params.roomId)));
router.get('/beds/:bedId/delete-preview', ownerOnly, wrap((req) => purge.previewStructure(req.context.ownerAccountId, 'bed', req.params.bedId)));

module.exports = router;
