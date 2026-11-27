'use strict';

const multer = require('multer');
const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const ocr = require('./ocr.service');
const { logSystemEvent } = require('../syslog/systemLog.service');

const router = createRouter();
const staffOk = [requireAuth, requireRole('owner', 'staff')];

// A PDF may be 10 MB, a picture 5 MB (checked in the service once the real type is known).
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 6, parts: 8 } });

function withFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'the file is too large' });
    if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'the file must be sent as "file"' });
    return res.status(400).json({ error: 'the upload could not be read' });
  });
}

function handle(fn) {
  return async (req, res, next) => {
    try {
      const result = await fn(req.context.ownerAccountId, req, contextFromRequest(req));
      if (result && result.ocr_available === false) {
        logSystemEvent(req, { source: 'ocr', level: 'warn', code: 'ocr.unavailable', message: 'The OCR service did not return a scan', metadata: { reason: result.reason } });
      } else if (result && result.duplicate === true) {
        logSystemEvent(req, { source: 'ocr', level: 'warn', code: 'ocr.duplicate_utr', message: 'A scanned UTR is already claimed or recorded', metadata: { utr_last4: String(result.utr_number || '').slice(-4) } });
      }
      return res.status(200).json(result);
    } catch (err) {
      if (err.status && err.publicMessage) res.locals.errInfo = { name: 'ScanRejected', code: err.publicMessage };
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage });
      return next(err);
    }
  };
}

router.get('/ocr/status', staffOk, handle(() => ocr.status()));
router.post('/ocr/scan-payment', staffOk, withFile, handle((a, req) => ocr.scanPayment(a, req.body, req.file)));
router.post('/ocr/scan-id', staffOk, withFile, handle((a, req) => ocr.scanId(a, req.body, req.file)));
router.post('/ocr/scan-bill', staffOk, withFile, handle((a, req) => ocr.scanBill(a, req.body, req.file)));
router.post('/ocr/scan-document', staffOk, withFile, handle((a, req, ctx) => ocr.scanDocument(a, req.body, req.file, ctx)));
router.get('/tenancies/:tenancyId/document-text', staffOk, handle((a, req) => ocr.getDocumentText(a, req.params.tenancyId)));

module.exports = router;
