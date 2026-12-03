import { get, put } from './client.js';

// Owner only. { enabled, whatsapp_configured, activity: [{ public_id, at, level, action, label, message }] }, newest first.
export const getWhatsAppBot = () => get('/account/whatsapp-bot');

export const setWhatsAppBot = (enabled) => put('/account/whatsapp-bot', { enabled });
