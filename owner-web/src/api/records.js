import { del, get } from './client.js';

// Record deletion (owner only). Every delete takes an optional reason; the server restores balances and frees units in one transaction.
const body = (reason, extra = {}) => ({ body: { ...(reason && reason.trim() ? { reason: reason.trim() } : {}), ...extra } });

export const deletePayment = (id, reason) => del(`/payments/${id}`, body(reason));
export const deleteSubmission = (id, reason) => del(`/payment-submissions/${id}`, body(reason));
export const deleteCharge = (id, reason) => del(`/ledger/charges/${id}`, body(reason));
export const deleteUtilityBill = (id, reason) => del(`/utility-bills/${id}`, body(reason));
export const deleteTenant = (id, reason) => del(`/tenants/${id}`, body(reason));
export const deleteTenancy = (id, reason) => del(`/tenancies/${id}`, body(reason));
export const deleteTicket = (id, reason) => del(`/requests/${id}`, body(reason));

export const previewDeleteTenant = (id) => get(`/tenants/${id}/delete-preview`);
export const previewDeleteTenancy = (id) => get(`/tenancies/${id}/delete-preview`);

// kind is property, floor, room or bed. cascade removes the tenancies, payments and charges inside it too.
const PATHS = { property: 'properties', floor: 'floors', room: 'rooms', bed: 'beds' };
export const previewDeleteStructure = (kind, id) => get(`/${PATHS[kind]}/${id}/delete-preview`);
export const deleteStructureCascade = (kind, id, reason) => del(`/${PATHS[kind]}/${id}?cascade=true`, body(reason));
