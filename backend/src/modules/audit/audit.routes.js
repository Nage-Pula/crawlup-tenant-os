'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { listActivity } = require('./audit.service');

const router = createRouter();

// Owner only. Staff and tenants get 403.
router.get('/', requireAuth, requireRole('owner'), async (req, res, next) => {
  try {
    return res.json(await listActivity(req.context.ownerAccountId, req.query));
  } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  }
});

module.exports = router;
