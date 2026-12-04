'use strict';

const multer = require('multer');
const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const { MAX_SCREENSHOT_BYTES } = require('../payments_p1/public.service');
const { requireTenantLink } = require('./guard');
const access = require('./access.service');
const me = require('./me.service');
const requests = require('./requests.service');

// Host side (owner and staff). Mounted at /api/v1.
const host = createRouter();
const ownerOnly = [requireAuth, requireRole('owner')];
const staffOk = [requireAuth, requireRole('owner', 'staff')];

function fail(res, next, err) {
  if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
  return next(err);
}
const wrap = (fn, status = 200) => async (req, res, next) => {
  try { return res.status(status).json(await fn(req, contextFromRequest(req))); } catch (err) { return fail(res, next, err); }
};
const sendFile = (getter) => async (req, res, next) => {
  try {
    const file = await getter(req);
    res.set({ 'Content-Type': file.contentType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' });
    file.stream.on('error', next);
    return file.stream.pipe(res);
  } catch (err) { return fail(res, next, err); }
};

host.get('/tenants/:tenantId/app-access',          staffOk,   wrap((req) => access.getAccess(req.context.ownerAccountId, req.params.tenantId)));
host.post('/tenants/:tenantId/app-access/enable',  ownerOnly, wrap((req, ctx) => access.enable(req.context.ownerAccountId, req.params.tenantId, ctx, req.body)));
host.post('/tenants/:tenantId/app-access/disable', ownerOnly, wrap((req, ctx) => access.disable(req.context.ownerAccountId, req.params.tenantId, ctx)));
host.post('/tenants/:tenantId/app-access/invite',  ownerOnly, wrap((req, ctx) => access.invite(req.context.ownerAccountId, req.params.tenantId, ctx, req.body)));
host.post('/tenants/:tenantId/app-access/regenerate-password', ownerOnly, wrap((req, ctx) => access.regeneratePassword(req.context.ownerAccountId, req.params.tenantId, ctx)));
host.post('/tenants/:tenantId/app-access/send-login-link', ownerOnly, wrap((req, ctx) => access.sendLoginLink(req.context.ownerAccountId, req.params.tenantId, ctx, req, req.body)));
host.put('/tenants/:tenantId/self-edit',           ownerOnly, wrap((req, ctx) => access.setSelfEdit(req.context.ownerAccountId, req.params.tenantId, req.body, ctx)));

host.get('/requests',                         staffOk, wrap((req) => requests.hostList(req.context.ownerAccountId, req.query)));
host.get('/requests/count',                   staffOk, wrap((req) => requests.hostCount(req.context.ownerAccountId)));
host.get('/requests/:requestId',              staffOk, wrap((req) => requests.hostGet(req.context.ownerAccountId, req.params.requestId)));
host.get('/requests/:requestId/photo',        staffOk, sendFile((req) => requests.hostPhoto(req.context.ownerAccountId, req.params.requestId)));
host.post('/requests/:requestId/reply',       staffOk, wrap((req, ctx) => requests.hostReply(req.context.ownerAccountId, req.params.requestId, req.body, ctx)));
host.post('/requests',                        staffOk, wrap((req, ctx) => requests.hostCreate(req.context.ownerAccountId, req.body, ctx), 201));
// The in app chat of a ticket. Same as /reply (kept for the older screen): a message here costs nothing, the tenant gets at most one WhatsApp nudge per 30 minutes.
host.post('/requests/:requestId/messages',    staffOk, wrap((req, ctx) => requests.hostReply(req.context.ownerAccountId, req.params.requestId, req.body, ctx)));
host.post('/requests/:requestId/status',      staffOk, wrap((req, ctx) => requests.hostStatus(req.context.ownerAccountId, req.params.requestId, req.body, ctx)));

// Tenant side. Mounted at /api/v1/me. Every route: a signed in tenant, then the guard that finds THEIR tenant row.
const mine = createRouter();
const tenantOnly = [requireAuth, requireRole('tenant'), requireTenantLink];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_SCREENSHOT_BYTES, files: 1, fields: 6, parts: 8 } });
function withFile(field) {
  return (req, res, next) => upload.single(field)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'the file is too large (5 MB at most)' });
    return res.status(400).json({ error: 'the upload was not accepted' });
  });
}

mine.get('/home',         tenantOnly, wrap((req) => me.home(req)));
mine.get('/dues',         tenantOnly, wrap((req) => me.dues(req)));
mine.get('/rent-history', tenantOnly, wrap((req) => me.rentHistory(req)));
mine.get('/pay',          tenantOnly, wrap((req) => me.payInfo(req)));
mine.get('/payment-submissions',  tenantOnly, wrap((req) => me.listSubmissions(req)));
mine.post('/payment-submissions', tenantOnly, withFile('screenshot'), wrap((req) => me.submitPayment(req, req.file || null), 201));
mine.post('/scan-payment',        tenantOnly, withFile('file'), wrap((req) => me.scanPayment(req, req.file || null)));
mine.get('/payments',             tenantOnly, wrap((req) => me.listPayments(req)));
mine.get('/payments/:paymentId',  tenantOnly, wrap((req) => me.getPayment(req)));
mine.get('/bills',                tenantOnly, wrap((req) => me.listBills(req)));
mine.get('/bills/:billId/file',   tenantOnly, sendFile((req) => me.openBillFile(req)));
mine.get('/notices',              tenantOnly, wrap((req) => me.notices(req)));
mine.get('/profile',              tenantOnly, wrap((req) => me.profile(req)));
mine.patch('/profile',            tenantOnly, wrap((req, ctx) => me.updateProfile(req, ctx)));
mine.post('/password',            tenantOnly, wrap((req, ctx) => me.setOwnPassword(req, ctx)));
mine.get('/requests',                     tenantOnly, wrap((req) => requests.tenantList(req)));
mine.post('/requests',                    tenantOnly, withFile('photo'), wrap((req) => requests.tenantCreate(req, req.file || null), 201));
mine.get('/requests/:requestId',          tenantOnly, wrap((req) => requests.getOwn(req, req.params.requestId)));
mine.get('/requests/:requestId/photo',    tenantOnly, sendFile((req) => requests.tenantPhoto(req)));
mine.post('/requests/:requestId/reply',   tenantOnly, wrap((req) => requests.tenantReply(req)));

module.exports = { host, mine };
