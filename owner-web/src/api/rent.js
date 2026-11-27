import { del, get, patch, post } from './client.js';

// Query string from an object. Empty, null and undefined values are left out.
export function qs(params = {}) {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

// Tenants
export const listTenants = (params) => get(`/tenants${qs(params)}`);
export const getTenant = (id) => get(`/tenants/${id}`);
export const createTenant = (body) => post('/tenants', body);
export const updateTenant = (id, body) => patch(`/tenants/${id}`, body);
export const archiveTenant = (id) => post(`/tenants/${id}/archive`, {});
export const restoreTenant = (id) => post(`/tenants/${id}/restore`, {});

// Tenancies
export const getTenancy = (id) => get(`/tenancies/${id}`);
// Finishes an opening balance that is known but not in the ledger yet. Safe to press twice.
export const retryOpeningBalance = (id) => post(`/tenancies/${id}/opening-balance/retry`, {});
export const getUsage = () => get('/account/usage');
export const createTenancy = (body) => post('/tenancies', body);
// What a new tenancy on this unit or bed would start with (rent, and what the rate card fills in). Pass { room_id } or { bed_id }.
export const getTenancyDefaults = (params) => get(`/tenancy-defaults${qs(params)}`);
export const changeRent = (id, body) => post(`/tenancies/${id}/rent-change`, body);
export const endTenancy = (id, body) => post(`/tenancies/${id}/end`, body);
export const addOccupant = (id, body) => post(`/tenancies/${id}/occupants`, body);
export const removeOccupant = (id, occupantId) => del(`/tenancies/${id}/occupants/${occupantId}`);
export const addExtra = (id, body) => post(`/tenancies/${id}/extras`, body);
export const stopExtra = (id, extraId) => del(`/tenancies/${id}/extras/${extraId}`);

// Payments
export const recordPayment = (tenancyId, body) => post(`/tenancies/${tenancyId}/payments`, body);
export const getPayment = (id) => get(`/payments/${id}`);
export const listPayments = (params) => get(`/payments${qs(params)}`);
export const reversePayment = (id, body) => post(`/payments/${id}/reverse`, body);

// Dues and activity. scope is "all" or a property public id.
export const listDues = (scope) => get(`/dues${qs({ property_id: scope })}`);
// Sends the rent reminder by WhatsApp now. Resolves { sent: true } or { sent: false, reason } (not_configured, nothing_due, no_phone, send_failed).
export const sendReminder = (tenancyId) => post(`/tenancies/${tenancyId}/send-reminder`, {});
export const listActivity = (params) => get(`/activity${qs(params)}`);

// In app system and error log (owner only).
export const listSystemLogs = (params) => get(`/system-logs${qs(params)}`);
