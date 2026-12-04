'use strict';

const { createRouter } = require('../../http/router');
const { requireAuth } = require('../../middleware/requireAuth');
const { requireRole } = require('../../middleware/requireRole');
const { contextFromRequest } = require('../audit/audit.service');
const headsSvc = require('./heads.service');
const sheet = require('./sheet.service');
const expenses = require('./expenses.service');

const router = createRouter();

// The Master Sheet is read, entered into and marked paid by owner and staff (staff already record payments). Configuring the columns, taking a Paid
// pill back (a payment reversal), and everything about building expenses and profit are owner only.
const staffOk = [requireAuth, requireRole('owner', 'staff')];
const ownerOnly = [requireAuth, requireRole('owner')];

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

// Charge heads (the columns)
router.get('/properties/:propertyId/charge-heads',  ownerOnly, handle((a, req) => headsSvc.listHeads(a, req.params.propertyId)));
router.post('/properties/:propertyId/charge-heads', ownerOnly, handle((a, req, ctx) => headsSvc.createHead(a, req.params.propertyId, req.body, ctx), 201));
router.patch('/charge-heads/:chargeHeadId',         ownerOnly, handle((a, req, ctx) => headsSvc.updateHead(a, req.params.chargeHeadId, req.body, ctx)));
router.get('/charge-heads/:chargeHeadId/unit-defaults',  ownerOnly, handle((a, req) => headsSvc.listUnitDefaults(a, req.params.chargeHeadId)));
router.put('/charge-heads/:chargeHeadId/unit-default',   ownerOnly, handle((a, req, ctx) => headsSvc.setUnitDefault(a, req.params.chargeHeadId, req.body, ctx)));
router.post('/charge-heads/:chargeHeadId/apply-default', ownerOnly, handle((a, req, ctx) => headsSvc.applyDefaultToUnits(a, req.params.chargeHeadId, ctx)));

// Master Sheet
router.get('/rent-sheet',                staffOk,   handle((a, req) => sheet.getSheet(a, req.query)));
router.post('/rent-sheet/mark-paid',     staffOk,   handle((a, req, ctx) => sheet.markPaid(a, req.body, ctx), 201));
router.post('/rent-sheet/mark-unpaid',   ownerOnly, handle((a, req, ctx) => sheet.markUnpaid(a, req.body, ctx)));
router.post('/rent-sheet/entry',         staffOk,   handle((a, req, ctx) => sheet.setEntry(a, req.body, ctx)));

// Building expenses. "summary" must stay above ":expenseId".
router.get('/expense-categories',                 ownerOnly, handle((a) => expenses.listCategories(a)));
router.post('/expense-categories',                ownerOnly, handle((a, req, ctx) => expenses.createCategory(a, req.body, ctx), 201));
router.patch('/expense-categories/:categoryId',   ownerOnly, handle((a, req, ctx) => expenses.updateCategory(a, req.params.categoryId, req.body, ctx)));
router.get('/recurring-bills',                    ownerOnly, handle((a, req) => expenses.listBills(a, req.query)));
router.post('/recurring-bills',                   ownerOnly, handle((a, req, ctx) => expenses.createBill(a, req.body, ctx), 201));
router.patch('/recurring-bills/:recurringBillId', ownerOnly, handle((a, req, ctx) => expenses.updateBill(a, req.params.recurringBillId, req.body, ctx)));
router.get('/expenses/summary',                   ownerOnly, handle((a, req) => expenses.summary(a, req.query)));
router.get('/expenses',                           ownerOnly, handle((a, req) => expenses.listExpenses(a, req.query)));
router.post('/expenses',                          ownerOnly, handle((a, req, ctx) => expenses.createExpense(a, req.body, ctx), 201));
router.patch('/expenses/:expenseId',              ownerOnly, handle((a, req, ctx) => expenses.updateExpense(a, req.params.expenseId, req.body, ctx)));
router.delete('/expenses/:expenseId',             ownerOnly, handle((a, req, ctx) => expenses.deleteExpense(a, req.params.expenseId, ctx)));

module.exports = router;
