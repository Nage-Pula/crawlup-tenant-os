'use strict';

const svc = require('./ratecard.service');
const { contextFromRequest } = require('../audit/audit.service');

function wrap(fn, status = 200) {
  return async (req, res, next) => {
    try {
      return res.status(status).json(await fn(req.context.ownerAccountId, req, contextFromRequest(req)));
    } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
      return next(err);
    }
  };
}

module.exports = {
  getSharingRents: wrap((a, req) => svc.getSharingRents(a, req.params.propertyId)),
  putSharingRents: wrap((a, req, ctx) => svc.putSharingRents(a, req.params.propertyId, req.body, ctx)),
  listRecurring:   wrap((a, req) => svc.listRecurring(a, req.params.propertyId)),
  createRecurring: wrap((a, req, ctx) => svc.createRecurring(a, req.params.propertyId, req.body, ctx), 201),
  updateRecurring: wrap((a, req, ctx) => svc.updateRecurring(a, req.params.propertyId, req.params.recurringChargeId, req.body, ctx)),
  deleteRecurring: wrap((a, req, ctx) => svc.deleteRecurring(a, req.params.propertyId, req.params.recurringChargeId, ctx)),
};
