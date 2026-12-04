import { del, get, getBlob, post } from './client.js';
import { qs } from './rent.js';

// Pay links and payment claims (Brick P1).
// Bill details + a Please Pay button from the CrawlUP Tenant Services number. The UPI id only follows when the tenant taps the button.
export const sendPayRequest = (tenancyId, amountPaise) => post(`/tenancies/${tenancyId}/pay-requests`, amountPaise ? { amount_paise: amountPaise } : {});
export const createPayLink = (tenancyId, amountPaise) => post(`/tenancies/${tenancyId}/pay-links`, amountPaise ? { amount_paise: amountPaise } : {});
export const getPayLink = (tenancyId) => get(`/tenancies/${tenancyId}/pay-links`);
export const revokePayLink = (tenancyId) => del(`/tenancies/${tenancyId}/pay-links`);

// status is pending_verification (default), verified or rejected. scope is "all" or a property public id.
export const listSubmissions = (params) => get(`/payment-submissions${qs(params)}`);
export const countSubmissions = (scope) => get(`/payment-submissions/count${qs({ property_id: scope })}`);
export const approveSubmission = (id, body) => post(`/payment-submissions/${id}/approve`, body);
export const rejectSubmission = (id, reason) => post(`/payment-submissions/${id}/reject`, { reason });
export const fetchScreenshot = (id) => getBlob(`/payment-submissions/${id}/screenshot`);

// The public pay page. No login: auth is false, so no token and no cookie go along. The token in the address is the key.
export const getPublicPay = (token) => get(`/public/pay/${encodeURIComponent(token)}`, { auth: false });
export const sendPublicPay = (token, form) => post(`/public/pay/${encodeURIComponent(token)}/submissions`, form, { auth: false });
