'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const statement = require('./monthlyStatement.service');

const router = createRouter();
// The statement shows what the owner earns, so it is the owner's alone.
const ownerOnly = [requireAuth, requireRole('owner')];

function fail(err, res, next) {
  if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
  return next(err);
}

router.get('/reports/monthly-statement', ownerOnly, async (req, res, next) => {
  try {
    const r = await statement.statement(req.context.ownerAccountId, req.query);
    if (r.format === 'json') return res.json(r.json);
    res.set({ 'Content-Type': r.contentType, 'Content-Disposition': `attachment; filename="${r.filename}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return res.send(r.body);
  } catch (err) {
    return fail(err, res, next);
  }
});

router.post('/reports/monthly-statement/send-whatsapp', ownerOnly, async (req, res, next) => {
  try {
    return res.json(await statement.sendNow(req.context.ownerAccountId, req.body, contextFromRequest(req)));
  } catch (err) {
    return fail(err, res, next);
  }
});

module.exports = router;
