'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const track = require('./track.service');
const { summary } = require('./summary.service');

const router = createRouter();

// 202 as soon as the batch is valid; the insert carries on in the background.
router.post('/track', requireAuth, requireRole('owner', 'staff', 'tenant'), (req, res) => {
  let rows;
  try { rows = track.validateBatch(req.body, req.context.role); } catch (err) {
    if (err instanceof track.TrackError) return res.status(400).json({ error: err.message });
    throw err;
  }
  track.insertEvents(req.context, rows);
  return res.status(202).json({ accepted: rows.length });
});

router.get('/summary', requireAuth, requireRole('owner', 'staff'), async (req, res, next) => {
  try { return res.json(await summary(req.context.ownerAccountId, req.query)); } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
    return next(err);
  }
});

module.exports = router;
