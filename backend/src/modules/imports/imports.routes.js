'use strict';

const multer = require('multer');
const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const svc = require('./imports.service');
const structure = require('./structure.service');

const router = createRouter();

// Owner and staff may read an import and download its files. Making an import, changing its mapping, committing and undoing are owner only.
const readers = [requireAuth, requireRole('owner', 'staff')];
const ownerOnly = [requireAuth, requireRole('owner')];

// 2 MB is far above 2000 short rows. The file is read in memory and never stored.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 6, parts: 8 } });

function withFile(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'the file is too large, the limit is 2 MB' });
    if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'the file must be sent as "file"' });
    return res.status(400).json({ error: 'the upload could not be read' });
  });
}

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

function download(fn) {
  return async (req, res, next) => {
    try {
      const file = await fn(req.context.ownerAccountId, req);
      res.set({ 'Content-Type': file.type, 'Content-Disposition': `attachment; filename="${file.filename}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.status(200).send(file.body);
    } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
      return next(err);
    }
  };
}

// "template" must stay above ":importId".
router.get('/imports/template',                  readers,   download((a, req) => svc.templateFile(a, req.query)));
router.post('/imports',                          ownerOnly, withFile, handle((a, req, ctx) => svc.createImport(a, req.body, req.file, ctx), 201));
router.get('/imports',                           readers,   handle((a, req) => svc.listImports(a, req.query)));
router.get('/imports/:importId',                 readers,   handle((a, req) => svc.getImport(a, req.params.importId)));
router.get('/imports/:importId/rows',            readers,   handle((a, req) => svc.listRows(a, req.params.importId, req.query)));
router.patch('/imports/:importId/mapping',       ownerOnly, handle((a, req) => svc.patchMapping(a, req.params.importId, req.body)));
router.post('/imports/:importId/commit',         ownerOnly, handle((a, req, ctx) => svc.commitImport(a, req.params.importId, req.body, ctx)));
router.post('/imports/:importId/reverse',        ownerOnly, handle((a, req, ctx) => svc.reverseImport(a, req.params.importId, req.body, ctx)));
router.get('/imports/:importId/result.csv',      readers,   download((a, req) => svc.resultFile(a, req.params.importId, 'csv')));
router.get('/imports/:importId/result.xlsx',     readers,   download((a, req) => svc.resultFile(a, req.params.importId, 'xlsx')));
router.get('/imports/:importId/errors.csv',      readers,   download((a, req) => svc.resultFile(a, req.params.importId, 'errors')));

// Part 3: separate imports for properties and for rooms (rooms land under one chosen property). "template" must stay above ":importId".
router.get('/structure-imports/template',                          readers,   download((a, req) => structure.templateFile(a, req.query)));
router.post('/structure-imports',                                  ownerOnly, withFile, handle((a, req, ctx) => structure.createImport(a, req.body, req.file, ctx), 201));
router.get('/structure-imports/:importId',                readers,   handle((a, req) => structure.getImport(a, req.params.importId)));
router.get('/structure-imports/:importId/rows',           readers,   handle((a, req) => structure.listRows(a, req.params.importId, req.query)));
router.patch('/structure-imports/:importId/mapping',      ownerOnly, handle((a, req) => structure.patchMapping(a, req.params.importId, req.body)));
router.post('/structure-imports/:importId/commit',        ownerOnly, handle((a, req, ctx) => structure.commitImport(a, req.params.importId, req.body, ctx)));
router.get('/structure-imports/:importId/result.csv',     readers,   download((a, req) => structure.resultFile(a, req.params.importId, 'csv')));
router.get('/structure-imports/:importId/result.xlsx',    readers,   download((a, req) => structure.resultFile(a, req.params.importId, 'xlsx')));
router.get('/structure-imports/:importId/errors.csv',     readers,   download((a, req) => structure.resultFile(a, req.params.importId, 'errors')));

module.exports = router;
