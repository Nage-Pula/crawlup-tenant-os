'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const tenants = require('./tenants.service');
const tenancies = require('./tenancies.service');
const payments = require('./payments.service');
const reports = require('./reports.service');
const reminders = require('./reminders.service');
const payLinks = require('../payments_p1/payLinks.service');
const submissions = require('../payments_p1/submissions.service');

const router = createRouter();

// Owner and staff may read, create tenants, tenancies and payments, and edit tenants, occupants and extras.
// Reversing a payment, changing the rent, ending a tenancy and archiving or restoring a tenant are owner only.
const staffOk = [requireAuth, requireRole('owner', 'staff')];
const ownerOnly = [requireAuth, requireRole('owner')];

// One place for the error contract: a service error with a public message is sent as it is, anything else goes to the error handler.
function handle(fn, status = 200) {
  return async (req, res, next) => {
    try {
      const result = await fn(req.context.ownerAccountId, req, contextFromRequest(req));
      return res.status(status).json(result);
    } catch (err) {
      if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
      return next(err);
    }
  };
}

// Tenants
router.post('/tenants',                      staffOk,   handle((a, req, ctx) => tenants.createTenant(a, req.body, ctx).then((tenant) => ({ tenant })), 201));
router.get('/tenants',                       staffOk,   handle((a, req) => tenants.listTenants(a, req.query)));
router.get('/tenants/:tenantId',             staffOk,   handle((a, req) => tenants.getTenant(a, req.params.tenantId)));
router.patch('/tenants/:tenantId',           staffOk,   handle((a, req, ctx) => tenants.updateTenant(a, req.params.tenantId, req.body, ctx).then((tenant) => ({ tenant }))));
router.post('/tenants/:tenantId/archive',    ownerOnly, handle((a, req, ctx) => tenants.setArchived(a, req.params.tenantId, true, ctx).then((tenant) => ({ tenant }))));
router.post('/tenants/:tenantId/restore',    ownerOnly, handle((a, req, ctx) => tenants.setArchived(a, req.params.tenantId, false, ctx).then((tenant) => ({ tenant }))));

// Tenancies
router.post('/tenancies',                                    staffOk,   handle((a, req, ctx) => tenancies.createTenancy(a, req.body, ctx), 201));
router.get('/tenancy-defaults',                             staffOk,   handle((a, req) => tenancies.getDefaults(a, req.query)));
router.get('/tenancies',                                     staffOk,   handle((a, req) => tenancies.listTenancies(a, req.query)));
router.get('/tenancies/:tenancyId',                          staffOk,   handle((a, req) => tenancies.getTenancy(a, req.params.tenancyId)));
router.patch('/tenancies/:tenancyId',                        staffOk,   handle((a, req, ctx) => tenancies.updateTenancy(a, req.params.tenancyId, req.body, ctx)));
router.get('/tenancies/:tenancyId/charges',                  staffOk,   handle((a, req) => tenancies.listCharges(a, req.params.tenancyId)));
router.post('/tenancies/:tenancyId/opening-balance/retry',   staffOk,   handle((a, req, ctx) => tenancies.retryOpening(a, req.params.tenancyId, ctx)));
router.post('/tenancies/:tenancyId/rent-change',             ownerOnly, handle((a, req, ctx) => tenancies.changeRent(a, req.params.tenancyId, req.body, ctx)));
router.post('/tenancies/:tenancyId/end',                     ownerOnly, handle((a, req, ctx) => tenancies.endTenancy(a, req.params.tenancyId, req.body, ctx)));
router.post('/tenancies/:tenancyId/occupants',               staffOk,   handle((a, req, ctx) => tenancies.addOccupant(a, req.params.tenancyId, req.body, ctx), 201));
router.delete('/tenancies/:tenancyId/occupants/:occupantId', staffOk,   handle((a, req, ctx) => tenancies.removeOccupant(a, req.params.tenancyId, req.params.occupantId, ctx)));
router.post('/tenancies/:tenancyId/extras',                  staffOk,   handle((a, req, ctx) => tenancies.addExtra(a, req.params.tenancyId, req.body, ctx), 201));
router.patch('/tenancies/:tenancyId/extras/:extraId',        staffOk,   handle((a, req, ctx) => tenancies.updateExtra(a, req.params.tenancyId, req.params.extraId, req.body, ctx)));
router.delete('/tenancies/:tenancyId/extras/:extraId',       staffOk,   handle((a, req, ctx) => tenancies.removeExtra(a, req.params.tenancyId, req.params.extraId, ctx)));

