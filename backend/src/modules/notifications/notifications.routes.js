'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const svc = require('./notifications.service');

const router = createRouter();
const staffOk = [requireAuth, requireRole('owner', 'staff')];

const wrap = (fn) => async (req, res, next) => {
  try { return res.json(await fn(req)); } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  }
};

router.get('/notifications', staffOk, wrap((req) => svc.list(req.context.ownerAccountId, req.query)));
// mark-all-read is declared before the :notificationId route so the word "mark-all-read" is never read as an id.
router.post('/notifications/mark-all-read', staffOk, wrap((req) => svc.markAllRead(req.context.ownerAccountId)));
router.patch('/notifications/:notificationId', staffOk, wrap((req) => svc.setRead(req.context.ownerAccountId, req.params.notificationId, req.body)));

module.exports = router;
