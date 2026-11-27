'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const svc = require('./team.service');

const router = createRouter();

// The owner's team. Owner only: staff (and tenants) get 403 on every route here.
const ownerOnly = [requireAuth, requireRole('owner')];

function handle(fn, status = 200) {
  return async (req, res, next) => {
    try {
      return res.status(status).json(await fn(req));
    } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
      return next(err);
    }
  };
}

router.get('/',          ownerOnly, handle((req) => svc.listStaff(req.context.ownerAccountId)));
router.post('/',         ownerOnly, handle((req) => svc.createStaff(req.context.ownerAccountId, req.body, contextFromRequest(req)), 201));
router.patch('/:staffId', ownerOnly, handle((req) => svc.updateStaff(req.context.ownerAccountId, req.params.staffId, req.body, contextFromRequest(req))));
router.post('/:staffId/authenticator', ownerOnly, handle((req) => svc.staffAuthenticator(req.context.ownerAccountId, req.params.staffId, contextFromRequest(req)), 201));

module.exports = router;
