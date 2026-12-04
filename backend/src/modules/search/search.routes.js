'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { search } = require('./search.service');

const router = createRouter();

router.get('/search', requireAuth, requireRole('owner', 'staff'), async (req, res, next) => {
  try { return res.json(await search(req.context.ownerAccountId, req.query)); } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  }
});

module.exports = router;
