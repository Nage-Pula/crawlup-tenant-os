'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { listSystemLogs } = require('./systemLog.service');

const router = createRouter();

// Owner only, and only this account's rows.
router.get('/', requireAuth, requireRole('owner'), async (req, res, next) => {
  try { return res.json(await listSystemLogs(req.context.ownerAccountId, req.query)); } catch (err) { return next(err); }
});

module.exports = router;