// Payments and receipts
router.post('/tenancies/:tenancyId/payments', staffOk,   handle((a, req, ctx) => payments.recordPayment(a, req.params.tenancyId, req.body, ctx), 201));
router.get('/payments',                       staffOk,   handle((a, req) => payments.listPayments(a, req.query)));
router.get('/payments/:paymentId',            staffOk,   handle((a, req) => payments.getPayment(a, req.params.paymentId)));
router.post('/payments/:paymentId/reverse',   ownerOnly, handle((a, req, ctx) => payments.reversePayment(a, req.params.paymentId, req.body, ctx)));

// Rent reminder now, by WhatsApp (the daily job uses the same path). 200 { sent, reason? }; reason not_configured when WhatsApp is not set up.
router.post('/tenancies/:tenancyId/send-reminder', staffOk, handle((a, req, ctx) => reminders.sendNow(a, req.params.tenancyId, ctx)));

// Dues
router.get('/dues', staffOk, handle((a, req) => reports.listDues(a, req.query)));

// Pay links and UPI links (Brick P1). Owner and staff both share and revoke links.
router.post('/tenancies/:tenancyId/pay-links',   staffOk, handle((a, req, ctx) => payLinks.createPayLink(a, req.params.tenancyId, ctx, req.body), 201));
router.get('/tenancies/:tenancyId/pay-links',    staffOk, handle((a, req) => payLinks.getPayLink(a, req.params.tenancyId)));
router.delete('/tenancies/:tenancyId/pay-links', staffOk, handle((a, req, ctx) => payLinks.revokePayLink(a, req.params.tenancyId, ctx)));
// The Payment link button: bill details from the CrawlUP Tenant Services number with a "Please Pay" button, never the UPI id itself. The tap is answered by the webhook.
router.post('/tenancies/:tenancyId/pay-requests', staffOk, handle((a, req, ctx) => require('../tenantapp/payRequest.service').send(a, req.params.tenancyId, ctx, req)));
router.get('/tenancies/:tenancyId/upi-link',     staffOk, handle((a, req) => payLinks.getUpiLink(a, req.params.tenancyId, req.query)));

// Payment submissions: what tenants claim to have paid, waiting for a host to check. "count" must stay above ":submissionId".
router.get('/payment-submissions',                         staffOk, handle((a, req) => submissions.listSubmissions(a, req.query)));
router.get('/payment-submissions/count',                   staffOk, handle((a, req) => submissions.countPending(a, req.query)));
router.get('/payment-submissions/:submissionId',           staffOk, handle((a, req) => submissions.getSubmission(a, req.params.submissionId)));
router.get('/payment-submissions/:submissionId/screenshot', staffOk, async (req, res, next) => {
  try {
    const file = await submissions.openScreenshot(req.context.ownerAccountId, req.params.submissionId);
    res.set({ 'Content-Type': file.contentType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' });
    file.stream.on('error', next);
    return file.stream.pipe(res);
  } catch (err) {
    if (err.status && err.publicMessage) return res.status(err.status).json({ error: err.publicMessage, ...(err.extra || {}) });
    return next(err);
  }
});
router.post('/payment-submissions/:submissionId/approve',  staffOk, handle((a, req, ctx) => submissions.approve(a, req.params.submissionId, req.body, ctx)));
router.post('/payment-submissions/:submissionId/reject',   staffOk, handle((a, req, ctx) => submissions.reject(a, req.params.submissionId, req.body, ctx)));

module.exports = router;
