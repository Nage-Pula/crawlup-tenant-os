import { get, post, put } from './client.js';
import { qs } from './rent.js';

// Tenant app access (owner only) and the Requests inbox (owner and staff).
export const getAppAccess = (tenantId) => get(`/tenants/${tenantId}/app-access`);
export const enableAppAccess = (tenantId, body = {}) => post(`/tenants/${tenantId}/app-access/enable`, body);
export const disableAppAccess = (tenantId) => post(`/tenants/${tenantId}/app-access/disable`, {});
export const inviteAppAccess = (tenantId, body = {}) => post(`/tenants/${tenantId}/app-access/invite`, body);
export const regenerateAppPassword = (tenantId) => post(`/tenants/${tenantId}/app-access/regenerate-password`, {});
// initialPassword: only on the first activation, the password enable just made, so the same WhatsApp message carries it (the server checks it first).
export const sendLoginLink = (tenantId, initialPassword) => post(`/tenants/${tenantId}/app-access/send-login-link`, initialPassword ? { initial_password: initialPassword } : {});
export const setSelfEdit = (tenantId, allowed) => put(`/tenants/${tenantId}/self-edit`, { allowed });

export const listRequests = (params) => get(`/requests${qs(params)}`);
export const countRequests = () => get('/requests/count');
export const getRequest = (id) => get(`/requests/${id}`);
export const replyRequest = (id, text) => post(`/requests/${id}/messages`, { text });
export const createTicket = (body) => post('/requests', body);
export const setRequestStatus = (id, status, note) => post(`/requests/${id}/status`, { status, ...(note ? { note } : {}) });
