import { del, get, patch, post, put } from './client.js';
import { qs } from './rent.js';

// Charge heads: the columns of the Master Sheet (owner only).
export const listChargeHeads = (propertyId) => get(`/properties/${propertyId}/charge-heads`);
export const createChargeHead = (propertyId, body) => post(`/properties/${propertyId}/charge-heads`, body);
export const updateChargeHead = (id, body) => patch(`/charge-heads/${id}`, body);
export const listUnitDefaults = (id) => get(`/charge-heads/${id}/unit-defaults`);
export const setUnitDefault = (id, body) => put(`/charge-heads/${id}/unit-default`, body);
export const applyHeadDefault = (id) => post(`/charge-heads/${id}/apply-default`, {});

// Master Sheet: one property, one month.
export const getRentSheet = (propertyId, month, months) => get(`/rent-sheet${qs({ property_id: propertyId, month, months })}`);
// headId is a column id, or "all" for the whole combined bill of the unit.
export const markSheetPaid = (body) => post('/rent-sheet/mark-paid', body);
export const markSheetUnpaid = (body) => post('/rent-sheet/mark-unpaid', body);
export const setSheetEntry = (body) => post('/rent-sheet/entry', body);

// Building expenses and net property profit (owner only).
export const getExpenseSummary = (propertyId, month, months) => get(`/expenses/summary${qs({ property_id: propertyId === 'all' ? undefined : propertyId, month, months })}`);
export const listExpenses = (propertyId, month) => get(`/expenses${qs({ property_id: propertyId === 'all' ? undefined : propertyId, month })}`);
export const createExpense = (body) => post('/expenses', body);
export const updateExpense = (id, body) => patch(`/expenses/${id}`, body);
export const deleteExpense = (id) => del(`/expenses/${id}`);
export const listExpenseCategories = () => get('/expense-categories');
export const createExpenseCategory = (name) => post('/expense-categories', { name });
export const listRecurringBills = (propertyId) => get(`/recurring-bills${qs({ property_id: propertyId === 'all' ? undefined : propertyId })}`);
export const createRecurringBill = (body) => post('/recurring-bills', body);
export const updateRecurringBill = (id, body) => patch(`/recurring-bills/${id}`, body);
