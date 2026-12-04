import { API_BASE } from '../api/client.js';

// The platform area has its own token, kept apart from the owner app's. It is a staff token, never an owner session.
const KEY = 'crawlup_platform_token';
export const getPlatformToken = () => { try { return sessionStorage.getItem(KEY); } catch { return null; } };
export const setPlatformToken = (t) => { try { sessionStorage.setItem(KEY, t); } catch { /* storage unavailable */ } };
export const clearPlatformToken = () => { try { sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ } };

async function call(method, path, body, token = getPlatformToken()) {
  let res;
  try {
    res = await fetch(`${API_BASE}/api/v1/platform${path}`, {
      method, credentials: 'omit',
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw { status: 0, message: 'Cannot reach the server. Check your connection and try again.' };
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    if (res.status === 401 && token && path !== '/auth/login' && path !== '/auth/forgot-password') { clearPlatformToken(); window.dispatchEvent(new Event('crawlup:platform-signed-out')); }
    throw { status: res.status, message: (data && data.error) || `Request failed (${res.status})` };
  }
  return data;
}

const qs = (p) => { const e = Object.entries(p).filter(([, v]) => v !== undefined && v !== ''); return e.length ? `?${e.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : ''; };

// Staff sign in is two calls: email or phone with the password (a WhatsApp code is sent to the admin's phone), then the code.
export const platformLogin = (body) => call('POST', '/auth/login', body);
export const platformForgotPassword = (body) => call('POST', '/auth/forgot-password', body);
export const deleteAccount = (id, body) => call('DELETE', `/accounts/${id}`, body);
export const previewDelete = (id) => call('GET', `/accounts/${id}/delete-preview`);
export const listLogs = (p) => call('GET', `/logs${qs(p)}`);
export const listAccounts = (p) => call('GET', `/accounts${qs(p)}`);
export const getAccount = (id) => call('GET', `/accounts/${id}`);
export const updateAccount = (id, body) => call('PATCH', `/accounts/${id}`, body);
export const listAudit = (p) => call('GET', `/audit${qs(p)}`);
export const listLeads = (p) => call('GET', `/leads${qs(p)}`);
export const createAccount = (body) => call('POST', '/accounts', body);
export const listRegistrations = (p) => call('GET', `/registrations${qs(p)}`);
export const listUsers = (p) => call('GET', `/users${qs(p)}`);
export const updateUser = (id, body) => call('PATCH', `/users/${id}`, body);
export const resetAuthenticator = (id, reason) => call('POST', `/users/${id}/reset-authenticator`, { reason });
export const getFounderPx = (granularity = 'month') => call('GET', `/analytics/founder-px${qs({ granularity })}`);
export const getRuntimeSettings = () => call('GET', '/runtime-settings');
export const saveRuntimeSettings = (settings) => call('PUT', '/runtime-settings', { settings });
export const revealRuntimeSetting = (key) => call('GET', `/runtime-settings/${encodeURIComponent(key)}/reveal`);
export const testRuntimeSetting = (target) => call('POST', '/runtime-settings/test', { target });
export const listMessageTemplates = () => call('GET', '/message-templates');
export const createMessageTemplate = (body) => call('POST', '/message-templates', body);
export const renameMessageTemplate = (id, label) => call('PATCH', `/message-templates/${id}`, { label });
export const deleteMessageTemplate = (id) => call('DELETE', `/message-templates/${id}`);
export const saveTemplateDraft = (id, body) => call('PUT', `/message-templates/${id}/draft`, body);
export const submitTemplateVersion = (id, versionId) => call('POST', `/message-templates/${id}/versions/${versionId}/submit`, {});
export const syncTemplateVersion = (id, versionId) => call('POST', `/message-templates/${id}/versions/${versionId}/sync`, {});
export const activateTemplateVersion = (id, versionId) => call('POST', `/message-templates/${id}/versions/${versionId}/activate`, {});
export const deleteTemplateVersion = (id, versionId) => call('DELETE', `/message-templates/${id}/versions/${versionId}`);
export const syncAllMessageTemplates = () => call('POST', '/message-templates/sync-all', {});
export const getStats = () => call('GET', '/stats');
export const startSupport = (id, reason) => call('POST', `/accounts/${id}/impersonate`, { reason });
// Ends a support session with the support token itself (the Exit button).
export const endSupport = (supportToken) => call('POST', '/impersonation/end', {}, supportToken);

// Record inspector and granular deletes inside one subscription. A reason of 5 to 200 characters is required for every delete.
export const listRecords = (accountId, p) => call('GET', `/accounts/${accountId}/records${qs(p)}`);
const RECORD_PATH = { properties: 'properties', units: 'units', tenants: 'tenants', payments: 'payments', bills: 'bills', tickets: 'tickets' };
export const deleteRecord = (accountId, tab, recordId, reason) => call('DELETE', `/accounts/${accountId}/${RECORD_PATH[tab]}/${recordId}`, { reason });
