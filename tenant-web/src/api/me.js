import { get, patch, post, put, qs } from './client.js';

// Everything a renter sees. tenancy is the public id of the selected tenancy (optional: the server picks the open one).
const t = (tenancy, extra = {}) => qs({ tenancy_id: tenancy, ...extra });
export const getHome = (tenancy) => get(`/me/home${t(tenancy)}`);
export const getDues = (tenancy) => get(`/me/dues${t(tenancy)}`);
export const getRentHistory = (tenancy) => get(`/me/rent-history${t(tenancy)}`);
export const getPay = (tenancy) => get(`/me/pay${t(tenancy)}`);
export const listSubmissions = (tenancy) => get(`/me/payment-submissions${t(tenancy)}`);
export const submitPayment = (tenancy, { utr, amountPaise, screenshot }) => {
  const form = new FormData();
  form.append('utr', utr);
  form.append('amount_paise', String(amountPaise));
  if (screenshot) form.append('screenshot', screenshot);
  return post(`/me/payment-submissions${t(tenancy)}`, form);
};
export const scanPayment = (tenancy, file) => {
  const form = new FormData();
  form.append('file', file);
  return post(`/me/scan-payment${t(tenancy)}`, form);
};
export const listPayments = (tenancy) => get(`/me/payments${t(tenancy)}`);
export const getPayment = (id) => get(`/me/payments/${id}`);
export const listBills = (tenancy) => get(`/me/bills${t(tenancy)}`);
export const listNotices = (tenancy) => get(`/me/notices${t(tenancy)}`);
export const getProfile = () => get('/me/profile');
export const updateProfile = (body) => patch('/me/profile', body);
export const setOwnPassword = ({ currentPassword, password }) => post('/me/password', { ...(currentPassword ? { current_password: currentPassword } : {}), password });
export const listRequests = (tenancy) => get(`/me/requests${t(tenancy)}`);
export const getRequest = (id) => get(`/me/requests/${id}`);
export const createRequest = (tenancy, { type, text, photo }) => {
  const form = new FormData();
  form.append('type', type);
  form.append('text', text);
  if (photo) form.append('photo', photo);
  return post(`/me/requests${t(tenancy)}`, form);
};
export const replyRequest = (id, text) => post(`/me/requests/${id}/reply`, { text });
export const track = (events) => post('/analytics/track', { events });

// Phase 5, the Room Bus. Only for a renter with an open tenancy: a renter who moved out gets 403 (their ledger stays readable elsewhere).
export const getRoom = (tenancy) => get(`/me/room${t(tenancy)}`);
export const setRoomStatus = (tenancy, status) => put(`/me/room/status${t(tenancy)}`, { status });
export const roomHandoff = (tenancy, assetId, body) => post(`/me/room/assets/${assetId}/handoff${t(tenancy)}`, body);
export const postRoomMessage = (tenancy, text) => post(`/me/room/messages${t(tenancy)}`, { body: text });
export const pingRoom = (tenancy, message, notifyOwner) => post(`/me/room/pings${t(tenancy)}`, { message, notify_owner: Boolean(notifyOwner) });
export const markRoomSeen = (tenancy) => post(`/me/room/seen${t(tenancy)}`, {});
