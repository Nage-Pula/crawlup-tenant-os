import { del, get, patch, post } from './client.js';

// Owner only: the WhatsApp hub (templates, targeted send with preview, the tenant bot's extra menu rows).
export const getHubStatus = () => get('/whatsapp/status');
export const listTemplates = () => get('/whatsapp/templates');
export const createTemplate = (body) => post('/whatsapp/templates', body);
export const updateTemplate = (id, body) => patch(`/whatsapp/templates/${id}`, body);
export const deleteTemplate = (id) => del(`/whatsapp/templates/${id}`);
export const submitTemplateToMeta = (id) => post(`/whatsapp/templates/${id}/submit-meta`, {});
export const syncTemplate = (id) => post(`/whatsapp/templates/${id}/sync`, {});
export const syncAllTemplates = () => post('/whatsapp/templates/sync', {});
// Submits (or re-syncs) CrawlUP's own two Meta templates, the tenant invite and the rent due notice. Safe to press again. => { results: [{ name, status, existed, error? }] }
export const syncSystemTemplates = () => post('/whatsapp/sync-system-templates', {});
export const previewBroadcast = (body) => post('/whatsapp/broadcast/preview', body);
export const sendBroadcast = (body) => post('/whatsapp/broadcast', body);
export const listBroadcasts = () => get('/whatsapp/broadcasts');
export const listBotItems = () => get('/whatsapp/bot-items');
export const createBotItem = (body) => post('/whatsapp/bot-items', body);
export const updateBotItem = (id, body) => patch(`/whatsapp/bot-items/${id}`, body);
export const deleteBotItem = (id) => del(`/whatsapp/bot-items/${id}`);
