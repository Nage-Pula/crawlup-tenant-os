'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const vacancies = require('./vacancies.service');

const router = createRouter();
const staffOk = [requireAuth, requireRole('owner', 'staff')];

function handle(fn, status = 200) {
  return async (req, res, next) => {
    try {
      return res.status(status).json(await fn(req.context.ownerAccountId, req, contextFromRequest(req)));
    } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
      return next(err);
    }
  };
}

router.get('/vacancies/upcoming', staffOk, handle((a, req) => vacancies.listUpcoming(a, req.query)));
router.post('/vacancies', staffOk, handle((a, req, ctx) => vacancies.create(a, req.body, ctx), 201));
router.patch('/vacancies/:vacancyId', staffOk, handle((a, req, ctx) => vacancies.act(a, req.params.vacancyId, req.body, ctx)));

module.exports = router;
