import { API_BASE, del, downloadFile, get, post } from './client.js';

// Owner only: the WhatsApp gateway console (connected numbers, API keys, delivery reports).
export const getSignupConfig = () => get('/whatsapp/connections/config');
export const listConnections = () => get('/whatsapp/connections');
export const connectNumber = (body) => post('/whatsapp/connections', body);
export const connectEmbedded = (body) => post('/whatsapp/connections/embedded-signup', body);
export const refreshConnection = (id) => post(`/whatsapp/connections/${id}/refresh`, {});
export const registerConnection = (id, pin) => post(`/whatsapp/connections/${id}/register`, { pin });
export const makeDefaultConnection = (id) => post(`/whatsapp/connections/${id}/default`, {});
export const disconnectConnection = (id) => del(`/whatsapp/connections/${id}`);
export const listApiKeys = () => get('/whatsapp/api-keys');
export const createApiKey = (label) => post('/whatsapp/api-keys', { label });
export const revokeApiKey = (id) => del(`/whatsapp/api-keys/${id}`);

const query = (params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
  return q.toString() ? `?${q}` : '';
};
export const listMessages = (params) => get(`/whatsapp/messages${query(params)}`);
export const getMessageStats = (params) => get(`/whatsapp/messages/stats${query(params)}`);
export const exportMessages = (params) => downloadFile(`/whatsapp/messages/export${query(params)}`, 'whatsapp-delivery-report.csv');

// Where external servers call. In development the API is proxied, so it is this page's own address.
export const gatewayUrl = () => `${API_BASE || window.location.origin}/api/v1/bsp/messages/send`;

// The playground's test send uses the API key itself, not the signed in session, exactly as a customer's server would.
export async function sendTest(key, body) {
  const res = await fetch(gatewayUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  return { status: res.status, data };
}
