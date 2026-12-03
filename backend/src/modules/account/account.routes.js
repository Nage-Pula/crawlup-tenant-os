'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { tenantScope } = require('../../middleware/tenantScope');
const { contextFromRequest } = require('../audit/audit.service');
const svc = require('./account.service');
const bot = require('../whatsapp_bot/settings.service');

const router = createRouter();

function handle(fn) {
  return async (req, res, next) => {
    try {
      return res.json(await fn(req));
    } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
      return next(err);
    }
  };
}

// Everyone signed in gets the basics. Only the owner also gets the default UPI VPA and the payee name.
router.get('/me', requireAuth, tenantScope, handle((req) => svc.getAccount(req.context.ownerAccountId, req.context.role)));

// The unit usage against the plan limit, for the meter (Brick POL1). Everyone signed in may read it.
router.get('/usage', requireAuth, tenantScope, handle((req) => require('./planLimits').status(require('../../db/pool'), req.context.ownerAccountId)));

// Owner only: the UPI VPA decides where rent money goes.
router.patch('/me', requireAuth, requireRole('owner'), tenantScope,
  handle((req) => svc.updateAccount(req.context.ownerAccountId, req.body, contextFromRequest(req))));

// Owner only: the WhatsApp tenant bot switch (off by default) and its recent activity.
router.get('/whatsapp-bot', requireAuth, requireRole('owner'), tenantScope, handle((req) => bot.get(req.context.ownerAccountId)));
router.put('/whatsapp-bot', requireAuth, requireRole('owner'), tenantScope,
  handle((req) => bot.set(req.context.ownerAccountId, req.body, contextFromRequest(req))));

module.exports = router;
