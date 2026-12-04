'use strict';

const multer = require('multer');
const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const accounts = require('./accounts.service');
const bills = require('./bills.service');
const submeter = require('./submeter.service');

const router = createRouter();

// Owner and staff read, enter readings and bills, and add a bill to the tenants. Changing how a utility is charged, making the monthly fixed
// bills on demand, and undoing a bill that was added are owner only.
const staffOk = [requireAuth, requireRole('owner', 'staff')];
const ownerOnly = [requireAuth, requireRole('owner')];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 12, parts: 14 } });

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

// One optional file. A request that is not multipart (plain JSON) passes straight through.
function withFile(field) {
  return (req, res, next) => upload.single(field)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'the file is too large (5 MB at most)' });
    if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: `the file must be sent as "${field}"` });
    return res.status(400).json({ error: 'the upload could not be read' });
  });
}

router.get('/properties/:propertyId/utilities',   staffOk,   handle((a, req) => accounts.getUtilities(a, req.params.propertyId)));
router.patch('/properties/:propertyId/utilities', ownerOnly, handle((a, req, ctx) => accounts.patchUtilities(a, req.params.propertyId, req.body, ctx)));
router.post('/properties/:propertyId/utility-bills/generate-fixed', ownerOnly, handle((a, req, ctx) => bills.generateFixed(a, req.params.propertyId, req.body, ctx)));

router.get('/utility-accounts/:utilityAccountId/readings',      staffOk, handle((a, req) => bills.listReadings(a, req.params.utilityAccountId)));
router.post('/utility-accounts/:utilityAccountId/readings',     staffOk, withFile('photo'), handle((a, req, ctx) => bills.recordReading(a, req.params.utilityAccountId, req.body, req.file, ctx), 201));
router.get('/utility-accounts/:utilityAccountId/pay-link',      staffOk, handle((a, req) => accounts.payLink(a, req.params.utilityAccountId)));
router.get('/utility-accounts/:utilityAccountId/split-preview', staffOk, handle((a, req) => bills.splitPreview(a, req.params.utilityAccountId, req.query)));

// Phase 3 smart sub meter: scan a meter photo, then post the bill. These two literal paths do not clash with any ":id" route above or below.
router.post('/utilities/submeter/scan', staffOk, withFile('photo'), handle((a, req, ctx) => submeter.scan(a, req.body, req.file, ctx)));
router.post('/utilities/submeter/bill', staffOk, handle((a, req, ctx) => submeter.bill(a, req.body, ctx)));

// "count" must stay above ":utilityBillId".
router.get('/utility-bills',                                staffOk, handle((a, req) => bills.listBills(a, req.query)));
router.post('/utility-bills',                               staffOk, withFile('doc'), handle((a, req, ctx) => bills.createManualBill(a, req.body, req.file, ctx), 201));
router.get('/utility-bills/count',                          staffOk, handle((a, req) => bills.countBills(a, req.query)));
router.get('/utility-bills/:utilityBillId',                 staffOk, handle((a, req) => bills.getBill(a, req.params.utilityBillId)));
router.patch('/utility-bills/:utilityBillId',               staffOk, handle((a, req, ctx) => bills.updateBill(a, req.params.utilityBillId, req.body, ctx)));
router.get('/utility-bills/:utilityBillId/shares',          staffOk, handle((a, req) => bills.getShares(a, req.params.utilityBillId)));
router.get('/utility-bills/:utilityBillId/file', staffOk, async (req, res, next) => {
  try {
    const file = await bills.openFile(req.context.ownerAccountId, req.params.utilityBillId);
    res.set({ 'Content-Type': file.contentType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' });
    file.stream.on('error', next);
    return file.stream.pipe(res);
  } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
    return next(err);
  }
});
router.post('/utility-bills/:utilityBillId/distribute',     staffOk,   handle((a, req, ctx) => bills.distribute(a, req.params.utilityBillId, req.body, ctx)));
router.post('/utility-bills/:utilityBillId/reject',         staffOk,   handle((a, req, ctx) => bills.rejectBill(a, req.params.utilityBillId, req.body, ctx)));
router.post('/utility-bills/:utilityBillId/reverse',        ownerOnly, handle((a, req, ctx) => bills.reverse(a, req.params.utilityBillId, req.body, ctx)));

module.exports = router;
